"""Exercise the read-only comparison against small, disposable Git histories."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

script = Path(__file__).with_name("compare.py").resolve()


class Comparison(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.repo = Path(tmp.name)
        self.env = dict(os.environ, GIT_CONFIG_GLOBAL=os.devnull, GIT_CONFIG_NOSYSTEM="1")
        self.git("init", "-q", "-b", "main")
        self.git("config", "user.name", "Test")
        self.git("config", "user.email", "fixture@example.org")

    def git(self, *args):
        return subprocess.check_output(["git", *args], cwd=self.repo, env=self.env)

    def compare(self, *args):
        return json.loads(subprocess.check_output(
            [sys.executable, "-I", str(script), *args], cwd=self.repo, env=self.env))

    def failure(self):
        result = subprocess.run([sys.executable, "-I", str(script)], cwd=self.repo,
                                capture_output=True, text=True, env=self.env)
        self.assertEqual(result.returncode, 1)
        self.assertEqual(result.stdout, "")
        return result.stderr.strip()

    def test_empty_history_and_zero_byte_tree_do_not_report_savings(self):
        self.assertEqual(self.failure(), "Grove needs a local branch with a commit.")
        (self.repo / "empty").touch()
        self.git("add", ".")
        self.git("commit", "-qm", "empty file")
        self.assertEqual(self.failure(), "No committed file bytes to compare.")

    def test_equal_blobs_count_once_across_paths_and_renames(self):
        for name in ("old", "copy"):
            (self.repo / name).write_bytes(b"tree")
        self.git("add", ".")
        self.git("commit", "-qm", "two paths")
        self.git("checkout", "-qb", "rename")
        self.git("mv", "old", "new")
        self.git("commit", "-qm", "renamed")
        self.assertEqual(self.compare(), {
            "branches": ["rename", "main"], "fullBytes": 16, "sharedBytes": 4})

    def test_gitlink_is_not_a_file_and_detached_head_keeps_local_tips(self):
        (self.repo / "seed").write_bytes(b"abc")
        self.git("add", ".")
        self.git("commit", "-qm", "seed")
        self.git("branch", "snapshot")
        commit = self.git("rev-parse", "HEAD").decode().strip()
        self.git("update-index", "--add", "--cacheinfo", "160000," + commit + ",submodule")
        self.git("commit", "-qm", "link")
        self.git("checkout", "-q", "--detach", commit)
        result = self.compare()
        self.assertCountEqual(result["branches"], ["main", "snapshot"])
        self.assertEqual((result["fullBytes"], result["sharedBytes"]), (6, 3))
        self.assertEqual(self.git("rev-parse", "HEAD").decode().strip(), commit)

    def test_long_and_unsupported_labels_are_replaced_before_json(self):
        (self.repo / "seed").write_bytes(b"one")
        self.git("add", ".")
        self.git("commit", "-qm", "seed")
        self.git("checkout", "-qb", "x" * 97)
        self.git("checkout", "-qb", "private!branch")
        self.assertEqual(self.compare()["branches"], ["branch-1", "branch-2", "main"])
        self.assertEqual(self.compare("--anonymous"), {
            "branches": ["branch-1", "branch-2", "branch-3"], "fullBytes": 9, "sharedBytes": 3})

    def test_read_failure_is_actionable_without_disclosing_the_repo_path(self):
        (self.repo / ".git").rename(self.repo / "metadata")
        # Stop Git walking up into a developer's checkout in a nested temp folder.
        self.env["GIT_CEILING_DIRECTORIES"] = str(self.repo.parent.resolve())
        self.assertEqual(self.failure(), "Use a local Git repo with all objects available. No data was sent.")

    def test_recent_and_shared(self):
        (self.repo / "filename\nwith newline").write_bytes(b"x" * 200)
        self.git("add", ".")
        self.git("commit", "-qm", "seed")
        self.assertEqual(self.compare(), {"branches": ["main"], "fullBytes": 600, "sharedBytes": 200})
        self.git("branch", "older")
        self.git("checkout", "-qb", "feat/a")
        (self.repo / "extra").write_bytes(b"y" * 100)
        self.git("add", ".")
        self.git("commit", "-qm", "extra")
        self.git("checkout", "-qb", "feat/b")
        (self.repo / "extra").write_bytes(b"z" * 100)
        self.git("commit", "-qam", "change")
        (self.repo / "extra").write_bytes(b"local edit")
        (self.repo / "untracked").write_bytes(b"private")
        before = self.git("status", "--porcelain")
        self.assertEqual(self.compare(), {
            "branches": ["feat/b", "feat/a", "main"], "fullBytes": 800, "sharedBytes": 400})
        self.assertEqual(self.compare("--anonymous")["branches"], ["branch-1", "branch-2", "branch-3"])
        self.assertEqual(before, self.git("status", "--porcelain"))
        self.assertEqual((self.repo / "extra").read_bytes(), b"local edit")


if __name__ == "__main__":
    unittest.main()
