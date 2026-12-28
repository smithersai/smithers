# Changelog

## Unreleased

- A property that ends interrupted is an `Interrupted` finding. Before, it ended the run and discarded every other finding.
- A failure is saved as a value only if the decoded value still fails; otherwise as a generator tape. JSON loses `-0` and
  null prototypes, so such a fixture used to pass with the bug unfixed. Fixtures saved earlier are not checked again.
- Every slice of a preempted fiber reads its own schedule word on Effect 4.1.4 and later. Before, only the first did, so
  most interleavings were never tried.
- Shrinking stops 20 seconds after `duration` at the latest. A run that ends while shrinking logs and saves its smallest
  failing input.
- A replayed schedule without its execution driver is a `Configuration` error instead of `Passed`.
- An error during the search carries its seed, execution, replay token and the findings before it.
- Effect's `Random` replays under `FuzzSimulation`, and interrupting many sleepers no longer takes quadratic time.
- New report fields: `Finding.fixtures`, `Stats.limited`, `FuzzError.replay` and `FuzzError.findings`.
- An unreadable search input is skipped, a `NaN` score is ignored, and a `duration` under which nothing could run is a
  `Configuration` error.
- The virtual clock treats negative sleeps as already due. Invalid step and slice limits fail before the property runs.
- Corpus replay accepts CRLF files. A codec that returns a non-string saves a replayable tape and reports the error.
- The statistics reference explains how repeated hits contribute to feature counts.

## 1.0.0-rc.16

Copy the Effect fork's feedback-guided fuzzer and deterministic simulation.
