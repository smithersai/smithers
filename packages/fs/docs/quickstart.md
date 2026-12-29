# Quickstart

You need a Mac, Git, the Xcode command line tools and Zig 0.17.1 (`brew install zig`). There is no packaged download yet, so you build `sfs` from source.

## 1. Install

```sh
git clone https://github.com/smithersai/sfs ~/.sfs-src
cd ~/.sfs-src
git checkout 163ec0ac143a5d42fafadbe1744bb5b99c493934
zig build -Doptimize=ReleaseFast -p ~/.local
```

The first build takes about three minutes. It puts `sfs` and `sfsd` in `~/.local/bin`. Make sure that folder is on your `PATH`.

## 2. Add a repository

Run this inside your checkout. `sfs` reads the checkout and does not change it.

```sh
sfs add .
```

It prints the project's folder, such as `/Users/you/s/app`. The name comes from the remote. In a terminal it then offers to add a [short section](https://github.com/smithersai/sfs/blob/main/src/ws/agents.md) to your `AGENTS.md`. Say yes, so that your agents start in `~/s` from now on.

## 3. Make a branch for each agent

```sh
mkdir ~/s/app/fix-login ~/s/app/agent-review
```

Each new branch starts from the newest `main` of `origin`. Install dependencies in it as you would in a new checkout, then start your agent there.

## 4. Commit and open a pull request

Git works as it does in any checkout.

```sh
cd ~/s/app/fix-login
git add src/login.ts
git commit -m "Fix login"
git push -u origin HEAD
gh pr create
```

## 5. See what is not committed

```sh
sfs
```

```text
/Users/you/s  not signed in  412 MB used  no issues
app
  main          committed on this machine
  agent-review  2 unsaved edits (src/auth.ts, src/session.ts)
  fix-login     committed on this machine
```

## 6. Remove a branch folder

```sh
rm -rf ~/s/app/fix-login
```

The space comes back. Commits stay in Git, and edits you had not committed wait in a trash for 7 days ([Removing a folder](how-it-works.md#removing-a-folder)).

## Uninstall

`sfs stop` unmounts `~/s`. Commits that you have not pushed live in `~/.sfs`, so push them before you delete it.

```sh
sfs stop
rm -rf ~/.sfs ~/.sfs-src ~/.local/bin/sfs ~/.local/bin/sfsd
rmdir ~/s
```
