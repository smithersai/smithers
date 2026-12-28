# @smthrs/fuzz

Feedback-guided fuzzing over Effect's Schema-derived `Arbitrary`, with deterministic fiber scheduling and virtual time. Import `Fuzz` and `FuzzSimulation` from the package root in browsers, Workers, Node or Bun.

The TypeScript implementation has been [submitted to Effect](https://github.com/Effect-TS/effect/pull/11146). Keep using this package until a published Effect version includes the fuzz APIs. The peer range is `effect@^4.1.1`; the test suite also passes on 4.1.2, 4.1.4, 4.1.7, 4.2.0 and 4.2.2. `internal/arbitrary/model.ts` holds only the generator protocol and helpers used here; the formatter is Effect's public `Formatter` API. The npm declarations strip `Arbitrary.gen`; the local protocol mirrors that type-only member. No runtime changes to Effect are required. The package builds its declaration boundary with its upstream compiler settings, so stricter consumer settings do not recheck the contribution copy. `prepare` creates those declarations during installation.

See [the guide](docs/README.md). Filesystem corpus storage and Vitest integration live in `@smthrs/testing/Vitest`.

```ts
import { Fuzz } from "@smthrs/fuzz"
import { Arbitrary, Effect, Schema } from "effect"
const result = Fuzz.run(Arbitrary.schema(Schema.Int), (n) => n + 0 === n, { executions: 1000, seed: 1 })
Effect.runPromise(result)
```

Corpus-tail crossover appends words without spreading a whole tape into a
function call. Both this package and the upstream contribution exercise a
200,000-word tape to catch JavaScript argument-limit regressions.
