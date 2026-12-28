import json
import sys
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace

from benchmark import batches, correct, corpus, run, score
from custom import workflow_cases


class Benchmark(unittest.TestCase):
    def setUp(self):
        self.tasks = {"gsm8k": [[str(i), "hidden"] for i in range(12)]}
        self.batch, self.last = batches(self.tasks)
        self.row = dict(self.last, answers=["hidden", "wrong"], model="test", effort="high", tokens=17)

    def test_prompt_and_tail(self):
        self.assertNotIn("hidden", self.batch["prompt"])
        self.assertEqual((self.last["start"], self.last["n"]), (10, 2))
        output = score(self.tasks, [self.row], "test", "high")
        self.assertEqual(output["sizes"], {"gsm8k": 12})
        self.assertEqual(output["batches"][0]["missed"], [11])
        self.assertNotIn("hidden", json.dumps(output))

    def test_reject_invalid_runs(self):
        for changes in [dict(model="other"), dict(effort="low"), dict(start=3),
                        dict(tokens=-1), dict(n=1), dict(answers=[]), dict(promptHash="bad")]:
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                score(self.tasks, [dict(self.row, **changes)], "test", "high")
        for rows in [[], [self.row, self.row]]:
            with self.assertRaises(ValueError):
                score(self.tasks, rows, "test", "high")

    def test_literal_and_exact_scoring(self):
        self.assertTrue(correct("crux", "{ 1 : 'a' }", '{1: "a"}'))
        self.assertFalse(correct("crux", "[1]", "(1,)"))
        self.assertFalse(correct("crux", "{1: [True]}", "{1: [1]}"))
        self.assertFalse(correct("crux", "{True}", "{1}"))
        self.assertFalse(correct("crux", 'print("no")', "None"))
        self.assertFalse(correct("crux", "1" * 4097, "1"))
        self.assertTrue(correct("cell-group", {"a": 1, "b": 2}, {"b": 2, "a": 1}))
        self.assertFalse(correct("cell-group", {"a": True}, {"a": 1}))
        self.assertFalse(correct("gsm8k", 4, "4"))

    def test_workflow_oracles(self):
        tasks = workflow_cases()
        self.assertEqual(tasks, workflow_cases())
        for question, expected in tasks["affected"]:
            data = json.loads(question[question.index("{"):])
            todo = list(data["changed"])
            reached = set()
            while todo:
                package = todo.pop()
                if package not in reached:
                    reached.add(package)
                    todo.extend(k for k, deps in data["dependencies"].items() if package in deps)
            self.assertEqual(expected, sorted(reached))
        for question, expected in tasks["retries"]:
            records = json.loads(question[question.index("[["):])
            latest = {}
            for name, i, state in sorted(records):
                latest[name] = (i, state)
            self.assertEqual(expected, sorted(k for k, (i, s) in latest.items() if i < 3 and s == "failed"))

    def test_data_integrity(self):
        with TemporaryDirectory() as temp:
            (Path(temp) / "aimeI.jsonl").write_text("changed")
            with self.assertRaisesRegex(ValueError, "corpus mismatch"):
                corpus(Path(temp))

    def test_invalid_adapter_output_cannot_be_retried_as_an_unseen_trial(self):
        with TemporaryDirectory() as temp:
            args = SimpleNamespace(answers=Path(temp), model="test", effort="high", suite=None,
                                   adapter=[sys.executable, "-c", "print('bad json')"])
            with self.assertRaises(json.JSONDecodeError):
                run(self.tasks, args)
            args.adapter = ["missing"]
            with self.assertRaisesRegex(ValueError, "incomplete attempt"):
                run(self.tasks, args)

    def test_adapter_resume(self):
        with TemporaryDirectory() as temp:
            adapter = [sys.executable, "-c", """import json, sys, hashlib
text = sys.stdin.buffer.read()
questions = json.loads(text.splitlines()[-1])
print(json.dumps(dict(model='test', effort='high', answers=questions, tokens=12, promptHash=hashlib.sha256(text).hexdigest())))"""]
            args = SimpleNamespace(answers=Path(temp), model="test", effort="high", suite=None, adapter=adapter)
            run(self.tasks, args)
            self.assertEqual(len(list(Path(temp).glob("*.json"))), 2)
            args.adapter = ["missing"]
            run(self.tasks, args)
            args.effort = "low"
            with self.assertRaises(ValueError):
                run(self.tasks, args)


if __name__ == "__main__":
    unittest.main()
