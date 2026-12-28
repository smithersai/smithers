/**
 * The modules a target loads when its program reads imports with
 * `ImportAnalysis`. A confined run is shown only declared files, so each such
 * target lists all of them; `test/ImportAnalysisModules.test.ts` holds the list
 * to what the modules import.
 *
 * @since 0.1.0
 */

import * as Input from "@smthrs/targets/Input"

/**
 * `ImportAnalysis.ts` and every module of this package it loads.
 *
 * @private
 * @since 1.0.0
 */
export const importAnalysisModules: ReadonlyArray<Input.File> = [
  "ImportAnalysis.ts",
  "internal/ReferenceRecorder.ts",
  "internal/TypeScriptImports.ts",
  "internal/VibeImports.ts"
].map((path) => Input.file(`//packages/repo-targets/src/${path}`))
