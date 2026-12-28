"""Deterministic Smithers workflow exercises. Inputs and oracles are separate."""
import json
from random import Random


def workflow_cases(count=40):
    rng = Random(742)
    affected, retries = [], []
    for index in range(count):
        names = rng.sample([f"pkg-{i:02}" for i in range(40)], 16)
        deps = {name: rng.sample(names[:i], rng.randrange(min(i, 3) + 1))
                for i, name in enumerate(names)}
        changed = sorted(rng.sample(names, 1 + index % 3))
        rebuild = set(changed)
        for name, inputs in deps.items():  # Generated in topological order.
            if rebuild.intersection(inputs):
                rebuild.add(name)
        prompt = ("Each key depends on its listed packages. Return the changed packages "
                  "and all their transitive dependents as a sorted JSON array of names, "
                  "once each. " + json.dumps(dict(dependencies=deps, changed=changed), sort_keys=True))
        affected.append([prompt, sorted(rebuild)])

        events = []
        retry = []
        for name in names[:8]:
            attempts = rng.randint(1, 3)
            state = rng.choice(["passed", "failed", "running"])
            for n in range(1, attempts + 1):
                events.append([name, n, state if n == attempts else "failed"])
            if state == "failed" and attempts < 3:
                retry.append(name)
        events += rng.sample(events, 3)
        rng.shuffle(events)
        prompt = ("Receipts are out of order and can repeat. Each is [job, attempt, status]. "
                  "Only a job whose highest attempt failed and is below 3 can retry. "
                  "Return the eligible job names once each as a sorted JSON array. "
                  + json.dumps(events))
        retries.append([prompt, sorted(retry)])
    return {"affected": affected, "retries": retries}
