// Use the exact ts-morph installed by the proof compiler's own lockfile.
const path = require("node:path");
const { sha256 } = require("./lemmascript.lock.json");
const compiler = path.join(__dirname, ".tools", "lemmascript", sha256, "node_modules", "ts-morph");
exports.morph = require(compiler);
exports.version = require(path.join(compiler, "package.json")).version;
