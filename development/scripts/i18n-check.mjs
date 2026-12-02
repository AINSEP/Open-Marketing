/** Check the shipped TypeScript dictionaries against English source keys without contacting a translator. */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { register } from 'tsx/esm/api';
import { supportedLocales } from '../../packages/contracts/src/values/index.ts';
import { collectKeys, placeholderSignature } from './i18n-sources.mjs';
import { sourceFiles } from './workspace.mjs';
import { pluginClientIntegrity } from './output-integrity.mjs';

const locales = supportedLocales.filter(locale => locale !== 'en');
const record = ({ value }) => value !== null && typeof value === 'object' && !Array.isArray(value);

// These keys are requested through the published ChatSettingsDialog's injected t callback.
const dialogSourceKeys = [
  'Display',
  'Agent permissions',
  'Permission changes apply to the next run.',
  'Full CLI access',
  'Turn every capability below on or off at once.',
];

// Reviewed entries have a locale, exact English source key, and reason. No current OM entry
// is identical to its source. Brands and technical terms should be reviewed one locale at a time.
const identicalCopy = [];

function translationProblem({ text, key, locale, allow }) {
  if (typeof text !== 'string' || text.trim() === '') return 'empty or invalid translation';
  if (placeholderSignature({ text }) !== placeholderSignature({ text: key })) return 'placeholder mismatch';
  if (locale === 'en') return text === key ? null : 'English must match its source key';
  if (text.trim() === key && !allow.some(({ locale: code, key: source, reason }) => code === locale && source === key && reason.trim())) {
    return 'identical to English without a reviewed exception';
  }
  return null;
}

export function dictionaryProblems({ dictionary, sourceKeys }, { allow = identicalCopy } = {}) {
  const keys = new Set(Object.values(dictionary).filter(value => record({ value })).flatMap(Object.keys));
  const issues = [];
  if (!keys.size) issues.push('dictionary has no keys');
  for (const key of keys) {
    if (!sourceKeys.has(key)) issues.push(`stale key ${JSON.stringify(key)}`);
  }
  for (const locale of Object.keys(dictionary)) {
    if (!supportedLocales.includes(locale)) issues.push(`unsupported locale ${locale}`);
  }
  const present = Object.hasOwn(dictionary, 'en') ? ['en', ...locales] : locales;
  for (const locale of present) {
    issues.push(...localeProblems({ dictionary, locale, keys, allow }));
  }
  return { keys, issues };
}

function localeProblems({ dictionary, locale, keys, allow }) {
  const translations = dictionary[locale];
  if (!record({ value: translations })) return [`${locale}: missing or invalid locale`];
  const issues = [];
  for (const key of keys) {
    const problem = Object.hasOwn(translations, key)
      ? translationProblem({ text: translations[key], key, locale, allow }) : 'missing key';
    if (problem) issues.push(`${locale}: ${problem} ${JSON.stringify(key)}`);
  }
  return issues;
}

async function checkModule({ root, file, sourceKeys, covered, loader }) {
  const module = await loader.import(pathToFileURL(join(root, file)).href, import.meta.url);
  const dictionaries = new Set(Object.values(module).filter(value => record({ value }) && Object.keys(value).some(locale => supportedLocales.includes(locale))));
  if (!dictionaries.size) return [`${file}: no locale dictionary exported`];
  const issues = [];
  for (const dictionary of dictionaries) {
    const result = dictionaryProblems({ dictionary, sourceKeys });
    for (const key of result.keys) covered.add(key);
    issues.push(...result.issues.map(problem => `${file}: ${problem}`));
  }
  return issues;
}

function sourceTranslationKeys({ root, files }) {
  const areas = new Map();
  for (const file of files) {
    if (!/^(apps|packages|features|content)\//.test(file) || /(?:^|\/)(tests?|fixtures)\//.test(file) || file.endsWith('-i18n.ts')) continue;
    if (file.startsWith('content/plugins/') && pluginClientIntegrity({ root, file }).excluded) continue;
    collectKeys({ file, source: readFileSync(join(root, file), 'utf8'), areas });
  }
  return new Set([...dialogSourceKeys, ...Array.from(areas.values()).flatMap(keys => Array.from(keys.keys()))]);
}

function settingsDictionaryKeys({ root }) {
  const require = createRequire(join(root, 'apps/studio/package.json'));
  const { SETTINGS_DIALOG_DICTIONARIES } = require('@jini-ai/ui');
  return new Set(Object.keys(SETTINGS_DIALOG_DICTIONARIES.en));
}

async function checkWorkspace({ root }) {
  const files = sourceFiles({ root }).sort();
  const dictionaries = files.filter(file => file.endsWith('-i18n.ts'));
  if (!dictionaries.length) return { dictionaries, issues: ['No *-i18n.ts dictionaries found'] };
  const sourceKeys = sourceTranslationKeys({ root, files });
  const covered = settingsDictionaryKeys({ root });
  const loader = register({ namespace: 'om-i18n-check' });
  try {
    const checks = await Promise.all(dictionaries.map(file => checkModule({ root, file, sourceKeys, covered, loader })
      .catch(error => [`${file}: ${error.message}`])));
    const missing = [...sourceKeys].filter(key => !covered.has(key));
    return { dictionaries, issues: [...checks.flat(), ...missing.map(key => `No dictionary covers source key ${JSON.stringify(key)}`)] };
  } finally { await loader.unregister(); }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  try {
    const { dictionaries, issues } = await checkWorkspace({ root });
    if (issues.length) { console.error(issues.join('\n')); process.exitCode = 1; }
    else console.log(`i18n parity PASS across ${dictionaries.length} dictionary modules and ${locales.length} non-English locales`);
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
