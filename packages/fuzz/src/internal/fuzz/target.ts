import type * as Arbitrary from "effect/Arbitrary"
import type * as Effect from "effect/Effect"
import type * as Fuzz from "../../Fuzz.ts"

/** @internal */
export const TargetTypeId = "~effect/Fuzz/Target"

/** @internal */
export interface TargetImpl<A, E, R> extends Fuzz.Target<A, E, R> {
  readonly anonymous: boolean
  readonly arbitrary: Arbitrary.Arbitrary<A>
  readonly property: (value: A) => boolean | Effect.Effect<boolean, E, R>
  readonly codec: Fuzz.Codec<A> | undefined
}

/** @internal */
export const makeTarget = <A, E, R>(
  arbitrary: Arbitrary.Arbitrary<A>,
  property: (value: A) => boolean | Effect.Effect<boolean, E, R>,
  options: Fuzz.TargetOptions<A> & { readonly anonymous?: boolean }
): Fuzz.Target<A, E, R> => {
  const target: TargetImpl<A, E, R> = {
    [TargetTypeId]: TargetTypeId,
    id: options.id,
    revision: options.revision,
    anonymous: options.anonymous === true,
    arbitrary,
    property,
    codec: options.codec
  } as TargetImpl<A, E, R>
  return target
}

/** @internal */
export const jsonCodec = <A>(
  encode: (value: A) => unknown,
  decode: (json: unknown) => A
): Fuzz.Codec<A> => ({
  id: "json",
  encode: (value) => JSON.stringify(encode(value)),
  decode: (text) => decode(JSON.parse(text))
})
