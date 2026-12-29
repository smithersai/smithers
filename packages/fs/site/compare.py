"""Run with python3 -I compare.py [--anonymous] in a local Git repository.

Compare the committed file bytes in up to three recent local branches with
the bytes needed for one copy of each distinct Git blob. No working files,
installs, network, checkout or writes. Only the JSON on stdout is for Grove.
"""
import argparse
import json
import os
import subprocess


def git(*args):
    return subprocess.check_output(
        ["git", "-c", "core.fsmonitor=false", *args],
        env=dict(os.environ, GIT_NO_LAZY_FETCH="1", GIT_ALLOW_PROTOCOL="",
                 GIT_OPTIONAL_LOCKS="0", GIT_NO_REPLACE_OBJECTS="1"),
        stderr=subprocess.DEVNULL, timeout=60,
    )


def recent():
    # Prefer the current branch and checkout history. New clones and repos
    # without reflogs fall back to the most recent local branch tips.
    refs = git("for-each-ref", "--sort=-committerdate",
               "--format=%(refname:strip=2) %(objectname)", "refs/heads")
    tips = dict(line.split(b" ", 1) for line in refs.splitlines())
    if not tips:
        raise SystemExit("Grove needs a local branch with a commit.")
    order = []
    try:
        order.append(git("symbolic-ref", "--short", "-q", "HEAD").strip())
        moves = git("reflog", "show", "-n", "60", "--format=%gs", "--grep-reflog=^checkout:", "HEAD")
        for move in moves.splitlines():
            previous, _, current = move.removeprefix(b"checkout: moving from ").partition(b" to ")
            order.extend([current, previous])
    except subprocess.CalledProcessError:
        pass  # Detached HEAD or no reflog.
    names = dict.fromkeys(name for name in order + list(tips) if name in tips)
    return [(name, tips[name]) for name in list(names)[:3]]


def compare(anonymous):
    branches, seen = [], set()
    total = unique = 0
    for index, (raw, commit) in enumerate(recent(), 1):
        name = raw.decode("utf-8", "replace")
        if anonymous or len(name) > 96 or not all(c.isalnum() or c in "./_+#@-" for c in name):
            name = f"branch-{index}"
        branches.append(name)
        # NUL delimiters keep tabs and newlines in filenames out of the metadata.
        for row in git("ls-tree", "--full-tree", "-rlz", commit).split(b"\0"):
            if not row:
                continue
            _, kind, oid, size = row.partition(b"\t")[0].split()
            if kind != b"blob":  # Submodules have no file size in this tree.
                continue
            total += int(size)
            if oid not in seen:
                seen.add(oid)
                unique += int(size)
    if not total:
        raise SystemExit("No committed file bytes to compare.")
    if len(branches) == 1:
        total *= 3  # Model three agents starting from the same snapshot.
    return {"branches": branches, "fullBytes": total, "sharedBytes": unique}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--anonymous", action="store_true", help="Replace branch names with numbers.")
    try:
        print(json.dumps(compare(parser.parse_args().anonymous)))
    except (OSError, subprocess.SubprocessError, ValueError):
        raise SystemExit("Use a local Git repo with all objects available. No data was sent.")
