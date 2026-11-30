export type Product = "terminal" | "debugger" | "workbench"
export interface Release {
  readonly sha256: string
  readonly archive: string | undefined
  readonly tag: string | undefined
}
export function release(env?: NodeJS.ProcessEnv): Release
export function output(product: Product, sha256: string): string
export function materialize(product: Product, cwd: string, pin?: Release): Promise<string>
