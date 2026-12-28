# Troubleshooting

Run `sfs`. It lists each problem with the command that fixes it. A script reads the same list from `sfs --json` and runs `fix` only when `needsPerson` is `false`.

## `mkdir` says `File exists`

The branch exists, here or on `origin`. Open it with `cd`.

## `~/s` is empty or missing

Smithers Trees (`sfs`) is stopped, or it has no projects. Run `sfs`, or `sfs add <path>`.

## `~/s already has a project named app.`

Two repositories have the same name. Add the second under another one:

```sh
sfs add . --name app-2
```

## The folder has another branch checked out

Someone ran `git switch` in the folder. `sfs` prints the command that goes back.

## `sfs stop` says that a program is still using `~/s`

Close editors and terminals that are in `~/s`, then run it again. If it still does not stop, restart the Mac. Your files are in `~/.sfs` and come back with the next `sfs`.

## A `git status` shows a file named `._something`

macOS sometimes leaves one behind. Delete it.
