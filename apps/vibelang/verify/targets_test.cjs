// A build target's declared files hold every file its command reads (PACKAGE.ts): one it left out can't select or
// invalidate the target, and a confined run doesn't have it.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const app = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(app, file), 'utf8');
const has = file => fs.existsSync(path.join(app, file)) && fs.statSync(path.join(app, file)).isFile();
const { scripts } = JSON.parse(read('package.json'));

/** Configuration a tool finds without being told, by the word that runs it. */
const FOUND = [[/\bvi(?:te|test)\b(?!.*--config)/, 'vite.config.ts'], [/\bplaywright test\b(?!.*--config)/, 'playwright.config.ts'], [/\balchemy (?:deploy|plan|destroy)\b/, 'alchemy.run.ts']];

/** The app files a shell command names, through every package script it runs. */
function named(command, seen = new Set()) {
  const files = (command.match(/[\w@./-]+\.(?:cjs|mjs|ts|vibe|json|sh|py|tsv)\b/g) ?? []).map(file => path.normalize(file));
  for (const [tool, file] of FOUND) if (tool.test(command)) files.push(file);
  for (const [, script] of command.matchAll(/\bpnpm (?:-s )?([\w:-]+)/g)) {
    if (scripts[script] === undefined || seen.has(script)) continue;
    seen.add(script);
    files.push('package.json', ...named(scripts[script], seen));
  }
  return files.filter(file => has(file) && !file.startsWith('dist'));
}

/** `files` and the app files they import by relative path or, in verify/, name as data beside themselves. */
function reached(files) {
  const all = new Set(files);
  for (const file of all) {
    const text = /\.(?:c?js|mjs|ts|vibe|sh|py)$/.test(file) ? read(file) : '';
    const imports = [...text.matchAll(/(?:from|import|require\()\s*\(?["'](\.[^"']+)["']/g)].map(([, to]) => path.join(path.dirname(file), to));
    const data = file.startsWith('verify/') ? [...text.matchAll(/["'](?:verify\/)?([\w.-]+\.(?:tsv|json|py|cjs|sh))["']/g)].map(([, name]) => 'verify/' + name) : [];
    for (const next of [...imports, ...data]) if (has(next) && !next.startsWith('..')) all.add(next);
  }
  return [...all].sort();
}

/** Each target's command and the globs of the list it declares, as PACKAGE.ts writes them. */
function targets() {
  const text = read('PACKAGE.ts');
  const lists = Object.fromEntries([...text.matchAll(/^const (\w+) = \[\n([\s\S]*?)^\]/gm)].map(([, name, body]) =>
    [name, [...body.matchAll(/"\/\/apps\/vibelang\/([^"]+)"/g)].map(([, glob]) => glob)]));
  return [...text.matchAll(/shell: "([^"]+)",\s*data: (\w+)/g)].map(([, command, list]) => ({ command, globs: lists[list] }));
}

const undeclared = ({ command, globs }) => reached(named(command)).filter(file => !globs.some(glob => path.matchesGlob(file, glob)));

test('every target declares the files its command reads', () => {
  const all = targets();
  assert.ok(all.length > 10, `${all.length} targets`);
  for (const target of all) assert.deepEqual(undeclared(target), [], target.command);
});

test('a file a script or a configuration reaches is a file its target must declare', () => {
  const unit = targets().find(({ command }) => command.endsWith('pnpm test:unit'));
  const files = reached(named(unit.command));
  for (const file of ['quickjs.vite.ts', 'verify/inventory_test.cjs', 'verify/inventory.cjs', 'verify/targets_test.cjs']) assert.ok(files.includes(file), file);
  assert.deepEqual(undeclared({ ...unit, globs: unit.globs.filter(glob => !glob.startsWith('quickjs')) }), ['quickjs.vite.ts']);
});
