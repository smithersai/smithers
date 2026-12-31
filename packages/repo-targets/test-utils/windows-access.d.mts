export declare function assertPrivateWindowsPaths(paths: ReadonlyArray<string>): void
export declare function checkGrants(paths: ReadonlyArray<string>, output: string): void
export declare function denyDirectoryRight(path: string, right: "RD" | "WD"): () => void
export declare function denyFileRead(path: string): () => void
