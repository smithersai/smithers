# Commands

Most work needs no command: `mkdir` makes a branch, `cd` opens one, `git commit` saves, and `rm -rf` puts the folder away.

## Commands

### `sfs`

Starts Smithers Trees (`sfs`) if it is stopped. Shows the disk used, what is not committed, and any problem with the command that fixes it.

### `sfs add <path or URL>`

Adds a repository and prints its folder. `--name` picks another folder name.

```sh
sfs add .
sfs add https://github.com/acme/app --name acme-app
```

### `sfs restore <project>/<branch>`

Brings back uncommitted edits of a folder you removed in the last 7 days.

### `sfs stop`

Unmounts `~/s`. Everything stays on disk, and `sfs` starts it again.

### `sfs login --hub <address>`

Saves commits to a [Smithers Hub](https://github.com/smithersai/hub) that you run, so another Mac can open the same branches. There is no hosted Hub for this yet. It reads the token from `SFS_TOKEN` or asks for it.

### `sfs logout`

Forgets the sign-in. Local work stays.

## Scripts

- `--json` prints `{"ok": true, "data": ...}` or `{"ok": false, "error": {"code", "message", "fix"}}`.
- `sfs --json` lists problems in `data.issues`, each with `branch`, `code`, `message`, `fix` and `needsPerson`. Run `fix` only when `needsPerson` is `false`.
- Exit codes: `0` done, `1` failed, `2` wrong usage, `3` offline, `4` needs a person.

## Variables

| Variable | Meaning | Default |
| --- | --- | --- |
| `SFS_HOME` | Where contents are kept | `~/.sfs` |
| `SFS_MOUNT` | The folder with your branches | `~/s` |
| `SFS_BUDGET` | Disk for contents that can be rebuilt, such as `20G` | 1/20 of the disk, from 5 to 50 GiB |
