# LemmaScript 0.6.6 backend reproductions

The original four reproductions strictly typecheck. `pnpm verify verify/bugs/<name>.ts` fails before proof checking: three during
Dafny resolution and `array-literal-map.ts` during emission. They are tool bugs, not successful negative-contract
tests; no Dafny/Z3 defect was observed.

| Repro | Failure | App form |
| --- | --- | --- |
| `nested-union.ts` | Nested event literal becomes a tuple; named string-union reason becomes a raw string (`expected Event`, `expected Reason`) | Verified typed `accepted`/`refused` constructors make each construction explicit |
| `module-constants.ts` | Module constant referenced only inside a discriminated switch is omitted (`unresolved identifier: LIMIT`) | Real semantic contracts reference `AGENT_NAME` and `MAX_TEXT`; both constants are retained and their values are verified |
| `assert-call.ts` | An assertion forces a method after caller purity classification; generated pure caller illegally invokes it | Production `apply` already calls the indexed lookup method; negative fixtures retain that call when deliberately ignoring its boolean result |
| `array-literal-map.ts` | `.map()` on a spread-array literal loses the receiver type (`Unsupported Dafny method call: .map() on unknown`) | Maps operate on typed record fields; append mutations spread the mapped result |
| `empty-literal-union.ts` | A named string-literal union that includes `""` emits `return Found.;` for `return ""` (`invalid Suffix`) | `src/history/mythical.vibe` asks `isIn(commits, id, state)`, a boolean, instead of returning a state or `""` |
| `inline-literal-union.ts` | An inline union with `""` as a return type emits `type State | ""` (`this symbol not expected in Dafny`) | The same boolean query |
| `forall-exists-witness.dfy` | Dafny 4.11 does not prove an exists-in-forall postcondition from the identical requires clause: Z3 skolemizes the negated goal and no ground term instantiates the hypothesis. Fixed in LemmaScript: `//@ assert forall(i, A ==> exists(k, B)) by exists(k, C)` names the body as a predicate and picks `k` ([compiler fixture](https://github.com/smithersai/lemmascript/blob/96a05ab988bcb171cc863d88b87a6a3825a1052e/tools/fixtures/forall-exists-witness.ts)) | `markdownDecision.inlinePieces` proves every piece copies a part with that part's parity |

These minimal sources preserve the compiler error. Generated Dafny, exact diagnostics, exits and timings are kept
under ignored `verify/.checks/run-*`; the lane report records the reproduction commands. The source is not patched
and no verification obligation is suppressed. The previously supplied probe documents other unsupported shapes
(`ReadonlyMap`, annotation lambdas, indexed `.every`, optional reconstruction); this lane does not use those forms.

## Expanded app proof boundaries (0018)

`finite-round.ts`, `json-codec.ts`, `uri-codec.ts` and `object-constant.ts` are minimal unsupported
operations encountered while inventorying the app. Every source strictly typechecks; the failures occur in
LemmaScript emission or Dafny resolution. They do not count as rejected executable mutations. Decision 0018 names
which production behavior each leaves unproved and the retained host reproduction directory. `test` on a literal pattern proves since LemmaScript’s RegExp subset (0018 third-lane batch 24). The current
`regexp.ts`, `regexp-flags.ts` and `regexp-replace.ts` isolate still-unsupported capture extraction, flags and
replacement; these are tool refusals, not negative-contract evidence. Word boundaries remain covered by the
refusal regression in [the compiler regex test](https://github.com/smithersai/lemmascript/blob/96a05ab988bcb171cc863d88b87a6a3825a1052e/tools/tests/regex.test.ts).

`unicode-case.ts` shows a correct non-ASCII casing contract the backend cannot prove (casing is exact only on ASCII strings, so no false casing claim proves either); `event-key.ts` retains the
production fixed-width storage-key contract that number conversion/padding cannot currently lower. Both have
strictly checked receipts under the host reproduction directories named in 0018.

`filter-method.ts` retains a single-expression filter callback calling a loop-backed verified predicate; the backend
rejects the resulting method call inside its lambda. `empty-string-union.ts` retains an empty string alternative;
the backend emits an invalid empty constructor. Both strictly typecheck; neither failure is a rejected mutation.

`unsafe-integer.ts` demonstrates the mathematical-integer/IEEE-754 boundary; history now validates safe integers
and proves the rank bound inductive. `date-day.ts` retains unsupported host Date lowering. `nullish-contract.ts`
retains unsupported `??` annotation syntax; guarded Map invariants and Set/sort primitives themselves verify.

`annotation-lambda.ts` keeps exact filter equality, including order and multiplicity; the annotation parser rejects
the lambda. `method-spec.ts` keeps a loop-backed verified callee in a caller postcondition; Dafny rejects the method
call as an expression. These explain the remaining compositional receiver boundaries without weakening the intended
claims. Both sources strictly typecheck.

- `record-literal-union.ts`: a correct literal-union field in a returned record emits a string instead of its datatype constructor. Exposed by a wrong-reason mutation; the typed-local version of that same mutation reaches and fails its unchanged contract.
- `sort-membership.ts`: comparator sorting proves order and length but both membership-preservation assertions fail, despite the emitted multiset-permutation axiom. Sort itself is supported; exact membership remains pending.
- `record-identity.ts`: object equality is structural in the backend and reference-based in JavaScript; the tool warns and the correct fresh-copy identity contract fails. Structural frame proofs do not establish object identity.

- `readonly-set.ts`: ReadonlySet.has is not lowered, while the same Set contract verifies. The mock dispatcher owns and passes an actual Set.
- `conditional-method.ts`: the guarded method-call lowering is fixed (0018 batch 30). The reproduction is retained as a positive regression; its discriminant guard now encloses the call. The receiver’s equivalent guarded statement remains valid.

- `union-widening.ts`: a strict TypeScript return widens a string union, but LemmaScript emits incompatible Dafny
  datatypes. Exact value contracts remain in the fixture; no production workaround is added.

- `real-rounding.ts`: exact-real subtraction proves a threshold result that native IEEE-754 rounding violates.
  The proof succeeds and the native assertion intentionally fails; no native arithmetic theorem is claimed.

- `string-concat-unique.ts`: exact concatenation verifies, but the true concat-cancellation uniqueness theorem
  behind budget charge keys cannot be proved by the backend's string reasoning, with or without length hints.
  The production contract states exact construction; the two-conversation workerd regression demonstrates uniqueness.


The resumed lane retains stronger, production-shaped variants: `json-roundtrip.ts` specifies every message field;
`uri-roundtrip.ts` restricts input to printable ASCII so native unpaired-surrogate exceptions cannot explain the
failure; `markdown-safe-link.ts` retains the exact production scheme filter and specifies rejection of JavaScript
links. All three strictly typecheck and fail in emission/resolution, not a proof counterexample. Host directories
are `~/vl/vibelang-bugs/lemmascript-<fixture-name>/`; receipts are in the lane report.

## Web viewport and history-page batch (0018, lane vl-proveall2)

`loop-annotation-placement.ts`: loop
annotations written before `while` are dropped without a diagnostic, so the correct postcondition fails; inside the
loop body they are kept. A method call on a spread array literal (`[...a, ...b].slice(0, n)`) is the
`array-literal-map.ts` receiver-type gap; `historyDecision.vibe` binds the literal to a typed constant first.

Fixed in [the Smithers compiler fork](https://github.com/smithersai/lemmascript) by this batch, each with a passing and a failing fixture and a unit test:
`//@ safe-slice` now clamps one-argument array slices and every string slice (`safe-slice-suffix.ts`); a two-parameter
`map` callback binds the index (`map-index.ts`); a record field declared `real` is a Dafny `real`, where it was an
integer (`real-field.ts`; before the fix `real-field-wrong.ts` verified a false claim); a generic interface or object
alias keeps its type parameters (`generic-record.ts`); `Math.max`/`Math.min` over `real` values use real helpers and an
integer branch of a real conditional is lifted (`real-minmax.ts`; the reproduction `real-math.ts` is removed).


generic-nullish.ts is a valid generic boxed-undefined presence check whose correct false result cannot currently lower: Dafny cannot infer the generic call argument from None. The false-contract twin also failed resolution, so no false proof or contract-rejection credit is claimed. Concrete generic-call instantiation remains an explicit tool boundary (0018, third-lane batch 15).
