/** Loaded after the scripted judge, before the real CLI opens either store. */
import { once } from "node:events"
import { isMainThread } from "node:worker_threads"

if (isMainThread) {
  if (!process.send || !process.disconnect) throw new Error("Missing host-release channel")
  const released = once(process, "message")
  process.send("ready")
  const [message] = await released
  process.disconnect()
  if (message !== "released") throw new Error("Expected host release")
}
