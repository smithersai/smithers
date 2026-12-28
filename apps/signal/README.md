# Signal

Signal tells you what changed in the tools you depend on, including release notes and pages that were edited or
removed after you read them. It keeps a copy of every source it reads, quotes it word for word, and says which ones
it could not read.

```console
$ node apps/signal/signal.mjs
The Smithers Signal  2026-12-28
Read 14 of 14 sources. 78 recent.

Claude Code
  2026-12-24  v2.1.358
              Windows: Improved auto mode to check an rm in Git Bash whose …
  2026-12-23  v2.1.357
              Bug fixes and reliability improvements
  2026-12-22  v2.1.356
              Bug fixes and reliability improvements
              2 more
OpenAI Codex
              10 test releases, latest 0.181.0-alpha.34
```

It needs Node 24 or later. It has no dependencies, uses no model and needs no key. The first run shows what each
source dated in the last seven days. Every later run reports what changed since the run before. This one
is real. GitHub listed a tag, and its title changed when OpenAI published the release at 17:39:

```console
Edited: OpenAI Codex, 0.181.0-alpha.34
  OpenAI Codex changed this between 2026-12-28 17:33 and 2026-12-28 17:45 UTC.
  [-rust-v0.181.0-alpha.34-]{+0.181.0-alpha.34+}
  Release 0.181.0-alpha.34
```

## Watch your own tools

```sh
alias signal="node $PWD/apps/signal/signal.mjs"
signal add github.com/openai/codex     # a repository's releases
signal add simonwillison.net           # a site; Signal finds its feed
signal add https://claude.com/pricing  # a page; Signal compares its text
signal
```

`signal add` writes `signal.json` in the current directory, and Signal then reads that list. Until you add something it
reads [the built-in one](watch.json). The order of the list is the order of the edition.

The record goes in `.signal`. Keep it out of Git, because it holds copies of other people's pages.

Each source has a role. A `publisher` announces its own changes. A `pointer`, such as Hacker News, shares links to
other people's pages. Signal lists those links under **Shared links, not read** and makes no claim about them.

## What each word means

| Word | What the record shows |
| --- | --- |
| Recent | From the first look at a source only. The publisher dated it within the seven days before. |
| New | Listed now, and in no earlier look. |
| New, listed late | The same, but dated more than a day before the look that did not list it. |
| Edited | Listed in both looks with different text. The change is shown in both versions, up to 900 characters. |
| Removed | Gone, while older items beside it are still listed. An item that ages off the end is not reported, nor is one whose place in the order is unknown. |
| Back | Listed again after Signal reported it removed. |
| List replaced | Nothing listed before is listed now. Signal makes no claim about any item. A feed that only ever lists its latest item is read as usual. |
| Not read | The source failed. Signal shows the reason and the last time it worked. |

Every change carries two times: the last look before it and the first look that shows the item as it is now. The
change happened in between.
Signal does not guess when.

An item with no identifier of its own is recognised by its link, and by its title when several share one link.

Some things it cannot see: an edit made and undone between two looks, a page that needs JavaScript, and an item that
came and went in a feed that turned over completely. It reports the last case as a possible gap.

## Choose what comes first

An edition needs no editor. When you want one, a person or an agent can pick up to five entries to lead with, and a
sentence to show for each. A pick is copied from the source, never written, so an edited edition still says nothing
its sources did not.

```sh
signal look
signal edition --preview --json > next.json   # entry IDs and quotes
echo '{"picks":[{"entry":"7c1e09ab42","quote":"Limit is now 20."}]}' > picks.json
signal edition --picks picks.json
```

Signal refuses a pick that is not in the saved snapshot, or that cuts a sentence short. When it cannot tell where a
sentence ends, as after "e.g.", it refuses and you quote more. In plain text, a new line that starts with a capital
letter counts as a new sentence, because most lists are written that way. It publishes nothing until every pick passes. A true sentence can still mislead on its own, so each pick links to its source.

## Check an edition

```console
$ signal verify
Edition 2026-12-28 matches its record: 78 entries, 12 snapshots, 14 looks.
```

`verify` rebuilds the edition from the saved snapshots and compares every field. It fails if the edition, a snapshot
or the ledger was altered. It proves that the edition follows from this record. It does not prove what a publisher
served, and someone who rewrites the whole record can make a new one that passes.

Editions are not edited after publishing. To fix one, run `signal correct 2026-12-28 "The limit is 20, not 10."` The
correction appears above the edition with its date.

## Publish the website

```sh
signal site out --url https://signal.example.com
python3 -m http.server -d out   # preview it at http://localhost:8000
```

This writes static files with no script: every edition, an archive, `latest.txt` for terminals and agents, and JSON.
With `--url` it also writes an Atom feed. `--legacy <dir>` adds issues in the July 2026 format at their old addresses, each with a
correction that lists its faults. Snapshots are never written to the site.

Run `signal` from any scheduler. Overlapping runs are refused, and a crash loses at most the look in progress. It exits
with 1 when no source could be read. When only some fail it exits with 0 and names them in the edition;
`signal look --json` gives the same facts to a program.

## How it reads

Signal reads each source once per run, over HTTPS, from public addresses only. It sends the server's own `ETag` back,
so an unchanged source usually costs one empty answer. It follows five redirects and says when another site answered. It
stops at 8 MiB as sent, 32 MiB unpacked, or 20 seconds.

Before each reading of a page it asks `robots.txt`; `signal add` opens the address once to learn what it is. Quotes stop
at 420 characters, with a mark when the item goes on. Text a publisher struck through is left out.

A date without a time zone counts as no date. A clock that reads earlier than the last look stops the run.

## Work on it

`node --test apps/signal/test/*.test.mjs` runs everything in a few seconds. `SIGNAL_SEED=7 SIGNAL_RUNS=2000` widens
the random histories in [property.test.mjs](test/property.test.mjs), which compare each edition with what the
simulated publisher really did. The code is in [src](src): [edition.mjs](src/edition.mjs) decides what changed,
[picks.mjs](src/picks.mjs) checks picks, and [net.mjs](src/net.mjs) makes requests.
