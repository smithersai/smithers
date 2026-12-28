# Smithers Research

[Smithers Research](../../../research/README.md) is a separate headless product. It keeps
a question open and names the source that changed the answer.

A pass rereads the pages the current answer cites, investigates one lead, and weighs any
new evidence against the answer. A program looks for every quoted passage on its page. The
answer changes only when a located passage arrived or a cited one disappeared, and every
number in it must appear in a cited passage. A rewrite
that names neither is discarded. Every pass leaves a dated entry, including the passes that
changed nothing.

The same Worker runs in two places. On a laptop, `pnpm research ask` runs it in workerd with
the Claude Code login or an OpenAI key, and writes a page and a Markdown file. On Cloudflare,
a cron tick starts a Smithers flow in the campaign's Durable Object. Astra plans one lead at
a time. Between 5 and 100 Luna researchers search the web per pass. No schedule is active
until the deployment supplies one.

A settled question is searched again when a cited passage disappears, or after the number
of days the deployment sets.

The [operator guide](../../../research/README.md) covers first use, configuration, access,
cost controls, evidence quality and testing.
