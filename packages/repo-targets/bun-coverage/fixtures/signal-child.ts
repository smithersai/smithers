import { choose } from "./source.ts"
if (choose(true) !== "positive") throw new Error("Wrong source result")
const stop = () => process.exit(23)
if (process.argv[2] !== "unhandled") process.on("SIGTERM", stop)
if (process.argv[2] === "stdin") {
  process.stdin.once("data", (bytes) => {
    if (bytes.toString() !== "q") throw new Error("Wrong stop request")
    stop()
  })
}
console.log("ready")
setInterval(() => {}, 1_000)
