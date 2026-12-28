---
"@smthrs/platform-node": patch
---

The native helper no longer runs a program that a workspace's own `jj` configuration names for signing. A person's own signing settings still apply, and no signing program receives the repository credential.

A recursive `readDirectory` and a `glob` survive another process deleting a directory during the walk. A directory that can't be read fails the call instead of shortening the listing.

`chown` refuses an owner above `4294967294`; `4294967296` used to set the owner to root. `writeFile` and `makeDirectory` refuse a mode that does not fit.

A new file's directory entry is flushed with its content. A full quota and an exhausted file table report `EDQUOT`, `EMFILE` and `ENFILE` on the error's `cause` instead of `EIO`.
