"""Use the installed Smithers Agent, its permission checks and its session store."""
from __future__ import annotations

import json
import os
import shutil
import subprocess
from dataclasses import dataclass
from pathlib import Path
from typing import Any


class AgentError(RuntimeError):
    """A failed command. The prompt and full command line are omitted."""

    def __init__(self, message: str, code: int | None = None):
        super().__init__(message)
        self.code = code


@dataclass(frozen=True)
class Agent:
    """A project. Use one writer per project when continuing its latest session."""

    directory: str | Path = "."
    model: str | None = None
    environment: str | None = None
    executable: str | Path | None = None

    def _call(self, *args: str) -> str:
        binary = self.executable
        if binary is None:
            root = Path(os.environ.get("SMTHRS_INSTALL_DIR") or Path.home() / ".smthrs")
            binary = root / "bin" / "smthrs"
            if not binary.is_file():
                binary = shutil.which("smthrs")
        if not binary:
            raise AgentError("Install Smithers or set executable to its absolute path.")
        command = [str(Path(binary).expanduser().absolute()), "tui", *args]
        if self.environment is not None:
            if not self.environment.strip():
                raise ValueError("environment must name a saved location or device")
            command.append("--environment=" + self.environment)
        try:
            result = subprocess.run(
                command, cwd=self.directory, stdin=subprocess.DEVNULL,
                capture_output=True, encoding="utf-8", errors="replace", check=False,
            )
        except OSError as error:
            raise AgentError(f"Cannot start Smithers in this directory ({error.strerror}).") from error
        if result.returncode:
            raise AgentError(result.stderr.strip() or "Smithers failed", result.returncode)
        return result.stdout.removesuffix("\n")

    def ask(self, prompt: str, *, resume: bool = False, allow_actions: bool = False,
            budget_tokens: int | None = None) -> str:
        """Print one answer. Actions require explicit permission on each call."""
        if not prompt.strip() or "\x00" in prompt:
            raise ValueError("Supply a nonempty prompt without NUL")
        if type(resume) is not bool or type(allow_actions) is not bool:
            raise TypeError("resume and allow_actions must be booleans")
        if allow_actions and os.getenv("SMITHERS_TUI_APPROVE") == "deny":
            raise AgentError("Actions disabled by SMITHERS_TUI_APPROVE")
        # Older CLIs forward a separate value to the terminal even for
        # --print=TEXT. A leading dash would then be parsed as a new flag.
        if prompt.startswith("-"):
            prompt = " " + prompt
        args = ["--approve", "all" if allow_actions else "deny", "--print=" + prompt]
        if resume:
            args.append("--continue")
        if budget_tokens is not None:
            if type(budget_tokens) is not int or not 0 < budget_tokens <= 2**53 - 1:
                raise ValueError("budget_tokens must be a positive safe integer")
            args.append("--budget-tokens=" + str(budget_tokens))
        if self.model is not None:
            if not self.model.strip():
                raise ValueError("model must name a seat")
            args.append("--model=" + self.model)
        return self._call(*args)

    def latest_record(self) -> dict[str, Any]:
        """Inspect the latest conversation independently of any model call."""
        try:
            value = json.loads(self._call("--record"))
        except json.JSONDecodeError as error:
            raise AgentError("Smithers returned invalid JSON") from error
        if not (isinstance(value, dict) and type(value.get("version")) is int
                and value["version"] == 1 and isinstance(value.get("turns"), list)
                and all(isinstance(turn, dict) for turn in value["turns"])):
            raise AgentError("Unsupported Smithers change record")
        return value
