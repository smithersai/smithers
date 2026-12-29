"""Exercise the client against the source CLI with the repository's offline recording."""
import os
from pathlib import Path
from tempfile import TemporaryDirectory

from smithers_agent import Agent

package = Path(__file__).resolve().parents[2]
recording = package.parents[1] / "apps/tui/test/fixtures/pong.jsonl"
with TemporaryDirectory() as home:
    os.environ.update(HOME=home, SMITHERS_DISABLE_SYSTEM_KEYRING="1")
    project = Agent(home, executable=package / "bin/smithers.mjs", model=f"replay:{recording}")
    first = project.ask("ping")
    second = project.ask("ping again", resume=True)
    if (first, second) != ("pong", "pong") or project.latest_record()["version"] != 1:
        raise RuntimeError("Expected two recorded answers and a version 1 change record")
    print("Opened, continued and inspected a local conversation.")
