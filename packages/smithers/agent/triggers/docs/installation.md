---
title: "Installation"
description: "Install @smthrs/triggers from npm, what it requires at runtime, the import forms it publishes, and the packages a running host adds on top."
sidebar:
  order: 1
---

## Get the package

```bash
npm install @smthrs/triggers@next effect
```

The `next` tag carries the 1.0 release candidates.

## Requirements

- Node.js 22.19.0 or later.
- [`effect`](https://effect.website) `4.1.1`, which supplies the `Effect`,
  `Schema`, `Clock`, and SQL client types this package's signatures use.
- [`@smthrs/control`](/api/control), the authoritative launch boundary. The
  scheduler's Control-backed runner and every channel dispatch go through it.
- [`@smthrs/database`](/api/database), for the SQL client and the durable
  writer that `SqlTriggerStore` writes through.
- [`@smthrs/flow`](/api/flow) and [`@smthrs/plan`](/api/plan), which declare the
  durable flow `Scheduler.layer` ticks under.

`@smthrs/control`, `@smthrs/database`, `@smthrs/flow` and `@smthrs/plan` are
ordinary dependencies and install with the package. `effect` is a peer
dependency, so the install line names it.

## Import forms

The root entry point re-exports every module as a namespace:

```ts
import { Cron, DispatchReader, Scheduler, SqlTriggerStore, Trigger, TriggerStore, Webhook } from "@smthrs/triggers"
```

Each module is also importable from its own subpath, which is the form these
docs use:

```ts
import * as Scheduler from "@smthrs/triggers/Scheduler"
import * as TriggerStore from "@smthrs/triggers/TriggerStore"
```

The in-memory store for tests lives at its own subpath:

```ts
import * as TestTriggers from "@smthrs/triggers/test/TestTriggers"
```

Three subpath forms are not public and are blocked in the package's export map:
`@smthrs/triggers/migrations/*`, `@smthrs/triggers/internal/*`, and
`@smthrs/triggers/*/index`. `@smthrs/triggers/package.json` is exported.

Migrations are internal on purpose. `SqlTriggerStore.layer` applies
`0001_triggers`, `0002_reservation_lease`, `0003_heartbeat`,
`0004_fire_run_index`, `0005_registered_at`, `0006_fire_newest_index`, and
`0007_resumed_at` in order when it builds, so a host never runs them itself. These create the
trigger and fire tables, add the reservation lease, create the scheduler
heartbeat table, index fires by run, record each trigger's registration time,
index fires in newest-first history order and record the latest resume
time. The new nullable column leaves existing registrations and fire times intact.

## What a running host adds

The package declares triggers and channels; it does not open a database,
reach a control plane, or run a flow engine. A host that actually fires
triggers composes four more layers:

- A SQL client and a durable writer, from
  [`@smthrs/database`](/api/database). `NodeDatabase.layer({ filename })` plus
  `DurableWriter.layer()` is the Node pairing.
- `SqlTriggerStore.layer`, which turns those two into a `TriggerStore`.
- A `Scheduler.Runner`. `Scheduler.layerControlRunner` is the production one
  and requires `Control.Control` from [`@smthrs/control`](/api/control).
- The `FlowRuntime` the host runs its flows on, with the `Digest` and
  `SecureRandom` services that engine keys executions with: `Scheduler.layer`
  ticks on its durable timers. A Node host has the engine from
  [`@smthrs/platform-node`](/api/platform-node) and the services from
  `@effect/platform-node`'s `NodeCrypto.layer`.

The composition is in [Run the scheduler in a host](./guides/run-the-scheduler.md).

## Next step

Register a trigger and watch it launch in the [Quickstart](./quickstart.md).
