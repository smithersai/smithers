---
"@smthrs/fuzz": minor
---

Fuzzing keeps every failure it finds, and its replays say what they tested:

- A property that ends interrupted is an `Interrupted` finding instead of ending the run without a report. Interrupting
  the run itself still propagates.
- A failure is saved as a value only if the decoded value still fails; otherwise as a generator tape. JSON loses `-0` and
  null prototypes, so such a fixture used to pass with the bug unfixed. Fixtures saved earlier are not checked again.
- `FuzzSimulation` reads one schedule word per slice on Effect 4.1.4 and later too, replays Effect's `Random`, and
  withdraws interrupted sleepers without a quadratic scan. A schedule recorded on one Effect version can differ on another.
- Shrinking stops 20 seconds after `duration` at the latest. A run that ends while shrinking logs its replay token and
  saves the smallest failing input, marked unconfirmed.
- A `FuzzError` raised by the search names the seed and execution, and carries `replay` and `findings`.
- `Finding.fixtures` lists the saved failures a finding stands for, and `Stats.limited` counts executions that reached
  the simulation's step limit.

Two inputs that used to pass are now `Configuration` errors: replaying a fiber schedule without its `execution`, and a
`duration` of zero or less that leaves nothing to run. Code that matches every `Failure` tag needs an `Interrupted` case.
