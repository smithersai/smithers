/**
 * The factory namespace (`import { Factory } from "smithers-ci"`): `open` a local line, or `connect` a client to any
 * backend.
 *
 * @since 1.0.0
 */

import { Factory as Clients } from "./Client.ts"
import { open } from "./LocalHost.ts"

/**
 * The factory namespace: the client constructors and `open` for a local line.
 *
 * @category constructors
 * @since 1.0.0
 */
export const Factory = { ...Clients, open } as const
