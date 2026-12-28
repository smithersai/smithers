//! Immutable engine snapshots through the same packaged helper on every host.
use std::fs::TryLockError;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use super::file_eligibility;
use serde::Serialize;
use serde_json::{json, Value};

#[derive(Debug, Serialize)]
pub struct Failure {
    pub(super) code: &'static str,
    message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    recovery: Option<Value>,
}

impl Failure {
    pub fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
            recovery: None,
        }
    }

    pub fn with_recovery(mut self, recovery: Value) -> Self {
        self.recovery = Some(recovery);
        self
    }
}

type Result<T> = std::result::Result<T, Failure>;

pub(super) fn invalid(message: &str) -> Failure {
    Failure::new("invalid_request", message)
}

/// Settings that decide whether JJ signs or verifies, and which program it runs.
const SIGNING: [&str; 5] = [
    "signing.behavior",
    "signing.backend",
    "signing.backends.gpg.program",
    "signing.backends.gpgsm.program",
    "signing.backends.ssh.program",
];

/// The prefix every JJ process shares. Projections parse it from recorded
/// operations, so its order is part of the receipt format.
fn bare_jj(repo: &Path) -> Command {
    let mut command = Command::new("jj");
    command
        // JJ reads configuration that workspace tools can write, so the host's
        // transport credential never enters its environment.
        .env_remove("SMITHERS_NATIVE_REPOSITORY_TOKEN")
        .env_remove("SMITHERS_NATIVE_REPOSITORY_URL")
        .env("JJ_EDITOR", "false")
        .env("PAGER", "cat")
        .current_dir(repo)
        .arg("-R")
        .arg(repo)
        .args(["--no-pager", "--color=never"]);
    command
}

/// The signing settings in force outside the repository, as `--config` values.
/// A workspace tool can write repository configuration, and JJ would run the
/// signing program it names with this helper's authority.
fn signing_settings(repo: &Path) -> Result<Vec<String>> {
    static LAST: Mutex<Option<(PathBuf, Vec<String>)>> = Mutex::new(None);
    let mut last = LAST.lock().unwrap_or_else(|error| error.into_inner());
    if let Some((_, settings)) = last.as_ref().filter(|(path, _)| path == repo) {
        return Ok(settings.clone());
    }
    // Template aliases are repository configuration too. They can replace a
    // bare keyword or function, but not a method called on `self`.
    let output = bare_jj(repo)
        .args([
            "--ignore-working-copy",
            "config",
            "list",
            "--include-defaults",
            "--include-overridden",
            "-T",
            r#"self.source() ++ "\t" ++ self.name() ++ "\t" ++ self.value() ++ "\0""#,
            "signing",
        ])
        .output()
        .map_err(|error| Failure::new("unsupported_jj", format!("JJ is unavailable: {error}")))?;
    let unreadable = || Failure::new("unsupported_jj", "JJ signing settings are unavailable");
    if !output.status.success() {
        return Err(unreadable());
    }
    let output = String::from_utf8(output.stdout).map_err(|_| unreadable())?;
    let mut settings = SIGNING.map(|_| None);
    // JJ lists lower-precedence sources first, so the last trusted value wins.
    for row in output.split_terminator('\0') {
        let mut fields = row.splitn(3, '\t');
        let (Some(source), Some(name), Some(value)) = (fields.next(), fields.next(), fields.next())
        else {
            return Err(unreadable());
        };
        if ["repo", "workspace"].contains(&source) {
            continue;
        }
        if let Some(index) = SIGNING.iter().position(|known| *known == name) {
            settings[index] = Some(format!("{name}={value}"));
        }
    }
    let settings: Vec<_> = settings.into_iter().flatten().collect();
    if settings.len() != SIGNING.len() {
        return Err(unreadable());
    }
    *last = Some((repo.to_owned(), settings.clone()));
    Ok(settings)
}

/// A JJ process that no workspace file can give a credential or a program to
/// run. `options` precede the pinned settings, as recorded receipts require.
pub(super) fn jj_command(repo: &Path, options: &[&str]) -> Result<Command> {
    let mut command = bare_jj(repo);
    command.args(options);
    for setting in signing_settings(repo)? {
        command.arg("--config").arg(setting);
    }
    Ok(command)
}

pub(super) fn jj(repo: &Path, args: &[&str], mutable: bool) -> Result<String> {
    let options: &[&str] = if mutable {
        &[]
    } else {
        &["--ignore-working-copy", "--at-op=@"]
    };
    let output = jj_command(repo, options)?
        .args(args)
        .output()
        .map_err(|error| Failure::new("unsupported_jj", format!("JJ is unavailable: {error}")))?;
    if !output.status.success() {
        return Err(Failure::new(
            "jj_conflict",
            String::from_utf8_lossy(&output.stderr)
                .trim()
                .chars()
                .take(2000)
                .collect::<String>(),
        ));
    }
    String::from_utf8(output.stdout)
        .map_err(|_| Failure::new("unsupported_jj", "JJ returned non-UTF8 output"))
}

pub(super) fn commit(repo: &Path, selector: &str) -> Result<Value> {
    let output = jj(
        repo,
        &["log", "-r", selector, "--no-graph", "-T", "json(self)"],
        false,
    )?;
    serde_json::from_str(&output).map_err(|_| {
        Failure::new(
            "revision_conflict",
            "revision does not resolve to one native commit",
        )
    })
}

pub(super) fn field<'a>(input: &'a Value, name: &str) -> Result<&'a str> {
    input
        .get(name)
        .and_then(Value::as_str)
        .ok_or_else(|| invalid("missing or invalid engine request field"))
}

fn exact_commit(value: &str) -> Result<&str> {
    if value.len() == 40
        && value
            .bytes()
            .all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase())
    {
        Ok(value)
    } else {
        Err(Failure::new(
            "invalid_ref",
            "engine snapshots require full lowercase immutable commit IDs",
        ))
    }
}

pub(super) fn id(value: &Value) -> Result<&str> {
    value
        .get("commit_id")
        .and_then(Value::as_str)
        .ok_or_else(|| Failure::new("unsupported_jj", "JJ commit template has no ID"))
}

fn owner(value: &Value) -> Result<(&str, &Value)> {
    Ok((
        value
            .get("change_id")
            .and_then(Value::as_str)
            .ok_or_else(|| Failure::new("unsupported_jj", "JJ commit template has no change ID"))?,
        value
            .get("parents")
            .ok_or_else(|| Failure::new("unsupported_jj", "JJ commit template has no parents"))?,
    ))
}

fn checked_input(raw: &[u8]) -> Result<Value> {
    let input: Value =
        serde_json::from_slice(raw).map_err(|_| invalid("engine request is not JSON"))?;
    let object = input
        .as_object()
        .ok_or_else(|| invalid("engine request must be an object"))?;
    let operation = field(&input, "operation")?;
    let expected: &[&str] = match operation {
        "snapshot" => &["operation", "repositoryPath"],
        "restore" => &["operation", "repositoryPath", "commitId"],
        "diff" => &["operation", "repositoryPath", "from", "to"],
        "eligible" => &["operation", "repositoryPath", "path", "byteLength"],
        _ => return Err(invalid("unsupported engine operation")),
    };
    if object.len() != expected.len() || expected.iter().any(|key| !object.contains_key(*key)) {
        return Err(invalid("engine operation fields do not match its command"));
    }
    let repo = field(&input, "repositoryPath")?;
    if !Path::new(repo).is_absolute() {
        return Err(invalid("repository path must be absolute"));
    }
    for name in ["commitId", "from", "to"] {
        if let Some(value) = input.get(name) {
            exact_commit(value.as_str().ok_or_else(|| invalid("invalid commit ID"))?)?;
        }
    }
    Ok(input)
}

pub(super) struct CodingLock(std::fs::File);

impl CodingLock {
    pub(super) fn acquire(repo: &Path) -> Result<Self> {
        let jj_dir = repo.join(".jj");
        let mut repo_dir = jj_dir.join("repo");
        if repo_dir.is_file() {
            let pointer = std::fs::read_to_string(&repo_dir)
                .map_err(|_| Failure::new("workspace_busy", "cannot locate JJ operation store"))?;
            repo_dir = jj_dir
                .join(pointer.trim())
                .canonicalize()
                .map_err(|_| Failure::new("workspace_busy", "cannot locate JJ operation store"))?;
        }
        let file = std::fs::OpenOptions::new()
            .create(true)
            .read(true)
            .append(true)
            .open(repo_dir.join("smithers-coding.lock"))
            .map_err(|_| Failure::new("workspace_busy", "cannot open native coding lock"))?;
        let until = Instant::now() + Duration::from_secs(15);
        loop {
            match file.try_lock() {
                Ok(()) => return Ok(Self(file)),
                Err(TryLockError::WouldBlock) => {}
                Err(TryLockError::Error(error)) => {
                    return Err(Failure::new(
                        "workspace_busy",
                        format!("cannot acquire native coding lock: {error}"),
                    ));
                }
            }
            if Instant::now() >= until {
                return Err(Failure::new(
                    "workspace_busy",
                    "another native coding operation is running",
                ));
            }
            std::thread::sleep(Duration::from_millis(50));
        }
    }
}

impl Drop for CodingLock {
    fn drop(&mut self) {
        let _ = self.0.unlock();
    }
}

pub fn run(raw: &[u8]) -> Result<Value> {
    let input = checked_input(raw)?;
    let repo = Path::new(field(&input, "repositoryPath")?);
    let _lock = CodingLock::acquire(repo)?;
    match field(&input, "operation")? {
        "diff" => {
            let from = field(&input, "from")?;
            let to = field(&input, "to")?;
            commit(repo, from)?;
            commit(repo, to)?;
            Ok(json!({"diff":jj(repo, &["diff", "--git", "--from", from, "--to", to], false)?}))
        }
        "eligible" => {
            let path = field(&input, "path")?;
            let byte_length = input
                .get("byteLength")
                .and_then(Value::as_u64)
                .filter(|value| *value < (1u64 << 53))
                .ok_or_else(|| invalid("eligibility requires a nonnegative exact byte length"))?;
            let current = commit(repo, "@")?;
            let config =
                |key| jj(repo, &["config", "get", key], false).map(|value| value.trim().to_owned());
            let aliases = jj(
                repo,
                &["config", "list", "fileset-aliases", "--include-defaults"],
                false,
            )?;
            let request = json!({"commitId":id(&current)?, "path":path, "byteLength":byte_length,
                "autoTrack":config("snapshot.auto-track")?, "maxNewFileSize":config("snapshot.max-new-file-size")?, "filesetAliases":aliases});
            file_eligibility::check(
                repo,
                serde_json::from_value(request)
                    .map_err(|_| invalid("invalid eligibility request"))?,
            )
            .and_then(|answer| {
                serde_json::to_value(answer)
                    .map_err(|_| anyhow::anyhow!("invalid eligibility answer"))
            })
            .map_err(|_| {
                Failure::new(
                    "eligibility_unavailable",
                    "native eligibility could not be verified",
                )
            })
        }
        "snapshot" | "restore" => {
            let restoring = field(&input, "operation")? == "restore";
            let source = if restoring {
                Some(commit(repo, field(&input, "commitId")?)?)
            } else {
                None
            };
            let before = commit(repo, "@")?;
            if let Some(source) = &source {
                if owner(&before)? != owner(source)? {
                    return Err(Failure::new(
                        "revision_conflict",
                        "snapshot belongs to another change or parent revision",
                    ));
                }
            }
            let status = jj(repo, &["status"], true)?;
            if status.lines().any(|line| line == "Untracked paths:") {
                return Err(Failure::new(
                    "snapshot_incomplete",
                    "JJ left untracked paths",
                ));
            }
            let current = commit(repo, "@")?;
            if owner(&before)? != owner(&current)? {
                return Err(Failure::new(
                    "revision_conflict",
                    "working-copy owner changed during snapshot",
                ));
            }
            if let Some(source) = source {
                let from = format!("commit_id(\"{}\")", id(&source)?);
                let into = format!("commit_id(\"{}\")", id(&current)?);
                jj(repo, &["restore", "--from", &from, "--into", &into], true)?;
                let restored = commit(repo, "@")?;
                if owner(&restored)? != owner(&source)?
                    || restored.get("description") != current.get("description")
                {
                    return Err(Failure::new(
                        "revision_conflict",
                        "restored revision changed its owner or description",
                    ));
                }
                if !jj(
                    repo,
                    &[
                        "diff",
                        "--summary",
                        "--from",
                        id(&source)?,
                        "--to",
                        id(&restored)?,
                    ],
                    false,
                )?
                .is_empty()
                {
                    return Err(Failure::new(
                        "revision_conflict",
                        "restored tree differs from the immutable snapshot",
                    ));
                }
                Ok(json!({"commitId":id(&restored)?, "changeId":owner(&restored)?.0}))
            } else {
                Ok(json!({"commitId":id(&current)?, "changeId":owner(&current)?.0}))
            }
        }
        _ => Err(invalid("unsupported engine operation")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use tempfile::tempdir;

    fn repo() -> tempfile::TempDir {
        let dir = tempdir().unwrap();
        let output = Command::new("jj")
            .args(["git", "init", dir.path().to_str().unwrap()])
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        dir
    }

    fn call(path: &Path, operation: &str, fields: Value) -> Result<Value> {
        let mut request = json!({"operation":operation, "repositoryPath":path});
        request
            .as_object_mut()
            .unwrap()
            .extend(fields.as_object().unwrap().clone());
        run(serde_json::to_string(&request).unwrap().as_bytes())
    }

    #[test]
    fn coding_lock_excludes_other_handles_until_dropped() {
        let dir = tempdir().unwrap();
        fs::create_dir_all(dir.path().join(".jj/repo")).unwrap();
        let guard = CodingLock::acquire(dir.path()).unwrap();
        let contender = fs::OpenOptions::new()
            .read(true)
            .append(true)
            .open(dir.path().join(".jj/repo/smithers-coding.lock"))
            .unwrap();
        assert!(matches!(
            contender.try_lock(),
            Err(TryLockError::WouldBlock)
        ));
        drop(guard);
        contender.try_lock().unwrap();
        contender.unlock().unwrap();
        CodingLock::acquire(dir.path()).unwrap();
    }

    #[test]
    fn snapshot_diff_and_restore_owned_file_bytes() {
        let dir = repo();
        fs::write(dir.path().join("file.txt"), "before\n").unwrap();
        let first = call(dir.path(), "snapshot", json!({})).unwrap();
        fs::write(dir.path().join("file.txt"), "after\n").unwrap();
        let second = call(dir.path(), "snapshot", json!({})).unwrap();
        assert_ne!(first["commitId"], second["commitId"]);
        assert_eq!(first["changeId"], second["changeId"]);
        assert_eq!(
            second["commitId"],
            id(&commit(dir.path(), "@").unwrap()).unwrap()
        );
        assert_eq!(
            second["changeId"],
            owner(&commit(dir.path(), "@").unwrap()).unwrap().0
        );
        let diff = call(
            dir.path(),
            "diff",
            json!({"from":first["commitId"], "to":second["commitId"]}),
        )
        .unwrap();
        assert!(diff["diff"].as_str().unwrap().contains("+after"));
        call(dir.path(), "restore", json!({"commitId":first["commitId"]})).unwrap();
        assert_eq!(
            fs::read_to_string(dir.path().join("file.txt")).unwrap(),
            "before\n"
        );
    }

    #[test]
    fn rejects_mutable_refs_and_extra_fields() {
        let dir = repo();
        assert_eq!(
            call(dir.path(), "restore", json!({"commitId":"@"}))
                .unwrap_err()
                .code,
            "invalid_ref"
        );
        assert_eq!(
            call(dir.path(), "snapshot", json!({"target":"@"}))
                .unwrap_err()
                .code,
            "invalid_request"
        );
    }

    #[test]
    fn eligibility_refuses_metadata() {
        let dir = repo();
        let answer = call(
            dir.path(),
            "eligible",
            json!({"path":".git/config", "byteLength":1}),
        )
        .unwrap();
        assert_eq!(answer["eligible"], false);
    }
}
