/**
 * The proof signing keyring port: the host's signing keys, handed to the reducer so a line with a signing policy
 * verifies every proof's signature before its safe head can move. The secrets live with the host only; a line's
 * state names its keys by id. A host that provides no keyring verifies nothing, so a signing line promotes no proof.
 *
 * @since 1.0.0
 */

import * as Context from "effect/Context"
import type { SigningKey } from "../chain/Model.ts"

/**
 * The keyring service.
 *
 * @category services
 * @since 1.0.0
 */
export class Keyring extends Context.Service<Keyring, ReadonlyArray<SigningKey>>()("smithers-ci/ports/Keyring") {}
