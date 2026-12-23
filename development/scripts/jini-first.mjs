// Jini-first guard (owner 2026-12-19). Two CI checks, no dependencies so it runs before install:
// 1. Core code (apps, features, packages) must not name a plugin, read a plugin's files by path, or use a
//    library/pattern Jini already wraps (CSV/XLSX parsers, timers/cron, vendor endpoints, speech capture). Plugins arrive through jini.plugin.json
//    manifests and the Jini lifecycle loader; per-plugin ids in core mean someone hand-wired a plugin.
//    Existing hits are listed in development/jini-first-baseline.json and may only shrink.
// 2. A pull request body must carry a "Jini check:" line saying what Jini already offers for the change.
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, relative } from 'node:path';
import { checkRepoGates } from './repo-gates.mjs';

const coreRoots = ['apps', 'features', 'packages'];
const skipDirs = new Set(['node_modules', 'dist', 'build', 'coverage', 'tests', '__tests__', 'fixtures', '.vite']);
const sourceFile = /\.(ts|tsx|mts|cts|js|mjs|jsx)$/;
const testFile = /\.(test|spec)\.[a-z]+$/;

/** Plugin ids OM ships (content/agent-plugins/<id>) plus any id declared in a jini.plugin.json there. */
export function pluginIds({ root }) {
  const dir = join(root, 'content/agent-plugins');
  if (!existsSync(dir)) return [];
  const ids = new Set();
  for (const name of readdirSync(dir)) {
    if (!statSync(join(dir, name)).isDirectory()) continue;
    ids.add(name);
    const id = declaredPluginId({ manifest: join(dir, name, 'jini.plugin.json') });
    if (typeof id === 'string') ids.add(id);
  }
  return [...ids].sort();
}

function declaredPluginId({ manifest }) {
  if (!existsSync(manifest)) return undefined;
  try { return JSON.parse(readFileSync(manifest, 'utf8')).id; }
  catch { return undefined; /* A bad manifest is the plugin checks' job. */ }
}

function walk({ dir, out }) {
  for (const name of readdirSync(dir)) {
    if (skipDirs.has(name) || name.startsWith('.')) continue;
    const path = join(dir, name);
    const stat = statSync(path);
    if (stat.isDirectory()) walk({ dir: path, out });
    else if (sourceFile.test(name) && !testFile.test(name) && !name.endsWith('.d.ts')) out.push(path);
  }
}

// Libraries and patterns Jini already wraps. Using them directly in core means rebuilding a Jini capability.
// Key: what to use instead. Extend this list as Jini ships capabilities.
const fromModule = ({ name }) => new RegExp(`(?:from\\s*|import\\(\\s*|require\\(\\s*)['"\`](?:${name})(?:/[^'"\`]*)?['"\`]`, 'g');
const wrappedRules = [
  ['use @jini-ai/file-processor (CSV/XLSX/PDF/DOCX reading)', fromModule({ name: 'papaparse|csv-parse|csv-parser|xlsx|exceljs|mammoth|unpdf|pdf-parse' })],
  ['use the Jini scheduler plugin / @jini-ai/daemon/scheduler (timers, cron)', /\bsetInterval\s*\(|(?:from\s*|import\(\s*|require\(\s*)['"`](?:node-cron|cron|croner|node-schedule|cron-parser)['"`]/g],
  ['use a plugin or @jini-ai/integrations/webhooks (vendor endpoints in core)', /['"`][^'"`\n]*(?:hooks\.slack\.com|slack\.com\/api|discord(?:app)?\.com\/api\/webhooks|api\.hubapi\.com|graph\.facebook\.com|api\.twilio\.com|api\.resend\.com)[^'"`\n]*['"`]|(?:from\s*|import\(\s*|require\(\s*)['"`]@slack\//g],
  ['use @jini-ai/voice (speech capture)', /\bnew\s+(?:webkitSpeechRecognition|SpeechRecognition|MediaRecorder)\s*\(/g],
];

function escapeRegExp({ text }) { return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

/** Count quoted plugin-id literals per file, e.g. 'calendar' or "ainsep-browser". */
export function pluginIdHits({ source, ids }) {
  const hits = {};
  if (ids.length) {
    const names = [];
    for (const id of ids) names.push(escapeRegExp({ text: id }));
    const pattern = new RegExp(`(['"\`])(${names.join('|')})\\1`, 'g');
    for (const match of source.matchAll(pattern)) hits[match[2]] = (hits[match[2]] ?? 0) + 1;
  }
  // Reading a plugin's files by repo path bypasses its manifest. Importing @jini-ai/agent-plugins/<x> is the right way and is not counted.
  const paths = source.match(/['"`](?![^'"`\n]*@jini-ai\/)[^'"`\n]*agent-plugins\/[a-z0-9-]+/g)?.length ?? 0;
  if (paths) hits['agent-plugins/<path>'] = paths;
  for (const [rule, regex] of wrappedRules) {
    const count = source.match(regex)?.length ?? 0;
    if (count) hits[rule] = count;
  }
  return hits;
}

export function scanCore({ root }) {
  const ids = pluginIds({ root });
  return Object.fromEntries(coreSourceFiles({ root }).flatMap(file => {
    const hits = pluginIdHits({ source: readFileSync(file, 'utf8'), ids });
    return Object.keys(hits).length ? [[relative(root, file), hits]] : [];
  }));
}

function coreSourceFiles({ root }) {
  const files = [];
  for (const top of coreRoots) {
    const base = join(root, top);
    if (!existsSync(base)) continue;
    for (const pkg of readdirSync(base)) {
      const src = join(base, pkg, 'src');
      if (existsSync(src)) walk({ dir: src, out: files });
    }
  }
  return files;
}

/** New or grown hits fail; shrunk hits fail too, so the baseline is trimmed in the same PR. */
export function compareBaseline({ found, baseline }) {
  const errors = Object.entries(found).flatMap(([file, hits]) => growthErrors({ file, hits, baseline: baseline[file]?.ids ?? {} }));
  for (const [file, entry] of Object.entries(baseline)) {
    for (const [id, allowed] of Object.entries(entry.ids ?? {})) {
      const count = found[file]?.[id] ?? 0;
      if (count < allowed) errors.push(`${file}: '${id}' is down to ${count} (baseline ${allowed}). Lower development/jini-first-baseline.json in this PR.`);
    }
  }
  return errors;
}

function growthErrors({ file, hits, baseline }) {
  const errors = [];
  for (const [id, count] of Object.entries(hits)) {
    const allowed = baseline[id] ?? 0;
    if (count <= allowed) continue;
    errors.push(id.startsWith('use ')
      ? `${file}: ${count}x where Jini already has it (baseline ${allowed}): ${id}. Use Jini, or file a Jini ask in Jini/ADS-memory/shared-lessons/inbox.md.`
      : `${file}: names plugin '${id}' ${count}x (baseline ${allowed}). Core must not name plugins: declare it in the plugin's jini.plugin.json and load it through Jini, or ask Jini for the missing capability.`);
  }
  return errors;
}

/** Bots and the release flow are exempt; everyone else states what Jini already has. */
export function prBodyErrors({ body, author }) {
  if (body === undefined) return [];
  if (/\[bot\]$/.test(author ?? '')) return [];
  const line = /^\s*[-*]?\s*\**Jini check:?\**:?\s*(.+)$/im.exec(body ?? '');
  if (!line || line[1].trim().length < 12) return ['PR body needs a "Jini check:" line naming what Jini (CAPABILITIES.md, @jini-ai/* exports, agent-plugins) already offers for this change and why OM code is still needed. See .github/pull_request_template.md.'];
  return [];
}

export function checkJiniFirst({ root = process.cwd(), body = process.env.OM_PR_NUMBER ? (process.env.OM_PR_BODY ?? '') : undefined, author = process.env.OM_PR_AUTHOR } = {}) {
  const baselinePath = join(root, 'development/jini-first-baseline.json');
  const baseline = existsSync(baselinePath) ? JSON.parse(readFileSync(baselinePath, 'utf8')).files : {};
  return [...compareBaseline({ found: scanCore({ root }), baseline }), ...prBodyErrors({ body, author })];
}

if (import.meta.url === `file://${process.argv[1]}`) {
  if (process.argv.includes('--print')) { console.log(JSON.stringify(scanCore({ root: process.cwd() }), null, 1)); process.exit(0); }
  const errors = [...checkJiniFirst(), ...checkRepoGates()];
  for (const error of errors) console.error(`jini-first: ${error}`);
  if (errors.length) process.exit(1);
  console.log('jini-first: ok');
}
