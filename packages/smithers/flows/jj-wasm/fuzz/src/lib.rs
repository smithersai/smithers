//! Shared fuzz-harness logic, kept outside the `no_main` targets so it can be
//! unit tested with `cargo test --lib` from this directory.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use serde_json::{Map, Value};

struct Sandbox {
    _temp: tempfile::TempDir,
    root: PathBuf,
    ws: PathBuf,
}

impl Sandbox {
    fn new(initialized: bool) -> Self {
        let temp = tempfile::tempdir().expect("tempdir");
        let root = temp.path().join("repo");
        let ws = temp.path().join("ws");
        if initialized {
            flows_jj::ops::init(&root).expect("init");
        }
        Self {
            _temp: temp,
            root,
            ws,
        }
    }
}

fn redirect_paths(request: &mut Map<String, Value>, root: &Path, ws: &Path) {
    for (key, target) in [("root", root), ("path", ws)] {
        if request.contains_key(key) {
            request.insert(
                key.into(),
                Value::String(target.to_string_lossy().into_owned()),
            );
        }
    }
}

fn dispatch_sandboxed(mut request: Map<String, Value>, initialized: bool) {
    let sandbox = Sandbox::new(initialized);
    redirect_paths(&mut request, &sandbox.root, &sandbox.ws);
    let encoded = serde_json::to_vec(&request).expect("re-encode");
    let out = flows_jj::abi::call_json(&encoded);
    assert_valid_response(&out);
}

/// Runs one `abi_json` fuzz input.
pub fn run_abi_case(data: &[u8]) {
    // Parsing alone never touches the filesystem.
    let is_request = serde_json::from_slice::<flows_jj::protocol::Request>(data).is_ok();

    // Redirect object requests into a fresh TempDir. Valid rooted requests run
    // against both a missing repo and an initialized one.
    if let Ok(Value::Object(request)) = serde_json::from_slice::<Value>(data) {
        if is_request && request.contains_key("root") {
            dispatch_sandboxed(request.clone(), true);
        }
        dispatch_sandboxed(request, false);
        return;
    }

    // Anything still accepted as a Request here (such as a positional array)
    // carries paths we could not redirect, so only dispatch rejected input.
    if !is_request {
        let out = flows_jj::abi::call_json(data);
        assert_valid_response(&out);
    }
}

/// Checks the response envelope and rejects reported panics.
pub fn assert_valid_response(out: &[u8]) {
    let text = std::str::from_utf8(out).expect("flows_jj ABI must emit valid UTF-8");
    let value: Value = serde_json::from_str(text).expect("flows_jj ABI must emit valid JSON");
    let obj = value.as_object().expect("response must be JSON object");
    assert_eq!(
        obj.len(),
        1,
        "response must have exactly one ok or err key: {text}"
    );
    if let Some(err) = obj.get("err") {
        let msg = err
            .get("message")
            .and_then(Value::as_str)
            .expect("err.message must be a string");
        assert!(
            !msg.starts_with("jj: panic:"),
            "ABI panicked on fuzz input: {text}"
        );
    } else {
        assert!(obj.contains_key("ok"), "response must be ok or err: {text}");
    }
}

/// A diff must be empty exactly when the two snapshot models are equal.
pub fn assert_diff_matches_models(
    diff_is_empty: bool,
    from: &BTreeMap<String, Vec<u8>>,
    to: &BTreeMap<String, Vec<u8>>,
) {
    assert_eq!(diff_is_empty, from == to, "diff disagrees with models");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn malformed_error_responses_are_rejected() {
        for payload in [
            r#"{"err":null}"#,
            r#"{"err":{}}"#,
            r#"{"err":{"message":7}}"#,
        ] {
            let result = std::panic::catch_unwind(|| assert_valid_response(payload.as_bytes()));
            assert!(result.is_err(), "accepted {payload}");
        }
    }

    #[test]
    fn malformed_input_gets_a_valid_error_response() {
        run_abi_case(b"not json");
    }

    #[test]
    fn sandbox_controls_repo_initialization() {
        assert!(flows_jj::ops::status(&Sandbox::new(true).root).is_ok());
        assert!(!Sandbox::new(false).root.exists());
    }

    #[test]
    fn paths_are_redirected() {
        let mut request = Map::new();
        request.insert("root".into(), Value::from("outside"));
        request.insert("path".into(), Value::from(7));
        redirect_paths(&mut request, Path::new("repo"), Path::new("ws"));
        assert_eq!(request["root"], "repo");
        assert_eq!(request["path"], "ws");
    }

    #[test]
    #[should_panic(expected = "diff disagrees with models")]
    fn missing_diff_is_rejected() {
        let from = BTreeMap::from([("a.txt".to_owned(), b"a".to_vec())]);
        assert_diff_matches_models(true, &from, &BTreeMap::new());
    }

    #[test]
    fn modify_add_and_delete_produce_diffs() {
        for (before, after) in [(Some("a"), Some("b")), (None, Some("b")), (Some("a"), None)] {
            let sandbox = Sandbox::new(true);
            let file = sandbox.root.join("a.txt");
            let mut commits = Vec::new();
            for content in [before, after] {
                match content {
                    Some(text) => std::fs::write(&file, text).unwrap(),
                    None => drop(std::fs::remove_file(&file)),
                }
                let snap = flows_jj::ops::snapshot(&sandbox.root, None).expect("snapshot");
                commits.push(snap.commit_id);
            }
            let diff = flows_jj::ops::diff(&sandbox.root, &commits[0], &commits[1]).expect("diff");
            assert!(!diff.is_empty(), "empty diff for {before:?} -> {after:?}");
        }
    }
}
