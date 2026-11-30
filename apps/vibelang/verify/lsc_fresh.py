#!/usr/bin/env python3
"""Install the pinned Smithers LemmaScript fork and restore its portable executable link."""
import fcntl
import json
import os
import pathlib
import subprocess
import sys
import tempfile

ROOT = pathlib.Path(__file__).resolve().parent
TOOLS = ROOT / '.tools'
PIN = json.loads((ROOT / 'lemmascript.lock.json').read_text())
PACKAGE = TOOLS / 'lemmascript' / PIN['sha256']


def stale(package: pathlib.Path = PACKAGE) -> bool:
    built = package / 'tools/dist/lsc.js'
    if not built.exists(): return True
    stamp = built.stat().st_mtime
    inputs = [package / 'package.json', package / 'tools/tsconfig.json', *(package / 'tools/src').rglob('*.ts')]
    return any(path.exists() and path.stat().st_mtime > stamp for path in inputs)


def link(tools: pathlib.Path = TOOLS, package: pathlib.Path = PACKAGE):
    """Make tools/bin/lsc a relative link to the package build, replacing a copy or an absolute link."""
    lsc = tools / 'bin/lsc'
    target = os.path.relpath(package / 'tools/dist/lsc.js', lsc.parent)
    if lsc.is_symlink() and os.readlink(lsc) == target: return
    lsc.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=lsc.parent) as temporary:
        replacement = pathlib.Path(temporary) / 'lsc'
        replacement.symlink_to(target)
        os.replace(replacement, lsc)


def main():
    PACKAGE.parent.mkdir(parents=True, exist_ok=True)
    with (PACKAGE.parent / '.install.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if not PACKAGE.exists():
            with tempfile.TemporaryDirectory(dir=PACKAGE.parent) as temporary:
                scratch = pathlib.Path(temporary)
                archive = scratch / 'lemmascript.tar.gz'
                source = scratch / 'source'
                source.mkdir()
                url = f"https://codeload.github.com/smithersai/lemmascript/tar.gz/{PIN['revision']}"
                subprocess.run(['bash', str(ROOT / 'fetch.sh'), url, PIN['sha256'], str(archive)], check=True, stdout=sys.stderr)
                subprocess.run(['tar', '-xzf', str(archive), '--strip-components=1', '-C', str(source)], check=True)
                subprocess.run(['npm', 'ci', '--include=dev', '--ignore-scripts', '--no-audit', '--no-fund'], cwd=source, check=True, stdout=sys.stderr)
                subprocess.run(['npm', 'run', 'build'], cwd=source, check=True, stdout=sys.stderr)
                (source / 'tools/dist/lsc.js').touch()
                source.rename(PACKAGE)
        elif stale():
            subprocess.run(['npm', 'run', 'build'], cwd=PACKAGE, check=True, stdout=sys.stderr)
            (PACKAGE / 'tools/dist/lsc.js').touch()
        link()


if __name__ == '__main__':
    main()
