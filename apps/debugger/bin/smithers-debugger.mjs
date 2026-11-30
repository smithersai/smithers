#!/usr/bin/env node
// Scripts are VibeLang, so the compiler's loader goes in before anything imports one.
import "vibelang/register"

await import("../src/main.ts")
