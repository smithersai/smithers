import Lean.Data.Json

/-!
# Canonical JSON, as TypeScript writes it

RFC 8785: no whitespace, object keys sorted by UTF-16 code unit, and strings
escaped as ECMAScript `JSON.stringify` escapes them. `Json.compress` differs from it
twice: it writes a tab as `\u0009`, and it sorts keys by code point, which puts
`～` (U+FF5E) before `😀` (U+1F600) where UTF-16 puts it after.

Only integers are supported. No trace holds any other number.
-/

open Lean (Json)

namespace Oracle

/-- A number that orders characters as their UTF-16 code units do. -/
def unitOrder (c : Char) : Nat :=
  let n := c.toNat
  if n < 0x10000 then n * 0x10000
  else (0xD800 + (n - 0x10000) / 0x400) * 0x10000 + (0xDC00 + (n - 0x10000) % 0x400)

def keyLt (a b : String) : Bool :=
  decide (a.toList.map unitOrder < b.toList.map unitOrder)

def hexDigit (n : Nat) : Char := "0123456789abcdef".toList.getD n '0'

def writeString (out s : String) : String :=
  (s.foldl (init := out.push '"') fun out c =>
    if c == '"' then out ++ "\\\""
    else if c == '\\' then out ++ "\\\\"
    else if c.toNat ≥ 0x20 then out.push c
    else match c.toNat with
      | 0x08 => out ++ "\\b"
      | 0x09 => out ++ "\\t"
      | 0x0A => out ++ "\\n"
      | 0x0C => out ++ "\\f"
      | 0x0D => out ++ "\\r"
      | n => ((out ++ "\\u00").push (hexDigit (n / 16))).push (hexDigit (n % 16))).push '"'

partial def writeJson (out : String) : Json → String
  | .null => out ++ "null"
  | .bool b => out ++ (if b then "true" else "false")
  | .num n => out ++ toString n
  | .str s => writeString out s
  | .arr xs => Id.run do
    let mut out := out.push '['
    let mut first := true
    for x in xs do
      if !first then out := out.push ','
      out := writeJson out x
      first := false
    return out.push ']'
  | .obj kvs => Id.run do
    let mut out := out.push '{'
    let mut first := true
    for (k, v) in kvs.toList.mergeSort (fun a b => !keyLt b.1 a.1) do
      if !first then out := out.push ','
      out := writeJson ((writeString out k).push ':') v
      first := false
    return out.push '}'

def canonical (j : Json) : String := writeJson "" j

example : keyLt "😀" "～" = true := by decide

def fnv (h : UInt32) (s : String) : UInt32 :=
  s.toUTF8.foldl (fun h b => (h ^^^ b.toUInt32) * 16777619) h

def fnvInit : UInt32 := 2166136261

/-! ## Reading a trace -/

def str (j : Json) (k : String) : Except String String := do
  (← j.getObjVal? k).getStr?

def nat (j : Json) (k : String) : Except String Nat := do
  (← j.getObjVal? k).getNat?

def int (j : Json) (k : String) : Except String Int := do
  (← j.getObjVal? k).getInt?

def bool (j : Json) (k : String) : Except String Bool := do
  (← j.getObjVal? k).getBool?

def arr (j : Json) (k : String) : Except String (List Json) := do
  return (← (← j.getObjVal? k).getArr?).toList

def strs (j : Json) (k : String) : Except String (List String) := do
  (← arr j k).mapM (fun x => x.getStr?)

/-- Runs `runTrace` on each line of stdin, prints one receipt line each, then a trailer. -/
partial def main (name : String) (runTrace : String → Except String Json) : IO UInt32 := do
  let stdin ← IO.getStdin
  let rec loop (n : Nat) : IO Nat := do
    let line ← stdin.getLine
    if line.isEmpty then return n
    if line == "\n" then return ← loop n
    match runTrace line with
    | .ok out =>
      IO.println (canonical out)
      loop (n + 1)
    | .error e => throw (IO.userError s!"trace {n}: {e}")
  let n ← loop 0
  IO.println (canonical (Json.mkObj [("trailer", .bool true), ("traces", .num n),
    ("oracle", .str s!"lean/smithers-state {name}"), ("lean", .str Lean.versionString)]))
  return 0

end Oracle
