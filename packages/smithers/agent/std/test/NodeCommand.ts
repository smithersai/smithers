import { sep } from "node:path"

// TestRunner always invokes Bash, including Git Bash on Windows. A drive
// path must survive shell parsing as one word, even under Program Files.
export const nodeCommand = `'${process.execPath.split(sep).join("/").replaceAll("'", "'\\''")}'`
