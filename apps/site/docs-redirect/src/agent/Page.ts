import { mark } from "./Mark"

const docs = "https://github.com/smithersai/smithers/tree/main/packages/smithers/agent/docs"
const repo = "https://github.com/smithersai/smithers"
// The published rc.31 candidate, pinned to the Effect release it was installed and tested with.
const install = "npx -y -p smthrs@1.0.0-rc.31 -p effect@4.1.1 smthrs code --plugin workspace --approve ask"
// Standalone with no execution flags. It reads the latest change record without contacting a model.
const record = "npx -y -p smthrs@1.0.0-rc.31 -p effect@4.1.1 smthrs code --record"
const setup = repo + "/blob/main/packages/smithers/docs/terminal-install.md"
const task = "Run node --test repair.test.mjs. Fix only parse so empty fields and doubled quotes work. Rerun the tests and show the diff."
const library = "npm i @smthrs/agent@1.0.0-rc.31 effect@4.1.1"
// A local check demo, reviewed at one full commit and installed at the exact tested versions.
const pinned = "cd0e0ffe4fa71dac1442037c2e5d7d1c4965e00a"
const demoFile = "packages/smithers/agent/examples/41-check-evidence.ts"
const demoSource = `${repo}/blob/${pinned}/${demoFile}`
const demoRun = [
  'dir="$(mktemp -d)" &&',
  'cd "$dir" &&',
  `curl -fsSL https://raw.githubusercontent.com/smithersai/smithers/${pinned}/${demoFile} -o check.mts &&`,
  "npm install --prefix . --ignore-scripts --no-audit --no-fund --save-exact @smthrs/agent@1.0.0-rc.31 @smthrs/platform-node@1.0.0-rc.31 @smthrs/flow@1.0.0-rc.31 effect@4.1.1 &&",
  "node check.mts --demo"
].join("\n")
// One explanation serves the page and llms.txt. It separates the browser replay from the real run.
const demoLabel = `41-check-evidence.ts at commit ${pinned.slice(0, 7)}`
const demoScope = "The CSV example replays preset edits in the browser. This demo runs real checks with the Smithers engine in Node. After setup it needs no network, model or keys."
const demoSetup = "The commands create a private temporary folder and leave you in it. They download only that file as check.mts, then install four packages at exact versions, with their dependencies and no install scripts. Use a POSIX shell on macOS or Linux. Tested with Node 26.15.1."
const demoResult = "The demo checks two JSON files, restarts and reuses both results, then edits one file and reruns only that check. Finally it writes invalid JSON on purpose, which blocks verification. It prints exact paths and a rerun command that works from the same folder. Generated JSON, SQLite state, check.mts and node_modules stay in the temporary folder. Delete it when you finish."
const markup = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;")

const icon = (paths: string) =>
  `<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">${paths}</svg>`
const arrow = icon('<path d="M5 12h14m-6-6 6 6-6 6"/>')
const out = icon('<path d="M6 18 18 6M7 6h11v11"/>')
const copy = icon('<rect x="9" y="9" width="11" height="12" rx="2"/><path d="M6 15H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v1"/>')
const check = icon('<path d="m4 13 5 5L20 6"/>')
const reset = icon('<path d="M3 5v6h6M4 10a8 8 0 1 1 2 8"/>')
const download = icon('<path d="M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4"/>')
const theme = icon('<circle cx="12" cy="12" r="9"/><path d="M12 3a9 9 0 0 0 0 18Z" fill="currentColor"/>')
const command = (id: string, text: string, label: string, status = "copyStatus") =>
  `<div class="cmd"><code id="${id}">${text}</code><button aria-label="Copy ${label}" aria-describedby="${status}" data-target="${id}">${copy}${check}</button></div>`

const demo = `
<article class="workbench" aria-label="Interactive CSV repair">
  <header><span class="mono"><i></i> import.csv</span>
    <span class="step"><span id="step">01 / 04</span> <button id="back" aria-label="Previous step" disabled>${reset}</button></span>
  </header>
  <div class="inside">
    <h2 id="task">Keep empty fields</h2>
    <div class="row">
      <label for="row">Input</label><input id="row" value='Ada,"",7' maxlength="64" spellcheck="false" autocomplete="off" aria-describedby="previewHint">
      <button id="restore" title="Restore example row" aria-label="Restore example row">${reset}</button>
    </div>
    <p id="previewHint" class="sr">Edit the row to try your own values</p>
    <table aria-label="Parsed values"><thead><tr><th>Name</th><th>Note</th><th>Seats</th></tr></thead>
      <tbody><tr><td id="value0">Ada</td><td id="value1" class="wrong">7</td><td id="value2" class="wrong">Missing</td></tr></tbody>
    </table>
    <div class="file"><span>parse.js <span id="revision">r0</span></span><span id="patch">Proposed</span></div>
    <div class="diff" role="group" aria-label="Patch">
      <div><span aria-hidden="true">−</span><del id="removed">return fields.filter(Boolean)</del></div>
      <div><span aria-hidden="true">+</span><ins id="added">return fields</ins></div>
    </div>
    <div class="checks"><span id="tests">Empty field</span><b id="testState">Pending</b>
      <span>Column order</span><b id="headerState">Pending</b></div>
    <div class="run">
      <p id="detail">Run the sample locally with JavaScript enabled.</p>
      <button class="primary" id="advance"><span id="actionLabel">Apply fix</span>${arrow}</button>
    </div>
    <div class="sr" id="live" role="status" aria-atomic="true"></div>
  </div>
</article>`

export const html = `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Smithers Agent · Review code and its checks</title>
<meta name="description" content="A terminal coding agent and TypeScript SDK. Review edits and commands, revisit the evidence, and continue where you stopped. Try a CSV repair in your browser.">
<link rel="canonical" href="https://agent.smithers.sh/">
<meta property="og:title" content="Smithers Agent">
<meta property="og:description" content="Review edits and commands, revisit the evidence, and continue where you stopped.">
<meta property="og:url" content="https://agent.smithers.sh/">
<meta property="og:image" content="https://smithers.sh/brand-assets/smithers-agent.png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="Smithers Agent">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:image" content="https://smithers.sh/brand-assets/smithers-agent.png">
<meta name="twitter:image:alt" content="Smithers Agent">
<meta name="theme-color" media="(prefers-color-scheme: light)" content="#ffffff">
<meta name="theme-color" media="(prefers-color-scheme: dark)" content="#1b1c2b">
<link rel="icon" type="image/svg+xml" href="/agent.svg">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<link rel="preload" href="/fonts/Geist.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/agent.css">
<script type="module" src="/agent.mjs"></script></head>
<body><a class="skip" href="#main">Skip to the example</a>
<header class="mast"><nav aria-label="Main">
  <a class="brand" href="https://smithers.sh/">${mark}Smithers <span>Agent</span></a>
  <div class="links"><a href="#guide">Get started</a><a href="${docs}">Docs ${out}</a>
    <a href="${repo}">GitHub ${out}</a><button id="theme" aria-label="Switch color scheme">${theme}</button>
  </div>
</nav></header>
<main id="main">
  <section class="hero">
    <div class="lead">
      <h1>Fix the bug.<br>Keep the <em>proof.</em></h1>
      <p class="intro">A coding agent for your terminal and your app. Review each edit, see which checks ran, and pick up where you left off.</p>
      <div class="install">
        <div class="switch" role="group" aria-label="Choose a starting point">
          <button id="terminal" aria-pressed="true" aria-controls="terminalPanel">Terminal</button>
          <button id="sdk" aria-pressed="false" aria-controls="sdkPanel">TypeScript</button>
        </div>
        <div id="terminalPanel">
          ${command("start", install, "terminal command")}
          <p>Requires Node 26.4+ and a model. <a href="${setup}">Install and sign in ${out}</a></p>
        </div>
        <div id="sdkPanel" hidden>
          ${command("add", library, "SDK command")}
          <p>Install the SDK in a Node 22.19+ project. <a href="/quickstart/">Run an offline example ${out}</a></p>
        </div>
        <p role="status" id="copyStatus"></p>
      </div>
    </div>
    <div class="example" id="example">
      ${demo}
      <div class="caption"><span>Preset edits · Browser tests</span><a href="#realChecks">Run without a model ↓</a></div>
    </div>
  </section>
  <details class="walkthrough">
    <summary>How do the checks work?</summary>
    <p>The parser handles a single row without commas inside fields. Try a different name or seat count. Your input stays on this page. The tests always use the same sample rows.</p>
    <p>The first patch keeps an empty field in place. Adding a test for doubled quotes changes the suite, so the old pass becomes stale. The header check depends only on column names and can be reused.</p>
    <p><a href="/import.test.mjs" download="import.test.mjs">Download the tests</a> and run <code>node --test import.test.mjs</code>. Set <code>REVISION=0</code> or <code>REVISION=1</code> to reproduce the earlier failures.</p>
  </details>
  <details class="walkthrough">
    <summary>Run real checks on your machine</summary>
    <p id="realChecks">${demoScope}</p>
    <p>Review <a href="${demoSource}">${demoLabel}</a> first. ${demoSetup}</p>
    ${command("evidence", markup(demoRun), "demo commands", "evidenceStatus")}
    <p id="evidenceStatus" role="status"></p>
    <p>${demoResult}</p>
  </details>
  <section id="guide" class="guide">
    <div class="practice">
      <h2>Try the repair locally.</h2>
      <p>Save the starter in an empty folder. It has the same two bugs as the example. All three tests run locally with Node, even without a model.</p>
      <a class="starter" download="repair.test.mjs" href="/repair.test.mjs">${download} Download repair.test.mjs</a>
    </div>
    <ol>
      <li><h3>Reproduce the failure</h3>
        <p>In that folder, run <code>node --test repair.test.mjs</code>. Column order passes. Empty fields and doubled quotes fail.</p></li>
      <li><h3>Give Smithers the task</h3>
        <p>Start the <a href="#terminal">terminal</a> in the same folder with a <a href="${setup}">connected model</a>. Review each proposed command. It runs with your shell’s permissions.</p>
        ${command("taskPrompt", task, "repair prompt", "promptStatus")}
        <p id="promptStatus" role="status"></p></li>
      <li><h3>Check the result</h3>
        <p>Run the test again. Look for three passes. Use <kbd>Ctrl</kbd> + <kbd>O</kbd> to inspect calls and <kbd>Ctrl</kbd> + <kbd>S</kbd> to review the diff. Add <code>--resume</code> to the same terminal command to reopen the session.</p>
        <p>After the session, run <code>${record}</code> on its own in the same folder to inspect the evidence. It reads the latest change record without contacting a model. It cannot prove that an arbitrary earlier command exit still covers the current files.</p></li>
    </ol>
  </section>
  <section class="guide">
    <div><h2>Build with the agent.</h2><p>Run a durable session or put a typed agent step in a larger workflow.</p>
    <p>See the <a href="/guides/coding-agent/">CodingAgent</a> guide and how to read <a href="/guides/change-record/">check evidence</a>.</p></div>
    <div class="resources">
      <a href="/quickstart/">Run a scripted example offline ${out}</a>
      <a href="/guides/control-plane-runs/">Start and steer a session ${out}</a>
      <a href="/guides/model-backed-steps/">Add a typed step to a flow ${out}</a>
      <a href="/guides/promote-flows/">Save work as a reusable flow ${out}</a>
    </div>
  </section>
</main>
<footer><a class="brand" href="https://smithers.sh/">${mark}Smithers</a>
<a href="${docs}">Agent docs</a><a href="${repo}/tree/main/packages/smithers/agent">Source</a><a href="https://smithers.sh/brand">Brand</a></footer>
</body></html>`

export const text = `# Smithers Agent

Start the terminal coding agent in a repository with Node 26.4+ and a configured model.
${install}

[Install and sign in](${setup})
[Practice file](https://agent.smithers.sh/repair.test.mjs) Save it in an empty folder. Two tests fail before the repair.
${task}

Use /model to choose a model, Ctrl+O to inspect calls and Ctrl+S to review.
Approving a shell command allows it to use your local permissions.
Add --resume to the same terminal command to reopen the session.
After the session, run this on its own in the same folder to inspect the evidence. It reads the latest change record without contacting a model. It cannot prove that an arbitrary earlier command exit still covers the current files.
${record}

Install the TypeScript SDK
${library}

- [Agent documentation](${docs})
- [Terminal reference](${repo}/tree/main/apps/tui)
- [Offline example](https://agent.smithers.sh/quickstart/)
- [CSV tests](https://agent.smithers.sh/import.test.mjs) Run node --test import.test.mjs. Set REVISION=0 or REVISION=1 to see the earlier failures.

Run real checks on your machine
${demoScope}
Review [${demoLabel}](${demoSource}) first. ${demoSetup}
${demoRun}
${demoResult}
`
