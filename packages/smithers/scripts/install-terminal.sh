#!/bin/sh
# Installs the Smithers terminal for one person. Needs curl, tar and a shell; no sudo, Node or checkout.
#
#   curl -fsSL https://raw.githubusercontent.com/smithersai/smithers/main/packages/smithers/scripts/install-terminal.sh | sh
#
# Run it again to upgrade. End the command with `sh -s -- repair` or `sh -s -- uninstall` for those.
# `sh -s -- setup` installs, then asks about your PATH and what to open. `sh -s -- start` installs and opens a session.
# It writes only to ~/.smthrs, or to SMTHRS_INSTALL_DIR. Setup also adds a line to your shell profile if you answer y.
#
# Each Node and each release goes into a new directory, cli/<version>.<id> or node/<version>.<id>, that is never
# changed once it works. Renaming one file, bin/smthrs, switches to it. Only then are older directories deleted, and
# only those that hold this installer's mark.

# The public pin names a release npm already serves, not the version in package.json.
package=@smthrs/cli@1.0.0-rc.30
version=${package##*@}
node_version=26.15.1
entry=node_modules/@smthrs/cli/bin/smithers.mjs
# What npm installs. The Claude Agent SDK brings its own copy of Claude Code, about 300 MB. Smithers only runs the one on
# PATH, so an empty package takes its place on every platform. After an edit here, run lock-terminal.mjs beside this file.
# Pin the tested Effect version even when npm offers a newer compatible peer.
manifest='{"private":true,"dependencies":{"@smthrs/cli":"'$version'","effect":"4.1.1"},"overrides":{
"@anthropic-ai/claude-agent-sdk-darwin-arm64":"file:./unused","@anthropic-ai/claude-agent-sdk-darwin-x64":"file:./unused",
"@anthropic-ai/claude-agent-sdk-linux-arm64":"file:./unused","@anthropic-ai/claude-agent-sdk-linux-arm64-musl":"file:./unused",
"@anthropic-ai/claude-agent-sdk-linux-x64":"file:./unused","@anthropic-ai/claude-agent-sdk-linux-x64-musl":"file:./unused"}}'
url=https://raw.githubusercontent.com/smithersai/smithers/main/packages/smithers/scripts/install-terminal.sh
# In the install directory this file means the installer owns it. In a tree it is empty until the tree is ready to use.
mark=.smthrs-terminal
building=
signature='# Written by install-terminal.sh, which replaces it on every run.'

say() { printf '%s\n' "$*"; }
die() { printf 'smthrs installer: %s\n' "$*" >&2; exit 1; }
quote() { printf '%s' "$1" | sed "s/'/'\\\\''/g; 1s/^/'/; \$s/\$/'/"; }
sha256() { if command -v sha256sum >/dev/null 2>&1; then sha256sum; else shasum -a 256; fi | cut -d ' ' -f 1; }

# Every exit after claim comes through here. It removes an unfinished tree, then lets the next action in.
finish() {
  # A second Ctrl+C must not stop this half way.
  trap '' HUP INT TERM
  if [ -n "$building" ]; then rm -rf "$building"; fi
  if [ -f "$marker" ]; then rmdir "$root/bin" "$root/cli" "$root/node" 2>/dev/null || :; fi
  rmdir "$lock" "$root" 2>/dev/null || :
}

# Hold the directory: one install, repair or uninstall at a time.
claim() {
  for path in "$root" "$root/bin" "$root/bin/smthrs" "$root/cli" "$root/node"; do
    [ ! -L "$path" ] ||
      die "$path is a symbolic link, so its files may not belong to this install. Remove the link, or set SMTHRS_INSTALL_DIR to another directory."
  done
  mkdir -p "$root" || die "Could not create $root."
  trap '' HUP INT TERM
  if ! mkdir "$lock" 2>/dev/null; then
    [ -d "$lock" ] || die "Could not write to $root."
    die "Another install, repair or uninstall is using $root. If none is running, one was killed. Run this, then try again: rmdir $(quote "$lock")"
  fi
  trap finish EXIT
  trap 'exit 129' HUP
  trap 'exit 130' INT
  trap 'exit 143' TERM
  # Uninstall keeps the root marker if the person keeps other files here.
  # Only replace the command we wrote, even in an already marked root.
  command_path=$root/bin/smthrs
  if [ -e "$command_path" ]; then
    [ -f "$command_path" ] && [ "$(sed -n '2p;2q' "$command_path")" = "$signature" ] ||
      die "$command_path is not the installed command. Move it aside before continuing."
  fi
}

new_tree() {
  mkdir -p "$root/$1"
  building=$(mktemp -d "$root/$1/$2.XXXXXX")
  : >"$building/$mark"
}
ready() { [ ! -L "$1" ] && [ -s "$1/$mark" ]; }

# Delete the trees this installer made, except the two named. The mark goes last, so a stopped delete can be finished.
remove_trees() {
  for tree in "$root"/cli/* "$root"/node/*; do
    if [ "$tree" != "$1" ] && [ "$tree" != "$2" ] && [ ! -L "$tree" ] && [ -f "$tree/$mark" ]; then
      rm -rf "$tree"/* "$tree"
    fi
  done
}

# A Node on PATH serves if it can run the terminal (26.4 or later), fits this machine and has npm beside it.
# Its real path is kept, because a version manager's `node` changes with the directory.
system_node() {
  facts=$(node -p '[process.versions.node, process.platform + "-" + process.arch, process.execPath].join(" ")' 2>/dev/null) || return 1
  found=${facts%% *}
  facts=${facts#* }
  minor=${found#26.}
  candidate=${facts#* }
  [ "$minor" != "$found" ] && [ "${minor%%.*}" -ge 4 ] && [ "${facts%% *}" = "$target" ] &&
    [ -x "${candidate%/*}/npm" ] || return 1
  node=$candidate
}

find_node() {
  # Repair trusts no tree that is already here.
  if [ "$action" = install ]; then
    for tree in "$root/node/$node_version".*; do
      node=$tree/bin/node
      if ready "$tree" && [ -x "$tree/bin/npm" ] && [ "$("$node" --version)" = "v$node_version" ]; then return; fi
    done
  fi
  if system_node; then return; fi
  command -v sha256sum >/dev/null 2>&1 || command -v shasum >/dev/null 2>&1 ||
    die "Checking the Node download needs sha256sum or shasum. Install one (sha256sum is in coreutils), then run this again."
  say "Downloading Node $node_version from nodejs.org"
  new_tree node "$node_version"
  tree=$building archive=$building/node.tar.gz
  curl --proto '=https' --tlsv1.2 -fsSL --retry 3 -o "$archive" \
    "https://nodejs.org/dist/v$node_version/node-v$node_version-$target.tar.gz" ||
    die "Could not download Node $node_version."
  [ "$(sha256 <"$archive")" = "$sha" ] ||
    die "The Node download does not match its published SHA-256. It was deleted without being unpacked."
  tar -xzof "$archive" -C "$tree" --strip-components=1 || die "Could not unpack Node $node_version."
  rm -f "$archive"
  node=$tree/bin/node
  [ "$("$node" --version)" = "v$node_version" ] ||
    die "Node $node_version does not run here. Install Node 26 (26.4 or later) with npm, then run this again."
  say ready >"$tree/$mark"
  building=
}

works() { [ -f "$1" ] && [ "$("$node" "$1" --version)" = "$version" ] && "$node" "$1" tui --help >/dev/null; }

install_cli() {
  if [ "$action" = install ]; then
    for release in "$root/cli/$version".*; do
      cli=$release/$entry
      # An older installation of the same CLI may have resolved different peers.
      if ready "$release" && [ "$(cat "$release/package.json" 2>/dev/null)" = "$manifest" ] && works "$cli"; then return; fi
    done
  fi
  say "Installing $package from registry.npmjs.org"
  # Ignore the person's npm settings, and keep npm's cache and logs in the new tree until it is done.
  for name in $(env | sed -n 's/^\([Nn][Pp][Mm]_[Cc][Oo][Nn][Ff][Ii][Gg]_[A-Za-z0-9_]*\)=.*/\1/p'); do unset "$name"; done
  new_tree cli "$version"
  release=$building cli=$building/$entry
  mkdir "$release/unused"
  say '{"name":"unused","version":"0.0.0"}' >"$release/unused/package.json"
  say "$manifest" >"$release/package.json"
  # The lockfile names every package by version and hash, and saves npm looking each one up. While the one on main is for
  # another release, or cannot be read, npm resolves the packages itself.
  verb=install
  if curl --proto '=https' --tlsv1.2 -fsSL --max-time 30 -o "$release/package-lock.json" "${url%.sh}.lock.json" \
    2>/dev/null && "$node" -e '
      const { readFileSync } = require("node:fs")
      const [file, manifest] = process.argv.slice(1)
      const { packages } = JSON.parse(readFileSync(file, "utf8"))
      for (const [name, version] of Object.entries(JSON.parse(manifest).dependencies)) {
        if (packages[""].dependencies[name] !== version || packages["node_modules/" + name]?.version !== version) process.exit(1)
      }
    ' "$release/package-lock.json" "$manifest" 2>/dev/null; then
    verb=ci
  else
    rm -f "$release/package-lock.json"
  fi
  # npm starts through `env node`, so the chosen Node goes first on its PATH.
  # npm compares file: overrides against the physical path of the working
  # tree. A linked home must resolve to the same path as the lockfile root.
  physical=$(cd "$release" && pwd -P)
  PATH="${node%/*}:$PATH" "${node%/*}/npm" "$verb" --prefix "$physical" --global=false \
    --ignore-scripts --omit=dev --no-audit --no-fund --no-update-notifier --loglevel=error \
    --registry=https://registry.npmjs.org/ --cache "$release/.npm" \
    --userconfig "$release/.npm/user.npmrc" --globalconfig "$release/.npm/global.npmrc" ||
    die "npm could not install $package."
  works "$cli" || die "$package was downloaded but does not start here."
  rm -rf "$release/.npm"
  say ready >"$release/$mark"
}

write_command() {
  repair="curl -fsSL $url | SMTHRS_INSTALL_DIR=$(quote "$root") sh -s -- repair"
  {
    printf '#!/bin/sh\n%s\n' "$signature"
    printf 'node=%s\ncli=%s\nrepair=%s\n' "$(quote "$node")" "$(quote "$cli")" "$(quote "$repair")"
    cat <<'EOF'
if [ ! -x "$node" ] || [ ! -f "$cli" ]; then
  printf '%s\n' "smthrs: this install is missing files. Repair it with:" "  $repair" >&2
  exit 1
fi
EOF
    # Later releases open a session and connect a model themselves, so they get the command as typed.
    if [ "$version" = 1.0.0-rc.29 ]; then
      cat <<'EOF'

# 1.0.0-rc.29 prints help for a bare command, has no `smthrs -c` or `smthrs -r`, and exits when no model is connected.
# For a person at a terminal, open the TUI, ask before actions, and offer the sign-ins this machine has or a key for one
# session. Nothing here stores a key.
has() { command -v "$1" >/dev/null 2>&1; }
is_set() { env | grep -Eq "^($1)=."; }
start() { exec "$node" "$cli" tui --approve "$approve" ${session:+"$session"}; }

# No arguments, or one lone session flag, as in later releases. Anything else runs as typed.
opens_session() {
  case "$# ${1-}" in
    "0 " | "1 -c" | "1 --continue" | "1 -r" | "1 --resume") ;;
    *) return 1 ;;
  esac
}

person() {
  [ -t 0 ] && [ -t 1 ] && [ "${TERM-}" != dumb ] && [ "${SMITHERS_AUDIENCE-}" != agent ] &&
    ! is_set 'CI|CONTINUOUS_INTEGRATION|BUILD_NUMBER|GITHUB_ACTIONS|TF_BUILD|SMITHERS_DELEGATE_ACT|SMITHERS_INSIDE_RUN' &&
    ! is_set 'AGENT|CLAUDECODE|OPENCODE|CODEX_(CI|THREAD_ID|SESSION_ID)|GEMINI_CLI|CURSOR_AGENT|COPILOT_CLI' &&
    ! is_set 'CLINE_ACTIVE|ROO_ACTIVE|QWEN_CODE|PI_SESSION_ID|OPENCLAW_SHELL|GOOSE_TERMINAL|AMP_CURRENT_THREAD_ID'
}

# Whether this release has something to start on. It looks at names and sign-in state, and calls no model.
connected() {
  [ "${SMITHERS_OPENAI_AUTH-}" = chatgpt ] || is_set 'SMITHERS_(TUI_SEAT|ACCOUNT_POOL_URL)' ||
    is_set '(OPENAI|ANTHROPIC|OPENROUTER|MOONSHOT|GEMINI|GOOGLE|CEREBRAS)_API_KEY(_FILE)?' ||
    { has claude &&
      claude auth status 2>/dev/null </dev/null | grep -Eq '"authMethod": *"(claude\.ai|oauth_token)"'; }
}

# The file Smithers reads. An API key login has no token in it and cannot serve.
codex_saved() { grep -Eq '"access_token": *"[^"]' "${CODEX_HOME:-${HOME-}/.codex}/auth.json" 2>/dev/null; }

sign_in() {
  printf '\nRunning %s. Ctrl+C returns here.\n\n' "$*"
  trap : INT
  if "$@"; then note="$* finished, but smthrs found no subscription login."; else note="$* did not finish."; fi
  trap - INT
}

# Reads a key for one session with the echo off, and exports it as $1. $3 is how that provider's own keys start, so
# another provider's key is not sent to it. Only a model call shows whether the provider accepts the key.
take_key() {
  modes=$(stty -g 2>/dev/null) && stty -echo 2>/dev/null ||
    { note="This terminal cannot hide what you type. Set $1 in your shell, then start smthrs again."; return 1; }
  trap 'stty "$modes"; printf "\n"; exit 130' INT
  trap 'stty "$modes"; exit 143' HUP TERM
  printf '\nThe key stays in memory for this session and is not saved. Each model call is billed to it.\n'
  printf 'Commands the agent runs can read it. What you type stays hidden. Enter alone goes back.\n\n%s API key: ' "$2"
  IFS= read -r key || key=
  stty "$modes"
  trap - INT HUP TERM
  printf '\n'
  case "$key" in
    "") note="No key was used."; return 1 ;;
    *[!A-Za-z0-9._-]*) ;;
    sk-ant-*) if [ "$3" = sk-ant- ]; then export "$1=$key"; return; fi ;;
    sk-or-*) ;;
    "$3"*) export "$1=$key"; return ;;
  esac
  note="That is not an $2 API key, so it was not used."
  return 1
}

offer() { n=$((n + 1)); printf '  %s  %s\n' "$n" "$1"; }

connect() {
  note="No model is connected yet." device=
  # Over SSH the browser's reply to `codex login` cannot reach this machine.
  if [ -n "${SSH_CONNECTION-}" ]; then device=" --device-auth"; fi
  while :; do
    n=0 chatgpt= claude= install=
    printf '\n%s\n\n' "$note"
    if codex_saved; then offer "Use the ChatGPT login saved in Codex for this session"; chatgpt=$n
    elif has codex; then offer "Sign in to ChatGPT and use it for this session (codex login$device)"; chatgpt=$n
    else install="  ChatGPT  install Codex: https://developers.openai.com/codex/cli
"; fi
    if has claude; then offer "Sign in to Claude (claude auth login)"; claude=$n
    else install="$install  Claude   install Claude Code: https://code.claude.com
"; fi
    offer "Use an OpenAI API key for this session; billed as API usage"; openai=$n
    offer "Use an Anthropic API key for this session; billed as API usage"; anthropic=$n
    printf '  q  Quit\n'
    if [ -n "$install" ]; then printf '\nTo use a subscription, do this, then start smthrs again:\n%s' "$install"; fi
    printf '\n> '
    IFS= read -r answer || { printf '\n'; exit 0; }
    case "$answer" in
      "") note="Type a number from the list, or q." ;;
      q) exit 0 ;;
      "$chatgpt")
        codex_saved || sign_in codex login $device
        if codex_saved; then
          export SMITHERS_OPENAI_AUTH=chatgpt
          printf '\nUsing ChatGPT for this session. To keep it, add this to your shell profile:\n'
          printf '  export SMITHERS_OPENAI_AUTH=chatgpt\n'
          start
        fi ;;
      "$claude")
        sign_in claude auth login
        if connected; then start; fi ;;
      "$openai") if take_key OPENAI_API_KEY OpenAI sk-; then start; fi ;;
      "$anthropic") if take_key ANTHROPIC_API_KEY Anthropic sk-ant-; then start; fi ;;
      *) note="Type a number from the list, or q." ;;
    esac
  done
}

# This release prints one answer only from `smthrs tui`. Nobody can approve an action there, so deny them all, whatever
# the environment says. The prompt stays in one argument, so one that starts with a dash is not read as a flag.
case "$# ${1-}" in
  "2 -p" | "2 --print") exec "$node" "$cli" tui --approve deny "--print=$2" ;;
  "1 --print="*) exec "$node" "$cli" tui --approve deny "$1" ;;
esac

if opens_session "$@" && person; then
  approve=ask session=${1-}
  # The flag would override a stricter setting, so carry it over.
  if [ "${SMITHERS_TUI_APPROVE-}" = deny ]; then approve=deny; fi
  # A session needs stderr on the terminal, so read it only when this release is about to refuse.
  if connected || [ ! -t 2 ]; then start; fi
  { said=$("$node" "$cli" tui --approve "$approve" ${session:+"$session"} 2>&1 >&3 3>&-); status=$?; } 3>&1
  case "$status $said" in
    "1 "*"No model is available."*) connect ;;
  esac
  # Any other ending is the release's own.
  if [ -n "$said" ]; then printf '%s\n' "$said" >&2; fi
  exit "$status"
fi
EOF
    fi
    say 'exec "$node" "$cli" "$@"'
  } >"$release/smthrs"
  chmod 755 "$release/smthrs"
  mkdir -p "$root/bin"
  # From here the new tree is kept: the next line makes it the live one.
  building=
  mv -f "$release/smthrs" "$root/bin/smthrs"
}

set_up() {
  # Digests from https://nodejs.org/dist/v26.15.1/SHASUMS256.txt. Change them with node_version.
  case "$(uname -s) $(uname -m)" in
    "Darwin arm64") target=darwin-arm64 sha=61736b6519adcc3142aba5a7cffe0763cd750f96b58a27ea4c95f109d9fe6515 ;;
    "Darwin x86_64") target=darwin-x64 sha=e03baed9ebdf74d98987bff133984d3546458ace517fe6669c6e995ff0c61a32 ;;
    "Linux aarch64" | "Linux arm64") target=linux-arm64 sha=445cbe20f8dd106dabd470c81bcb0f7758684dac81dc2b68dffcb8af6de927b5 ;;
    "Linux x86_64") target=linux-x64 sha=1866b4e5a0116e006cdffd40c32980429760613406df18fa5e8900efd0a662cd ;;
    *) die "$(uname -s) $(uname -m) is not supported. Use macOS or Linux on arm64 or x64." ;;
  esac
  claim
  if [ ! -f "$marker" ]; then
    [ "$(ls -A "$root")" = "${lock##*/}" ] ||
      die "$root holds files this installer did not create. Set SMTHRS_INSTALL_DIR to another directory."
    : >"$marker"
  fi
  cd "$root"

  find_node
  install_cli
  write_command
  remove_trees "$release" "${node%/bin/node}"

  say ""
  say "Installed smthrs $version"
  say "  Command  $root/bin/smthrs"
  say "  Node     $node"
}

on_path() { [ "$(command -v smthrs)" = "$root/bin/smthrs" ]; }

say_command() {
  typed=smthrs
  if ! on_path; then typed=$(quote "$root/bin/smthrs"); fi
  say ""
  say "From a project directory, run:"
  say "  $typed"
  say "Add -c to continue the latest session there, or -r to pick one."
}

say_jj() {
  if [ -z "${SMITHERS_JJ_PATH-}" ] && ! command -v jj >/dev/null 2>&1; then
    say ""
    say "Flows that edit files need jj, which is not on your PATH. Chat does not. To install it:"
    say "  https://jj-vcs.github.io/jj/latest/install-and-setup/"
  fi
}

# What install and start print. Nothing here asks a question.
say_steps() {
  say_command
  if ! on_path; then
    say ""
    say "To type smthrs instead, run this or add it to your shell profile:"
    say "  $path_line"
  fi
  say_jj
}

# Setup asks questions, so it needs a person: a real terminal, and no CI or coding agent.
person() {
  [ -t 1 ] && [ -t 2 ] && ( : </dev/tty ) 2>/dev/null &&
    [ "${TERM-}" != dumb ] && [ "${SMITHERS_AUDIENCE-}" != agent ] || return 1
  for names in 'CI|CONTINUOUS_INTEGRATION|BUILD_NUMBER|GITHUB_ACTIONS|TF_BUILD|SMITHERS_DELEGATE_ACT|SMITHERS_INSIDE_RUN' \
    'AGENT|CLAUDECODE|OPENCODE|CODEX_(CI|THREAD_ID|SESSION_ID)|GEMINI_CLI|CURSOR_AGENT|COPILOT_CLI' \
    'CLINE_ACTIVE|ROO_ACTIVE|QWEN_CODE|PI_SESSION_ID|OPENCLAW_SHELL|GOOSE_TERMINAL|AMP_CURRENT_THREAD_ID'; do
    if env | grep -Eq "^($names)=."; then return 1; fi
  done
}

# Reads one line into $answer. The script itself may be on stdin. At the end of input there is nobody left to ask.
ask() { IFS= read -r answer </dev/tty || { say ""; exit 0; }; }

# Sets $profile to the file a new terminal reads. Fails when that is not known, or a line cannot be added to it safely.
find_profile() {
  shell=${SHELL-}
  case "${shell##*/} $(uname -s)" in
    "zsh "*) profile=${ZDOTDIR:-${HOME-}}/.zshrc ;;
    # A macOS terminal starts a login shell, and bash then reads only the first of these.
    "bash Darwin")
      for name in .bash_profile .bash_login .profile; do
        profile=${HOME-}/$name
        if [ -e "$profile" ] || [ -L "$profile" ]; then break; fi
        profile=${HOME-}/.bash_profile
      done ;;
    "bash "*) profile=${HOME-}/.bashrc ;;
    *) return 1 ;;
  esac
  # PATH cannot hold a directory with a colon, and the line must stay one line.
  case "$root" in *:* | *'
'*) return 1 ;; esac
  case "$profile" in /*) ;; *) return 1 ;; esac
  # A linked profile usually belongs to a dotfiles repository, which is the person's to edit.
  if [ -L "$profile" ]; then return 1; fi
  if [ -e "$profile" ]; then
    [ -f "$profile" ] && [ -r "$profile" ] && [ -w "$profile" ]
  else
    [ -d "${profile%/*}" ] && [ -w "${profile%/*}" ]
  fi
}

offer_path() {
  say ""
  if ! find_profile; then
    case "${SHELL-}" in
      */fish)
        say "To type smthrs in any directory, run this once in fish:"
        say "  fish_add_path $(quote "$root/bin")" ;;
      *)
        say "Setup cannot safely edit your shell profile. To type smthrs in any directory, add this line to it:"
        say "  $path_line" ;;
    esac
    return
  fi
  if grep -Fxq -e "$path_line" "$profile" 2>/dev/null; then
    say "$profile already puts smthrs on your PATH. Open a new terminal to use it."
    return
  fi
  say "To type smthrs in any directory, add this line to $profile:"
  say "  $path_line"
  other=$(command -v smthrs) || other=
  if [ -n "$other" ]; then say "New terminals will then run it instead of $other."; fi
  printf 'Add it now? [y/N] '
  ask
  case "$answer" in
    y | Y | yes) ;;
    *) say "Your profile is unchanged."; return ;;
  esac
  # The profile or login shell's choice of startup file may have changed while we waited.
  chosen=$profile
  if ! find_profile || [ "$chosen" != "$profile" ]; then
    say "Your profile changed. No line added."
    return
  fi
  # The first newline ends a last line that has none.
  if printf '\n# Added by the smthrs installer\n%s\n' "$path_line" >>"$profile"; then
    say "Added. Open a new terminal to type smthrs."
  else
    say "Could not write to $profile. Add the line yourself."
  fi
}

# Asks what to open in the directory setup was run from. Smithers decides approvals, and keeps a stricter setting.
offer_session() {
  rule="asks before edits and commands"
  if [ "${SMITHERS_TUI_APPROVE-}" = deny ]; then rule="edits and commands stay denied"; fi
  say ""
  say "Open Smithers in $(pwd)?"
  say ""
  say "  1  Work on this project: reads files, $rule"
  # The public pin advances only after publication. Earlier commands have no chat-only plugin.
  chat=yes
  case "$version" in 1.0.0-rc.29 | 1.0.0-rc.30) chat=no ;; esac
  if [ -n "${SMITHERS_BOX-}" ]; then chat=no; fi
  if [ "$chat" = yes ]; then say "  2  Chat only: the model can't read files or run commands"; fi
  say "  q  Finish"
  while :; do
    printf '\n> '
    ask
    case "$answer" in
      1)
        case "$version" in
          1.0.0-rc.29) exec "$root/bin/smthrs" </dev/tty ;;
          1.0.0-rc.30) exec "$root/bin/smthrs" code </dev/tty ;;
          *) exec "$root/bin/smthrs" code --plugin workspace </dev/tty ;;
        esac ;;
      2) if [ "$chat" = yes ]; then exec "$root/bin/smthrs" </dev/tty; fi ;;
      q) say_command; return ;;
    esac
    if [ "$chat" = yes ]; then say "Type 1, 2 or q."; else say "Type 1 or q."; fi
  done
}

uninstall() {
  [ -f "$marker" ] || die "There is no install in $root."
  claim
  rm -f "$root/bin/smthrs"
  remove_trees "" ""
  rmdir "$root/bin" "$root/cli" "$root/node" 2>/dev/null || :
  if [ "$(ls -A "$root")" = "$(printf '%s\n' "${lock##*/}" "$mark")" ]; then
    # finish removes the lock and then the empty directory.
    rm -f "$marker"
    say "Removed $root. Projects, sessions and sign-ins are unchanged."
  else
    say "Removed smthrs. Kept the other files in $root."
  fi
}

main() {
  set -eu
  action=${1-install}
  root=${SMTHRS_INSTALL_DIR:-${HOME:?is not set}/.smthrs}
  root=${root%/}
  case "$root" in /*) ;; *) die "SMTHRS_INSTALL_DIR must be an absolute path to a directory for this install." ;; esac
  marker=$root/$mark
  lock=$root/.smthrs-lock
  path_line="export PATH=$(quote "$root/bin"):\"\$PATH\""
  case "$action" in
    setup)
      [ "$#" = 1 ] && person ||
        die "Use setup from an interactive terminal in your project, or omit setup to install only."
      # As for start: the subshell keeps this directory and releases the lock before any question.
      ( action=install; set_up )
      say_jj
      if ! on_path; then offer_path; fi
      offer_session
      ;;
    start)
      # Keep the installer in its own directory and release its lock before
      # opening the user's project. Never hand the download pipe to the TUI.
      [ "$#" = 1 ] && [ -t 1 ] && [ -t 2 ] && [ -z "${CI-}" ] && ( : </dev/tty ) 2>/dev/null ||
        die "Use start from an interactive terminal in your project, or omit start to install only."
      ( action=install; set_up; say_steps )
      exec "$root/bin/smthrs" </dev/tty
      ;;
    install | repair) set_up; say_steps ;;
    uninstall) uninstall ;;
    *) die "Unknown action: $action. Use install, setup, start, repair or uninstall." ;;
  esac
}

# The last line, so a download that is cut short runs nothing.
main "$@" </dev/null
