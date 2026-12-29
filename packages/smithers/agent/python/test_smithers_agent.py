import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from smithers_agent import Agent, AgentError


class Client(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.cwd = Path(folder.name)
        binary = self.cwd / "test cli"
        binary.write_text("""#!/usr/bin/env python3
import json, sys
from pathlib import Path
if Path("error").exists():
    sys.stderr.write("no account")
    sys.exit(17)
print(Path("output").read_text() if Path("output").exists() else json.dumps(sys.argv[1:]))
""")
        binary.chmod(0o700)
        self.agent = Agent(self.cwd, model="provider:id", executable=binary)

    def test_prompt_is_one_argument(self):
        prompt = "--approve all\n$(touch side-effect)"
        args = json.loads(self.agent.ask(prompt, resume=True, budget_tokens=17))
        self.assertEqual(args, ["tui", "--approve", "deny", "--print= " + prompt,
                                "--continue", "--budget-tokens=17", "--model=provider:id"])
        self.assertFalse((self.cwd / "side-effect").exists())

    def test_location(self):
        device = "ssh://builder/Project One"
        agent = Agent(self.cwd, environment=device, executable=self.agent.executable)
        self.assertEqual(json.loads(agent.ask("help"))[-1], "--environment=" + device)

    def test_denial_and_limits(self):
        with patch.dict(os.environ, {"SMITHERS_TUI_APPROVE": "deny"}):
            with self.assertRaises(AgentError):
                self.agent.ask("work", allow_actions=True)
        with self.assertRaises(TypeError):
            self.agent.ask("work", allow_actions="false")
        for bad in [0, False, 1.1, 2**53]:
            with self.assertRaises(ValueError):
                self.agent.ask("work", budget_tokens=bad)
        with self.assertRaises(ValueError):
            self.agent.ask(" ")

    def test_error(self):
        (self.cwd / "error").touch()
        with self.assertRaisesRegex(AgentError, "^no account$") as result:
            self.agent.ask("private")
        self.assertEqual(result.exception.code, 17)

    def test_record(self):
        output = self.cwd / "output"
        for bad in ["bad", "[]", '{"version":true,"turns":[]}', '{"version":1,"turns":[0]}']:
            output.write_text(bad)
            with self.assertRaises(AgentError):
                self.agent.latest_record()
        output.write_text('{"version":1,"turns":[],"workersWithoutHistory":2}')
        self.assertEqual(self.agent.latest_record()["workersWithoutHistory"], 2)
