"""Prepare pinned questions, emit answer-free prompts and grade single-attempt runs."""
import argparse
import ast
import hashlib
import json
import subprocess
import sys
from pathlib import Path
from urllib.request import urlopen

from custom import workflow_cases
from prompt import prompt

HERE = Path(__file__).resolve().parent
BBH = "9ee07bd481feebf959a6b59d61ea57bdcf30964d"
RAW = "https://raw.githubusercontent.com"
AIME = "https://huggingface.co/datasets/opencompass/AIME2025/resolve/a6ad95f611d72cf628a80b58bd0432ef6638f958"
SOURCES = {
    "gsm8k.jsonl": f"{RAW}/openai/grade-school-math/3101c7d5072418e28b9008a6636bde82a006892c/grade_school_math/data/test.jsonl",
    "crux.jsonl": f"{RAW}/facebookresearch/cruxeval/190faf16d175b5847b0af05d937872b1fb395942/data/cruxeval.jsonl",
    "aimeI.jsonl": f"{AIME}/aime2025-I.jsonl",
    "aimeII.jsonl": f"{AIME}/aime2025-II.jsonl",
}
HASHES = {name: digest for digest, name in
          (line.split() for line in (HERE / "data.sha256").read_text().splitlines())}


def digest(data):
    return hashlib.sha256(data).hexdigest()


def corpus(directory, fetch=False):
    if fetch:
        directory.mkdir(parents=True, exist_ok=True)
    for name, expected in HASHES.items():
        path = directory / name
        if fetch and not path.exists():
            if name == "cell.json":
                data = (HERE.parent / "cell-comparison/tasks.json").read_bytes()
            else:
                url = SOURCES.get(name, f"{RAW}/suzgunmirac/BIG-Bench-Hard/{BBH}/bbh/{name}")
                with urlopen(url, timeout=60) as response:
                    data = response.read(4_000_000)
            if digest(data) != expected:
                raise ValueError(f"unexpected download for {name}")
            path.write_bytes(data)
        if digest(path.read_bytes()) != expected:
            raise ValueError(f"corpus mismatch for {name}")

    tasks = workflow_cases()
    tasks["aime25"] = [[row["question"], str(int(row["answer"].removesuffix(r"^\circ")))]
                       for part in ("I", "II")
                       for row in map(json.loads, (directory / f"aime{part}.jsonl").read_text().splitlines())]
    tasks["crux"] = [[row["code"] + "\n\nf(" + row["input"] + ")", row["output"]]
                     for row in map(json.loads, (directory / "crux.jsonl").read_text().splitlines())]
    for name in HASHES:
        if name == "cell.json":
            for row in json.loads((directory / name).read_bytes())["tasks"]:
                text = row["instruction"] + " " + json.dumps(row["data"], separators=(",", ":"))
                tasks.setdefault("cell-" + row["family"], []).append([text, row["expected"]])
        elif name.endswith(".json"):
            tasks[Path(name).stem] = [[row["input"], row["target"]]
                                      for row in json.loads((directory / name).read_bytes())["examples"]]
    tasks["gsm8k"] = [[row["question"], row["answer"].split("#### ")[1].replace(",", "")]
                      for row in map(json.loads, (directory / "gsm8k.jsonl").read_text().splitlines())]
    return tasks


def batches(tasks):
    for name, cases in tasks.items():
        start = 0
        while start < len(cases):
            step = {"aime25": 1, "crux": 20, "affected": 10, "retries": 10}.get(name, 10 if start == 0 else 40)
            part = cases[start:start + step]
            text = prompt(name, [q for q, _ in part])
            yield dict(name=name, start=start, n=len(part), prompt=text, promptHash=digest(text.encode()))
            start += len(part)


def literal_key(value):
    # Python considers True == 1, even inside lists and dictionaries.
    if isinstance(value, dict):
        return (dict, frozenset((literal_key(k), literal_key(v)) for k, v in value.items()))
    if isinstance(value, (list, tuple)):
        return (type(value), tuple(map(literal_key, value)))
    if isinstance(value, set):
        return (set, frozenset(map(literal_key, value)))
    return (type(value), value)


def correct(name, answer, target):
    if name != "crux":
        return json.dumps(answer, sort_keys=True) == json.dumps(target, sort_keys=True)
    # Parse only bounded literals. Never execute a function or a completion.
    if not isinstance(answer, str) or len(answer) > 4096:
        return False
    try:
        return literal_key(ast.literal_eval(answer)) == literal_key(ast.literal_eval(target))
    except (ValueError, TypeError, SyntaxError, RecursionError):
        return False


def validate(batch, row, model, effort):
    if row.get("status") == "incomplete":
        raise ValueError("incomplete attempt, preserve it and start a separate campaign")
    if (row["model"], row["effort"]) != (model, effort):
        raise ValueError("model or effort mismatch")
    if type(row["start"]) is not int or type(row["n"]) is not int:
        raise ValueError("invalid batch coordinates")
    if any(row[k] != batch[k] for k in ("name", "start", "n", "promptHash")):
        raise ValueError("unexpected batch or prompt")
    if not isinstance(row["answers"], list) or len(row["answers"]) != batch["n"]:
        raise ValueError("ambiguous answer alignment")
    if type(row["tokens"]) is not int or row["tokens"] < 0:
        raise ValueError("invalid token count")


def score(tasks, rows, model, effort):
    planned = {(b["name"], b["start"]): b for b in batches(tasks)}
    results = []
    for row in rows:
        name, start = row["name"], row["start"]
        batch = planned.pop((name, start), None)
        if batch is None:
            raise ValueError(f"duplicate or unknown batch {name} {start}")
        validate(batch, row, model, effort)
        missed = [i for i, a in enumerate(row["answers"], start)
                  if not correct(name, a, tasks[name][i][1])]
        results.append(dict(name=name, start=start, n=batch["n"], missed=missed,
                            tokens=row["tokens"], promptHash=batch["promptHash"],
                            answerHash=digest(json.dumps(row["answers"], sort_keys=True).encode())))
    if not results:
        raise ValueError("empty campaign")
    return dict(version=1, model=model, effort=effort, sizes={k: len(v) for k, v in tasks.items()},
                batches=sorted(results, key=lambda r: (r["name"], r["start"])))


def run(tasks, args):
    # The adapter receives just one prompt on stdin and must attest the served model and effort.
    args.answers.mkdir(exist_ok=True, parents=True)
    for batch in batches(tasks):
        if args.suite and batch["name"] not in args.suite:
            continue
        path = args.answers / f'{batch["name"]}-{batch["start"]}.json'
        if path.exists():
            validate(batch, json.loads(path.read_text()), args.model, args.effort)
            continue
        # Reserve before dispatch. A failed or interrupted call leaves an explicit
        # incomplete receipt. It must never turn into a second trial on resume.
        with path.open("x") as f:
            identity = {k: batch[k] for k in ("name", "start", "n")}
            json.dump(dict(identity, status="incomplete", promptHash=batch["promptHash"]), f)
        output = subprocess.run(args.adapter, input=batch["prompt"].encode(),
                                check=True, stdout=subprocess.PIPE, timeout=900)
        row = json.loads(output.stdout)
        for key, value in identity.items():
            row.setdefault(key, value)
        validate(batch, row, args.model, args.effort)
        receipt = {key: row[key] for key in (*identity, "model", "effort", "answers", "tokens", "promptHash")}
        temp = path.with_suffix(".tmp")
        temp.write_text(json.dumps(receipt))
        temp.replace(path)
        print(path, file=sys.stderr, flush=True)


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("operation", choices=["fetch", "list", "prompts", "run", "grade"])
    cli.add_argument("data", type=Path)
    cli.add_argument("--answers", type=Path)
    cli.add_argument("--model")
    cli.add_argument("--effort")
    cli.add_argument("--suite", action="append")
    cli.add_argument("--adapter", nargs=argparse.REMAINDER)
    args = cli.parse_args()
    tasks = corpus(args.data, args.operation == "fetch")
    if args.suite and not set(args.suite).issubset(tasks):
        cli.error("unknown suite")
    if args.operation in ("fetch", "list"):
        print(json.dumps({k: len(v) for k, v in tasks.items()}, indent=2))
    elif args.operation == "prompts":
        for batch in batches(tasks):
            if not args.suite or batch["name"] in args.suite:
                print(json.dumps(batch))
    else:
        if not (args.model and args.effort and args.answers):
            cli.error("supply --model, --effort and --answers")
        if args.operation == "run":
            if not args.adapter:
                cli.error("supply --adapter as the final option")
            run(tasks, args)
        else:
            if args.suite:
                cli.error("grade takes the entire answers directory")
            rows = (json.loads(p.read_text()) for p in sorted(args.answers.glob("*.json")))
            print(json.dumps(score(tasks, rows, args.model, args.effort), indent=2))


if __name__ == "__main__":
    main()
