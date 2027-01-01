/** Private Bun boundary for the shared native control host; no Node sidecar.
 * @since 1.0.0
 */

import * as BunChildProcessSpawner from "@effect/platform-bun/BunChildProcessSpawner"
import * as BunCrypto from "@effect/platform-bun/BunCrypto"
import * as BunFileSystem from "@effect/platform-bun/BunFileSystem"
import * as BunPath from "@effect/platform-bun/BunPath"
import * as BunStdio from "@effect/platform-bun/BunStdio"
import * as Database from "@smthrs/database/bun/BunDatabase"
import * as Gateway from "@smthrs/gateway/bun/BunGateway"
import * as Jj from "@smthrs/jj/bun/BunJj"
import * as RequestExecutor from "@smthrs/model/RequestExecutor"
import { BunRuntime as Runtime } from "@smthrs/platform-bun"
import { Layer } from "effect"
import * as FetchHttpClient from "effect/http/FetchHttpClient"
import * as ControlFileSystem from "./ControlFileSystem.ts"
import * as NativeControl from "./NativeControl.ts"
import * as NativeControlDatabase from "./NativeControlDatabase.ts"

// Background flow hosts leave terminal input to the renderer.
const services = Layer.provideMerge(
  BunChildProcessSpawner.layer,
  Layer.mergeAll(BunFileSystem.layer, BunCrypto.layer, BunPath.layer, BunStdio.layer)
)

/** Select existing Bun adapters for the single native control composition.
 * @since 1.0.0
 * @private
 */
export const platform: NativeControl.Platform = {
  host: Layer.provideMerge(ControlFileSystem.layer(), services),
  crypto: BunCrypto.layer,
  database: (file) =>
    NativeControlDatabase.make((filename) => Database.layer({ filename }))(file).pipe(
      Layer.provide(services),
      Layer.orDie
    ),
  observe: (file) =>
    NativeControlDatabase.observe((filename) => Database.layer({ filename, readOnly: true }))(file).pipe(Layer.orDie),
  runtime: Runtime.layer,
  jj: Jj.layerAt,
  // Bun's fetch client exposes no replaceable dispatcher. The existing fixed
  // RequestExecutor transport is explicit about that platform limitation.
  // The fetch client is imported directly because the packaged Bun adapter's
  // FetchHttpClient re-export does not survive bundling.
  httpClient: () => FetchHttpClient.layer,
  requestExecutor: RequestExecutor.layer.pipe(Layer.provide(FetchHttpClient.layer)),
  gateway: Gateway.layer,
  bearerPrincipal: Gateway.bearerPrincipal
}

/** Default Bun composition; private configured hosts reuse the same adapters.
 * @since 1.0.0
 * @private
 */
export const native = NativeControl.make(platform)
