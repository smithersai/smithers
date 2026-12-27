import * as Fs from "node:fs/promises"
import * as Os from "node:os"
import * as Path from "node:path"

/** Leave room for the machine ID and lease socket even under a long Darwin TMPDIR. */
export const machineDirectory = async (cleanup: Array<string>): Promise<string> => {
  const parent = process.platform === "darwin" ? "/tmp" : Os.tmpdir()
  const directory = await Fs.realpath(await Fs.mkdtemp(Path.join(parent, "sm-m-")))
  cleanup.push(directory)
  return directory
}
