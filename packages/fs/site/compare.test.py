"""Exercise the read-only comparison against small, disposable Git histories."""
import json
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
        self.git("init", "-q", "-b", "main")
        self.git("config", "user.name", "Test")
        self.git("config", "user.email", "fixture@example.org")

    def git(self, *args):
        return subprocess.check_output(["git", *args], cwd=self.repo)

    def compare(self, *args):
        return json.loads(subprocess.check_output(
            [sys.executable, "-I", str(script), *args], cwd=self.repo))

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
