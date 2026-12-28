---
"@smthrs/build-cli": minor
"@smthrs/build": minor
---

Reuse an install that sets up Git hooks. husky, `simple-git-hooks` and Lefthook run in a package's `prepare` script, so such an install ran again at every commit.

- Git opens `.git/HEAD` to answer `git config`. A record now holds that the checkout was on no branch, whichever commit it was. A checkout on a branch is still compared by the branch.
- On a job's machine, the hooks and the configuration a step leaves in `.git` are kept, and put back before a later step runs. Before, a step that wrote them was never put back. A hook or a configuration that holds a credential, or an absolute path of that machine, is not kept.
- A record is compared with the `.git/config` and the hooks a machine starts with, in place of the checkout's. `actions/checkout` leaves a token in that configuration, another in each run, so a step that read it never matched on a CI runner.
