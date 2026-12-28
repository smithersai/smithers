# Distinguish a lost worker from a lost write receipt

December 27, 2026 · CLI and durable flows

The journal records execution progress. A fresh local process can observe that
the recorded worker has exited while the run is still marked running. Show that
evidence separately so another host can recover the same execution under the
existing ownership rules. A quiet worker, a foreign host, a parked run and an
unavailable probe are insufficient evidence. Reading status grants no permission
to execute work.

When the engine refuses to repeat an irreversible action without a key, the
write may have happened. Identify it from the persisted failure tag. Tell the
operator to check the destination. A retry creates another execution and must
respect that refusal, even if the user picks a completed predecessor. Leave
the original failure, journal, cancellation and keyed recovery rules intact.

This follows [Temporal’s activity guidance](https://docs.temporal.io/activity-definition)
and [Restate’s journal model](https://docs.restate.dev/guides/request-lifecycle).
The [operator guide](../../../../packages/smithers/flows/flow/docs/guides/reuse-a-recorded-result.md#check-an-interrupted-cli-run-before-reusing-work)
covers both cases.
