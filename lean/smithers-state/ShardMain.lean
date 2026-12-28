import Oracle.Canonical
import SmithersState.ShardServer

/-!
# JSON trace oracle for the shard sequencer

Reads one trace per line, `{"seed": n, "detail": bool, "clients": n, "ops": [...]}`,
and writes one receipt line per trace, then a trailer. Each op runs the proven
functions of `SmithersState.ShardServer`. After every op the oracle folds the reply's
code and the canonical JSON of what the op touched into an FNV-1a 32-bit digest.
`packages/smithers/flows/sync/test/ShardServer.lean-diff.test.ts` runs the same ops
through `ShardServer.ts` and `ShardClient.ts` and compares.

The reducer keeps every event with the sequence number it was applied at. A command
is refused while the shard holds fewer than `needs` events, which makes a refusal
depend on when it was decided.

Ops:
* `{"op":"submit","epoch":e,"key":[n,c],"stream":s,"payload":{"needs":n,"events":[…],"throws":b}}`
* `{"op":"pull","epoch":e,"after":k,"limit":n}`
* `{"op":"compact","seq":k}`: folds the state through `k` first
* `{"op":"advanceEpoch"}`
* `{"op":"sync","client":i,"limit":n}`: client `i` pulls until it is caught up
-/

open Lean (Json toJson)
open SmithersState.ShardServer

namespace Oracle.Shard

abbrev Key := String × String

structure Content where
  stream : String
  needs : Nat
  events : List String
  throws : Bool
  deriving DecidableEq

abbrev State := List String

def reducer : Reducer State Content String where
  init := []
  decide s c :=
    if c.throws then .aborted
    else if s.length < c.needs then .refused s!"needs {c.needs}"
    else .accepted c.events
  apply s seq event := s ++ [s!"{seq}:{event}"]

abbrev Hub := Shard Key State Content String

structure World where
  hub : Hub
  clients : Array (Client State)

def stateJ (s : State) : Json := .arr (s.map Json.str).toArray

def entryJ (e : Entry Key String) : Json :=
  Json.mkObj [("seq", toJson e.seq), ("epoch", toJson e.epoch),
    ("key", .arr #[.str e.key.1, .str e.key.2]), ("events", stateJ e.events)]

def hubJ (h : Hub) : List (String × Json) :=
  [("epoch", toJson h.epoch), ("head", toJson h.head), ("floor", toJson h.floor),
    ("snapshot", stateJ h.snapshot), ("entries", .arr (h.entries.map entryJ).toArray)]

def receiptJ : Option (Receipt Key Content) → Json
  | none => .null
  | some r => match r.answer with
    | .accepted e s => Json.mkObj [("epoch", toJson e), ("seq", toJson s), ("reason", .null)]
    | .refused reason => Json.mkObj [("epoch", .null), ("seq", .null), ("reason", .str reason)]

def clientJ (c : Client State) : Json :=
  Json.mkObj [("epoch", toJson c.epoch), ("applied", toJson c.applied), ("state", stateJ c.state)]

def replyCode : Reply → String
  | .accepted e s => s!"A:{e}:{s}"
  | .duplicate e s => s!"D:{e}:{s}"
  | .refused reason => s!"R:{reason}"
  | .conflict (some (e, s)) => s!"C:{e}:{s}"
  | .conflict none => "C"
  | .staleEpoch e => s!"E:{e}"
  | .aborted => "X"

/-- Pulls until a page says it is the last. A resync and `head` pages of one entry are
the longest run there is. -/
def pullAll (hub : Hub) (limit : Nat) : Nat → Client State → Except String (Client State)
  | 0, _ => throw "a client never caught up"
  | fuel + 1, c =>
    let (c', done) := c.pull reducer hub limit
    if done then pure c' else pullAll hub limit fuel c'

def runOp (w : World) (op : Json) : Except String (World × String × Json) := do
  match ← str op "op" with
  | "submit" =>
    let [node, command] ← strs op "key" | throw "a key is a node and a command id"
    let payload ← op.getObjVal? "payload"
    let content : Content := {
      stream := ← str op "stream", needs := ← nat payload "needs",
      events := ← strs payload "events", throws := ← bool payload "throws" }
    let (hub, reply) := submit reducer w.hub (← nat op "epoch") (node, command) content
    pure ({ w with hub }, replyCode reply,
      Json.mkObj (("receipt", receiptJ (findReceipt hub.receipts (node, command))) :: hubJ hub))
  | "pull" =>
    match pull w.hub (← nat op "epoch") (← nat op "after") (← nat op "limit") with
    | .resync => pure (w, s!"Y:{w.hub.epoch}:{w.hub.floor}", .null)
    | .page entries through done =>
      pure (w, s!"P:{through}:{done}", .arr (entries.map entryJ).toArray)
  | "compact" =>
    let seq ← nat op "seq"
    let (hub, done) := compact w.hub seq (w.hub.stateThrough reducer seq)
    pure ({ w with hub }, if done then s!"K:{seq}" else "O", Json.mkObj (hubJ hub))
  | "advanceEpoch" =>
    let hub := advanceEpoch w.hub
    pure ({ w with hub }, s!"B:{hub.epoch}", Json.mkObj (hubJ hub))
  | "sync" =>
    let i ← nat op "client"
    let some c := w.clients[i]? | throw s!"no client {i}"
    let c ← pullAll w.hub (← nat op "limit") (w.hub.head + 2) c
    pure ({ w with clients := w.clients.set! i c }, s!"S:{c.epoch}:{c.applied}", clientJ c)
  | other => throw s!"unknown op {other}"

def runTrace (line : String) : Except String Json := do
  let j ← Json.parse line
  let ops ← arr j "ops"
  let mut w : World := {
    hub := Shard.empty reducer
    clients := Array.replicate (← nat j "clients") (Client.empty reducer) }
  let mut digest := fnvInit
  let mut results : Array Json := #[]
  for op in ops do
    let (w', code, touched) ← runOp w op
    w := w'
    digest := fnv (fnv digest code) (canonical touched)
    results := results.push (.str code)
  let base := [("seed", toJson (← nat j "seed")), ("inputFnv", toJson (fnv fnvInit line).toNat),
    ("ops", toJson ops.length), ("digest", toJson digest.toNat)]
  pure (Json.mkObj (if ← bool j "detail" then base ++ [("results", .arr results)] else base))

end Oracle.Shard

def main : IO UInt32 := Oracle.main "ShardMain.lean" Oracle.Shard.runTrace
