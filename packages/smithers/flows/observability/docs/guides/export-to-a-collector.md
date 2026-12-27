---
title: "Export to an OTLP collector"
description: "Wire Otlp.layerFetch into a running program: the collector endpoint, the service identity, authentication headers, export cadence, the shutdown flush, and what happens when the collector is down."
sidebar:
  order: 1
---

`Otlp` posts logs, metrics, and traces to an OTLP/HTTP collector as JSON. This
guide covers the options you set once at startup and the behavior you should
expect from them afterwards.

## Provide the layer

```ts
import { Otlp } from "@smthrs/observability"
import * as Effect from "effect/Effect"

const telemetry = Otlp.layerFetch({
  baseUrl: "http://localhost:4318",
  serviceName: "deploy-status"
})

// `program` is your application effect, unchanged from its non-telemetry form.
const outcome = program.pipe(Effect.provide(telemetry), Effect.scoped)
```

The layer is scoped: give it a lifetime with `Effect.scoped`, or build it as
part of a runtime that owns a scope. Signals post below `baseUrl` at
`/v1/logs`, `/v1/metrics`, and `/v1/traces`, so a base URL with a path prefix
is honored: `http://collector:4318/tenant/9` posts to
`http://collector:4318/tenant/9/v1/traces`.

`Otlp.layer` is the same wiring without the `fetch` binding. Use it when the
host must supply its own HTTP client:

```ts
import { NodeHost } from "@smthrs/platform-node"
import * as Layer from "effect/Layer"

const telemetry = Otlp.layer({ baseUrl: "http://localhost:4318" }).pipe(
  Layer.provide(NodeHost.NodeHttpClient.layerUndici)
)
```

## Name the service

`serviceName` and `serviceVersion` become the `service.name` and
`service.version` resource attributes on every exported signal, and they are
how a collector holding several processes tells them apart. Omitted, they fall
back to `Otlp.defaultServiceName` (`flows`) and `Otlp.defaultServiceVersion`
(this package's release version), which is a reasonable default for a Smithers
CLI process and a poor one for your application.

Add deployment facts as `attributes`:

```ts
const telemetry = Otlp.layerFetch({
  baseUrl: "https://otlp.example.com",
  serviceName: "deploy-status",
  serviceVersion: "2.4.1",
  attributes: {
    "deployment.environment.name": "production",
    "service.instance.id": process.env.HOSTNAME ?? "local"
  }
})
```

Attribute values are strings, finite numbers, booleans, or homogeneous arrays
of those. The full bounds are in
[Validation at layer acquisition](../concepts/validated-acquisition.md).

## Authenticate

`headers` is sent with every export request, which is where a vendor token
goes:

```ts
const telemetry = Otlp.layerFetch({
  baseUrl: "https://otlp.example.com",
  serviceName: "deploy-status",
  headers: { authorization: "Bearer YOUR_TOKEN" }
})
```

Read the token from the environment or your secret store. A credential in the
URL is refused. Use HTTPS for remote collectors with custom headers. Loopback
collectors on `localhost`, `127.0.0.0/8`, or `[::1]` can use HTTP. Declare any
public header a remote HTTP collector requires in `plaintextHeaders`.

Fetch redirects are refused, including same-origin redirects. Configure the
collector's final URL. Other HTTP transports must refuse redirects themselves.
For fetch options such as `credentials: "omit"`, provide
`FetchHttpClient.RequestInit` around the whole exporting effect:

```ts
import * as FetchHttpClient from "effect/http/FetchHttpClient"

const outcome = program.pipe(
  Effect.provide(telemetry),
  Effect.provideService(FetchHttpClient.RequestInit, { credentials: "omit" }),
  Effect.scoped
)
```

Options supplied only to the inner HTTP-client layer are replaced by the
redirect policy. Ambient options are retained except `redirect`, which is
always `"manual"`. Redirect responses fail export through the existing failure
handling below; they never forward credentials or signal bodies.

## Control the cadence and the flush

`exportInterval` sets how often all three signals batch and post. Omitted, each
signal keeps Effect's own default. `shutdownTimeout` bounds the final flush
when the layer's scope closes.

```ts
const telemetry = Otlp.layerFetch({
  baseUrl: "http://localhost:4318",
  serviceName: "deploy-status",
  exportInterval: "10 seconds",
  shutdownTimeout: "5 seconds"
})
```

Closing the scope is the deterministic flush. A short program may deliver
nothing on the interval and everything at shutdown, so read what a collector
received only after the scope has closed.

## Turn export off explicitly

`Otlp.layerNoop` provides nothing and exports nothing. It exists so a host that
has no collector, or a browser build that has not opted in, switches layers
rather than branching around a missing provide:

```ts
const telemetry = collectorUrl === undefined
  ? Otlp.layerNoop
  : Otlp.layerFetch({ baseUrl: collectorUrl, serviceName: "deploy-status" })
```

## What the collector receives

Every request is OTLP/HTTP JSON. Its `user-agent` is
`OTel-OTLP-Exporter-JavaScript-Effect-OtlpTracer/` and the Effect version, with
`OtlpLogger` or `OtlpMetrics` for the other two signals, after any `user-agent`
you set in `headers`.

| Part        | What it carries                                                                                                                                                                                                                                           |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Resource    | `telemetry.sdk.name` (`effect`), `telemetry.sdk.language` (`nodejs` or `webjs`) and `telemetry.sdk.version` (the Effect version), then your `attributes`, `service.name` and `service.version`.                                                           |
| Scope       | Spans and log records name their scope `effect`, with the Effect version. Metrics name their scope for your service.                                                                                                                                      |
| Spans       | Status `1` on success. Status `2` on failure, with the first error's message and one `exception` event per error. Status `0` and the attribute `effect.fiber.interrupted` on interruption. Failure text and attributes are redacted before they leave.    |
| Log records | Your annotations as attributes, plus `effect.fiberId` and, for each log span, `effect.log_span.<label>` holding the elapsed milliseconds as a number. A record logged with a cause adds `exception.type`, `exception.message` and `exception.stacktrace`. |
| Metrics     | Counters, gauges and histograms under the names the producing package declares. A timer's unit is `ms`. A histogram lists every boundary it declares in `explicitBounds` and counts values above the last one in a final bucket.                          |

The names of the spans themselves are in
[Instrumentation and export](../concepts/instrumentation-and-export.md#spans-effect-names).

## What happens when the collector is down

Export failure never fails your program, and it never surfaces as a rejected
promise. Effect's exporter retries a transient failure three times, honoring a
`retry-after` response header on any retried status when one is present, then
disables that exporter for 60 seconds and logs a `Debug` record saying so.
Spans and records produced inside that window are dropped, and delivery resumes
afterwards.

A collector can also return HTTP 200 with OTLP `partialSuccess`. Check
`flows_observability_otlp_rejected` by `signal` for the number of rejected
records. If a JSON reply cannot be read within 8 KiB and the original
ten-second deadline, `flows_observability_otlp_invalid_responses` advances
instead. Neither outcome retries a successful HTTP request.
See [delivery behavior](../api.md#delivery-behavior) for warning codes.

Two consequences worth planning for:

- Keep an ambient logger at `Warn` to see loss even during an outage. Run at
  `Debug` to see when the exporter temporarily disables itself.
- A configuration mistake and a collector outage look the same after
  acquisition. That is why the endpoint is decoded before any exporter exists;
  see [Troubleshooting](../troubleshooting.md) when nothing arrives.

## Next steps

- [Relay browser telemetry through your own Worker](./relay-browser-telemetry.md):
  receive a browser's exports on your own route.
- [Test telemetry without a collector](./testing.md): assert on what would have
  been posted.
- [Wire an OpenTelemetry SDK](./wire-an-opentelemetry-sdk.md): when a collector
  endpoint is not enough.
- [Read the runtime metrics](./read-runtime-metrics.md): what the exported
  series mean.

## Credential redaction

`Otlp.layer` and `Otlp.layerFetch` sanitize every OTLP/JSON payload before
size checks, splitting and transport. Logs (bodies, causes and annotations),
spans (including creation-time attributes), span events and metric attributes
all use the journal's case-insensitive credential key rules and token-shaped
value rules. Nested arrays, objects, OTLP key/value lists and JSON-encoded
structured log arguments are covered. Credential-bearing attributes become a string
`[REDACTED]`, regardless of their original value type. Known numeric token
accounting fields retain their counts, following the journal policy.

This is a credential boundary, not permission to record user content. Emit
content-free event names and metadata; arbitrary prose cannot reliably be
classified as private by its shape.
