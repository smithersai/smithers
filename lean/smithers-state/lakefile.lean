import Lake
open Lake DSL

package «smithers-state» where

@[default_target]
lean_lib SmithersState where

/-- What the two oracles share: JSON read from a trace, and canonical JSON written back. -/
lean_lib Oracle where
  globs := #[.submodules `Oracle]

/-- Runs the traces of `@smthrs/app-state`. -/
@[default_target]
lean_exe oracle where
  root := `Main

/-- Runs the traces of `@smthrs/sync`'s shard sequencer. -/
@[default_target]
lean_exe «shard-oracle» where
  root := `ShardMain
