# Smithers Research

[Smithers Research](../../../research/README.md) is a separate headless product.
A private Cloudflare Worker starts a Smithers flow on a cron tick. Each campaign
has its own Durable Object and SQLite memory.

Astra plans one lead at a time. Between 50 and 100 Luna researchers search the web
per pass. The report ranks evidence as it arrives. Astra can request another pass,
open children, finish or prune the lead. Closing the last child triggers synthesis
up the tree. No schedule is active until the deployment supplies one.

The [operator guide](../../../research/README.md) covers configuration, access,
cost controls, evidence quality and testing.
