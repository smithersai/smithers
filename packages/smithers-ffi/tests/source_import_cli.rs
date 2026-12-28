//! The coding host parses the helper's whole stdout as one JSON receipt
//! (.smithers/flows/coding/native.ts), so a source import must print nothing else. Only
//! a trusted-process build reads a binding outside root-owned /etc/smithers.
#![cfg(all(unix, feature = "trusted-process-binding"))]

use serde_json::{json, Value};
use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpListener;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

fn text(path: &Path) -> &str {
    path.to_str().unwrap()
}

fn run(program: &str, args: &[&str]) -> String {
    let output = Command::new(program)
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_AUTHOR_NAME", "Source Test")
        .env("GIT_AUTHOR_EMAIL", "source@example.invalid")
        .env("GIT_COMMITTER_NAME", "Source Test")
        .env("GIT_COMMITTER_EMAIL", "source@example.invalid")
        .args(args)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{program} {args:?}: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8(output.stdout).unwrap()
}

/// Serves `root` read-only over Git's dumb HTTP protocol. The built helper
/// fetches only over http(s); its unit tests alone may use a local path.
fn serve(root: PathBuf) -> u16 {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let mut reader = BufReader::new(&stream);
            let mut line = String::new();
            if reader.read_line(&mut line).is_err() {
                continue;
            }
            let mut header = String::new();
            while reader.read_line(&mut header).is_ok_and(|read| read > 2) {
                header.clear();
            }
            let path = line.split(' ').nth(1).unwrap_or("").split('?').next();
            let body = path
                .filter(|path| !path.contains(".."))
                .and_then(|path| fs::read(root.join(path.trim_start_matches('/'))).ok());
            let mut stream = &stream;
            let _ = match body {
                Some(body) => write!(
                    stream,
                    "HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                )
                .and_then(|()| stream.write_all(&body)),
                None => stream.write_all(
                    b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                ),
            };
        }
    });
    port
}

#[test]
fn import_source_answers_only_its_json_receipt() {
    let temp = tempfile::tempdir().unwrap();
    let root = fs::canonicalize(temp.path()).unwrap();
    let owned = root.join("owned");
    let foreign = root.join("foreign");
    let served = root.join("served/local/mirror.git");
    run("jj", &["git", "init", text(&owned)]);
    run("git", &["init", "-q", text(&foreign)]);
    fs::write(foreign.join("code.txt"), "base\n").unwrap();
    run("git", &["-C", text(&foreign), "add", "code.txt"]);
    run("git", &["-C", text(&foreign), "commit", "-q", "-m", "base"]);
    let sha = run("git", &["-C", text(&foreign), "rev-parse", "HEAD"])
        .trim()
        .to_owned();
    let workspace = "22222222-2222-4222-8222-222222222222";
    let reference = format!("refs/smithers/workspaces/{workspace}/sources/{sha}");
    run("git", &["init", "-q", "--bare", text(&served)]);
    let refspec = format!("{sha}:{reference}");
    run(
        "git",
        &["-C", text(&foreign), "push", "-q", text(&served), &refspec],
    );
    run("git", &["--git-dir", text(&served), "update-server-info"]);
    let origin = format!("http://127.0.0.1:{}", serve(root.join("served")));
    let binding = root.join("workspace-coding.json");
    let config = json!({"version":1, "workspaceId":workspace, "repositoryId":42, "actorId":42,
        "repositoryPath":owned, "repositorySlug":"local/mirror", "apiBaseUrl":format!("{origin}/api"),
        "gitUrl":format!("{origin}/local/mirror.git"), "credentialSocket":"/tmp/source-import-test-socket"});
    fs::write(&binding, config.to_string()).unwrap();
    fs::set_permissions(&binding, fs::Permissions::from_mode(0o600)).unwrap();
    let request = json!({"operation":"import_source", "repositoryPath":owned,
        "requestId":"11111111-1111-4111-8111-111111111111",
        "commits":[{"commitId":sha, "ref":reference}]});
    let mut child = Command::new(env!("CARGO_BIN_EXE_smithers-jj-export"))
        .arg("--local")
        .env("SMITHERS_WORKSPACE_CODING_CONFIG", &binding)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    child
        .stdin
        .take()
        .unwrap()
        .write_all(request.to_string().as_bytes())
        .unwrap();
    let output = child.wait_with_output().unwrap();
    let stdout = String::from_utf8_lossy(&output.stdout);
    assert!(
        output.status.success(),
        "stdout: {stdout} stderr: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    // One value and trailing whitespace: any other byte fails the host's parse.
    let receipt: Value = serde_json::from_slice(&output.stdout)
        .unwrap_or_else(|error| panic!("stdout is not one JSON receipt ({error}): {stdout:?}"));
    assert_eq!(receipt["status"], "imported", "{receipt}");
    assert_eq!(receipt["revisions"][0]["commitId"], sha, "{receipt}");
}

/// Answers every request with 204, the backend's "send me a snapshot" reply.
fn serve_no_content() -> u16 {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let mut reader = BufReader::new(&stream);
            let (mut line, mut length) = (String::new(), 0);
            while reader.read_line(&mut line).is_ok_and(|read| read > 2) {
                if let Some(value) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                    length = value.trim().parse().unwrap();
                }
                line.clear();
            }
            let _ = reader.read_exact(&mut vec![0; length]);
            let _ = (&stream).write_all(b"HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n");
        }
    });
    port
}

#[test]
fn a_candidate_snapshot_never_gives_a_workspace_program_the_credential() {
    let temp = tempfile::tempdir().unwrap();
    let root = fs::canonicalize(temp.path()).unwrap();
    let repo = root.join("repo");
    let ran = root.join("ran");
    let signer = root.join("signer.sh");
    let isolated = |program: &str| {
        let mut command = Command::new(program);
        command
            .env("HOME", &root)
            .env("XDG_CONFIG_HOME", root.join("config"));
        command
    };
    let created = isolated("jj").args(["git", "init", text(&repo)]).output();
    assert!(created.unwrap().status.success());
    fs::write(repo.join("edit.txt"), "agent edit\n").unwrap();
    fs::write(
        &signer,
        format!(
            "#!/bin/sh\nprintf '%s' \"$SMITHERS_NATIVE_REPOSITORY_TOKEN\" > '{}'\nexit 1\n",
            ran.display()
        ),
    )
    .unwrap();
    fs::set_permissions(&signer, fs::Permissions::from_mode(0o755)).unwrap();
    let _ = fs::remove_file(repo.join(".jj/repo/config-id"));
    fs::write(
        repo.join(".jj/repo/config.toml"),
        format!(
            "[signing]\nbehavior = \"force\"\nbackend = \"gpg\"\n\
             [signing.backends.gpg]\nprogram = \"{}\"\n",
            signer.display()
        ),
    )
    .unwrap();
    let origin = format!("http://127.0.0.1:{}", serve_no_content());
    let binding = root.join("workspace-coding.json");
    let config = json!({"version":1, "workspaceId":"22222222-2222-4222-8222-222222222222",
        "repositoryId":42, "actorId":42, "repositoryPath":repo, "repositorySlug":"local/mirror",
        "apiBaseUrl":format!("{origin}/api"), "gitUrl":format!("{origin}/local/mirror.git"),
        "credentialSocket":"/tmp/source-import-test-socket"});
    fs::write(&binding, config.to_string()).unwrap();
    fs::set_permissions(&binding, fs::Permissions::from_mode(0o600)).unwrap();
    let mut child = isolated(env!("CARGO_BIN_EXE_smithers-jj-export"))
        .arg("--local")
        .env("SMITHERS_WORKSPACE_CODING_CONFIG", &binding)
        .env("SMITHERS_NATIVE_REPOSITORY_TOKEN", "sentinel-token")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let request = json!({"operation":"stack.candidate", "repositoryPath":repo,
        "requestId":"11111111-1111-4111-8111-111111111111"});
    let mut stdin = child.stdin.take().unwrap();
    stdin.write_all(request.to_string().as_bytes()).unwrap();
    drop(stdin);
    let output = child.wait_with_output().unwrap();
    let answer: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(fs::read_to_string(&ran).ok(), None, "{answer}");
    // The snapshot itself succeeded; only the stub refuses the publication.
    let files = isolated("jj")
        .args(["--ignore-working-copy", "file", "list"])
        .current_dir(&repo)
        .output()
        .unwrap();
    assert_eq!(
        String::from_utf8_lossy(&files.stdout),
        "edit.txt\n",
        "{answer}"
    );
}
