#!/usr/bin/env python3
"""Verify real pinned zmux + official SDK private stdio clients, no mocks.
Usage: python3 test-terminal-native.py VERIFIED_RELEASE_DIR VERIFIED_SDK_DIR
The SDK directory must be sdk/ts extracted from the checksummed pinned archive.
"""
import base64
import json
import os
import pathlib
import select
import shutil
import subprocess
import sys
import tempfile
import time

binary = pathlib.Path(sys.argv[1]).resolve()
sdk = pathlib.Path(sys.argv[2]).resolve()
assert subprocess.check_output([str(binary / "zmux"), "--version"]).strip() == b"zmux 0.5.0"
node = shutil.which("node")
assert node
session = "b01e0000-0000-4000-8000-000000000001"
clients = []

class Client:
    def __init__(self, root, env, name=session, cols=80, rows=24, early_write=False):
        self.child = subprocess.Popen([node, str(root / "bin" / "smithers-terminal-attach"), name, str(cols), str(rows)], env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        self.buffer = b""
        self.frames = []
        self.output = b""
        clients.append(self)
        if early_write:
            self.frame({"type":"mode","write":True})
        self.ready = self.until_frame("ready")

    def frame(self, frame):
        self.child.stdin.write(json.dumps(frame).encode() + b"\n")
        self.child.stdin.flush()

    def input(self, data):
        self.frame({"type": "input", "data": base64.b64encode(data).decode()})

    def next(self, timeout=5):
        deadline = time.monotonic() + timeout
        while b"\n" not in self.buffer:
            remaining = deadline - time.monotonic()
            if remaining <= 0 or not select.select([self.child.stdout], [], [], remaining)[0]:
                raise AssertionError("native stdio frame timed out")
            data = os.read(self.child.stdout.fileno(), 65536)
            if not data:
                raise AssertionError("native stdio ended before expected frame: " + self.child.stderr.read().decode())
            self.buffer += data
        line, self.buffer = self.buffer.split(b"\n", 1)
        assert len(line) < 128 * 1024
        frame = json.loads(line)
        self.frames.append(frame)
        assert frame["type"] != "error", frame
        if frame["type"] == "output":
            chunk = base64.b64decode(frame["data"], validate=True)
            assert len(chunk) <= 64 * 1024
            self.output += chunk
        return frame

    def until_frame(self, kind):
        while True:
            frame = self.next()
            if frame["type"] == kind:
                return frame

    def until(self, marker):
        while marker not in self.output:
            self.next()
        return self.output

    def close(self):
        if self.child.poll() is None:
            self.child.stdin.close()
            self.child.wait(timeout=5)
        assert self.child.returncode == 0
        clients.remove(self)

with tempfile.TemporaryDirectory(prefix="sh-pty-", dir="/private/tmp" if sys.platform == "darwin" else "/tmp") as tmp:
    root = pathlib.Path(tmp)
    root.chmod(0o700)
    cwd = root / "s" / "own-org" / "own-repo"
    cwd.mkdir(parents=True)
    (root / "bin").mkdir()
    (root / "lib").mkdir()
    shutil.copytree(sdk, root / "lib" / "zmux-sdk")
    shutil.copy(pathlib.Path(__file__).resolve().parent.parent / "infra" / "sandbox" / "smithers-terminal-attach.mjs", root / "bin" / "smithers-terminal-attach")
    shell = root / "bin" / "smithers-terminal-shell"
    shutil.copy(pathlib.Path(__file__).resolve().parent.parent / "infra" / "sandbox" / "smithers-terminal-shell", shell)
    shell.chmod(0o755)
    socket = str(root / ".smithers" / "sessions.sock")
    env = {"HOME": str(root), "PATH": "/usr/local/bin:/usr/bin:/bin", "SHELL": "/bin/bash", "TERM": "xterm-256color", "LANG": "C.UTF-8"}
    daemon = subprocess.Popen(["/usr/bin/env", "-i", *[f"{k}={v}" for k,v in env.items()], str(binary / "zmuxd"), "--idle-seconds", "0"], env={**os.environ, "SH_TEST_PRIVATE_SENTINEL": "must-not-reach-shell"}, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
    def cli(*args):
        return subprocess.check_output([str(binary / "zmux"), "--socket", socket, "--no-spawn", *args], env=env, stderr=subprocess.PIPE)
    try:
        deadline = time.monotonic() + 5
        while not os.path.exists(socket):
            assert time.monotonic() < deadline and daemon.poll() is None
            time.sleep(0.01)
        cli("new", session, "--command", str(shell), "--cwd", str(cwd))
        first = Client(root, env)
        assert not first.ready["exited"]
        first.input(b"printf 'FORBIDDEN''_MARKER\\n'\n")
        # Leave one valid large line pending, then coalesce its delimiter and
        # many complete frames. Only residual/individual-line size is bounded.
        pending = json.dumps({"type":"input", "data":"A" * 90000}).encode()
        first.child.stdin.write(pending)
        first.child.stdin.flush()
        time.sleep(0.05)
        burst = b"\n" + json.dumps({"type":"input", "data":""}).encode() + b"\n"
        first.child.stdin.write(burst + (json.dumps({"type":"input", "data":""}).encode() + b"\n") * 3000)
        first.child.stdin.flush()
        first.frame({"type":"mode","write":True})
        first.input(b"printf 'FIRST''_READY\\n'\n")
        assert b"FORBIDDEN_MARKER" not in first.until(b"FIRST_READY")
        first.input(b"printf 'CWD=%s\\n' \"$PWD\"; test -z \"${SH_TEST_PRIVATE_SENTINEL+x}\" && printf 'ENV''_CLEAN\\n'; export RETAINED_VALUE=kept\n")
        assert ("CWD=" + str(cwd)).encode() in first.until(b"ENV_CLEAN")
        first.input(b"printf '\\342\\234\\223''_UTF8\\n'\n")
        first.until("✓_UTF8".encode())
        first.input(b"sleep 30\n")
        time.sleep(0.1)
        first.input(b"\x03printf 'INTERRUPT''_OK\\n'\n")
        first.until(b"INTERRUPT_OK")
        first.frame({"type":"resize","rows":31,"cols":107})
        first.input(b"stty size; printf 'SIZE''_DONE\\n'\n")
        assert b"31 107" in first.until(b"SIZE_DONE")
        first.input(b"printf 'PENDING''_SURVIVED\\n'")
        # Even radically different viewer dimensions must not resize or clear input.
        second = Client(root, env, cols=5, rows=3)
        second.until(b"SIZE_DONE")
        second.frame({"type":"resize","rows":4,"cols":6})
        first.input(b"\n")
        first.until(b"PENDING_SURVIVED")
        second.until(b"PENDING_SURVIVED")
        first.input(b"stty size; printf 'UNCHANGED''_SIZE\\n'\n")
        assert b"31 107" in first.until(b"UNCHANGED_SIZE")
        second.close()
        first.close()
        third = Client(root, env)
        third.until(b"PENDING_SURVIVED")
        third.frame({"type":"mode","write":True})
        third.input(b"printf 'RETAINED=%s\\n' \"$RETAINED_VALUE\"\n")
        third.until(b"RETAINED=kept")
        third.input(b"printf '\\033[?1049h\\033[2J\\033[HALT''_SCREEN'\n")
        third.until(b"ALT_SCREEN")
        third.close()
        fourth = Client(root, env)
        assert b"\x1b[?1049h" in fourth.until(b"ALT_SCREEN")
        fourth.frame({"type":"mode","write":True})
        fourth.input(b"printf '\\033[?1049l'; printf 'FINAL''_OK\\n'\n")
        fourth.until(b"FINAL_OK")
        fourth.input(b"exit\n")
        fourth.until(b"Shell exited. Press Enter to start a new shell.")
        fourth.close()
        waiting = Client(root, env, cols=5, rows=3)
        waiting.until(b"Shell exited. Press Enter to start a new shell.")
        waiting.input(b"\nprintf 'OBSERVER''_MUST_NOT_RUN\\n'\n")
        waiting.close()
        restarted = Client(root, env)
        restarted.until(b"Shell exited. Press Enter to start a new shell.")
        restarted.frame({"type":"mode","write":True})
        for control in [b"\x03", b"\x04", b"\x1c", b"\x1a"]:
            restarted.input(control)
            time.sleep(0.05)
        restarted.input(b"printf 'NOT''_STARTED\\n'\n")
        restarted.input(b"\nprintf 'RESTART''_OK\\n'\n")
        restarted.until(b"RESTART_OK")
        assert b"OBSERVER_MUST_NOT_RUN" not in restarted.output
        assert b"NOT_STARTED" not in restarted.output
        restarted.input(b"export AFTER_RESTART_MARK=kept; printf 'CHILD''_READY\\n'; sleep 30\n")
        restarted.until(b"CHILD_READY")
        time.sleep(0.1)
        restarted.input(b'\x03printf \'AFTER_INTERRUPT=%s\\n\' "$AFTER_RESTART_MARK"\n')
        restarted.until(b"AFTER_INTERRUPT=kept")
        old_notice = len(restarted.output)
        restarted.input(b"kill -9 $$\n")
        while b"Shell exited. Press Enter to start a new shell." not in restarted.output[old_notice:]:
            restarted.next()
        restarted.input(b"\nprintf 'AFTER_KILL''_READY\\n'\n")
        restarted.until(b"AFTER_KILL_READY")
        restarted.close()
        # Generic library shells can still truly exit. Viewers and mode/driver
        # changes must never respawn such an exited native pane.
        exited_session = "b01e0000-0000-4000-8000-000000000002"
        cli("new", exited_session, "--command", "/bin/bash --noprofile --norc", "--cwd", str(cwd))
        cli("send", exited_session, "exit", "--enter")
        cli("wait", exited_session, "--exit", "--timeout-ms", "5000")
        for eager_driver in [False, True]:
            viewer = Client(root, env, name=exited_session, early_write=eager_driver)
            assert viewer.ready["exited"]
            viewer.until_frame("ended")
            viewer.close()
        print("Pinned native daemon + official SDK stdio: VT/alternate replay, UTF8, Ctrl-C, driver resize, passive viewer noninterference, state/cwd/env retention, restart-prompt controls, post-restart foreground interrupt, SIGKILL recovery and exited-pane no-respawn verified.")
    finally:
        for client in clients[:]:
            if client.child.poll() is None:
                client.child.terminate()
                client.child.wait(timeout=5)
        daemon.terminate()
        daemon.wait(timeout=5)
