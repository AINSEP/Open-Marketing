import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const path = 'development/react-hook-warnings.json';
const oxlint = fileURLToPath(new URL('./bin/oxlint', import.meta.resolve('oxlint/package.json')));
const rules = new Set(['rules-of-hooks', 'exhaustive-deps', 'set-state-in-effect',
  'exhaustive-effect-dependencies', 'no-deriving-state-in-effects']);

function hookRule({ code }) {
  const match = /^react(?:-hooks)?\(([^)]+)\)$/.exec(code ?? '');
  return rules.has(match?.[1]) ? match[1] : null;
}

/** Fingerprint the diagnostic and labeled source, independent of file position. */
function hookWarnings() {
  /** @type {{ diagnostics: Array<{ code?: string; filename: string; message: string; labels: Array<{ label?: string; span: { line: number } }> }> }} */
  const { diagnostics } = JSON.parse(execFileSync(process.execPath,
    [oxlint, '-c', '.oxlintrc.json', '--format', 'json'], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 }));
  const sources = new Map();
  return diagnostics.flatMap(diagnostic => {
    const rule = hookRule(diagnostic);
    if (!rule) return [];
    const { filename, labels, message } = diagnostic;
    if (!sources.has(filename)) sources.set(filename, readFileSync(filename, 'utf8').split(/\r?\n/));
    const lines = sources.get(filename);
    const context = labels.map(({ label, span }) => [label, lines[span.line - 1]?.trim()]);
    const fingerprint = createHash('sha256').update(JSON.stringify([message, context])).digest('hex');
    return [{ location: `${filename}:${labels[0].span.line}`, message, key: `${filename} ${rule} ${fingerprint}` }];
  });
}

/** Compare as a multiset so adding a duplicate warning still fails. */
function excess({ current, allowed }) {
  const counts = new Map();
  for (const { key } of allowed) counts.set(key, (counts.get(key) ?? 0) + 1);
  return current.filter(({ key }) => {
    const count = counts.get(key) ?? 0;
    if (!count) return true;
    counts.set(key, count - 1);
    return false;
  });
}

function readBaseline({ base }) {
  if (!base) return JSON.parse(readFileSync(path, 'utf8'));
  if (/^0+$/.test(base)) return null;
  if (!/^[a-f0-9]{40}$/.test(base)) throw new Error('Invalid hook warning base SHA');
  const listed = execFileSync('git', ['ls-tree', '--name-only', base, '--', path], { encoding: 'utf8' });
  return listed.trim() ? JSON.parse(execFileSync('git', ['show', `${base}:${path}`], { encoding: 'utf8' })) : null;
}

function check({ warnings }) {
  const baseline = readBaseline({});
  const previous = readBaseline({ base: process.env.OM_HOOKS_BASE_SHA || '0' });
  const grown = previous ? excess({ current: baseline, allowed: previous }) : [];
  const added = excess({ current: warnings, allowed: baseline });
  const stale = excess({ current: baseline, allowed: warnings });
  for (const { key } of grown) console.error('React hook baseline grew:', key);
  for (const { location, message } of added) console.error(location, message);
  if (stale.length) console.error('Remove obsolete hook warnings with node development/scripts/react-hook-warnings.mjs --snapshot > ' + path);
  if (grown.length || added.length || stale.length) process.exitCode = 1;
  else console.log(`React hook warnings: ${warnings.length} current, ${baseline.length} in baseline, 0 new`);
}

const warnings = hookWarnings();
if (process.argv[2] === '--snapshot') {
  console.log(JSON.stringify(warnings.map(({ key }) => ({ key })).sort((a, b) => a.key.localeCompare(b.key)), null, 2));
} else check({ warnings });
