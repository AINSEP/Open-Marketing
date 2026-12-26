/** Check Studio's translated words against the English text in its source, without contacting a translator. */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { supportedLocales } from '../../packages/contracts/src/values/index.ts';
import { collectKeys, placeholderSignature } from './i18n-sources.mjs';
import { sourceFiles } from './workspace.mjs';
import { pluginClientIntegrity } from './output-integrity.mjs';

const locales = supportedLocales.filter(locale => locale !== 'en');
const wordsFolder = 'apps/studio/src/app/shell/i18n/words';

// These keys are requested through the published ChatSettingsDialog's injected t callback.
const dialogSourceKeys = [
  'Display',
  'Agent permissions',
  'Permission changes apply to the next run.',
  'Full CLI access',
  'Turn every capability below on or off at once.',
  'Send', 'Stop run', 'Sending…', 'Add context', 'Attach files', 'Attaching files…', 'Message draft', 'Rename chat', 'Files',
  '{title} preview', 'Close', 'Fullscreen', 'Exit fullscreen',
  'Remove from canvas', // RoutedA2uiSurfaceCard's injected translator.
  'This tab is running an older version. Reload to get the new one.', 'Reload', // StaleBuildNotice's injected translator.
];

// Locale-specific matches are genuine shared spellings, product terms, abbreviations,
// or templates whose punctuation and localized variables supply the full translation.
const commonSpellings = {
  "AUDIENCE": ["fr"],
  "Assistant": ["fr"],
  "Audience": ["fr"],
  "Audit: {id}": ["de", "id", "it"],
  "CLI": ["ar", "bn", "de", "es", "fa", "fr", "hi", "hu", "id", "it", "ja", "ko", "pl", "pt-BR", "ru", "th", "tr", "uk", "ur", "zh-CN", "zh-TW"],
  "CAC": ["de", "es", "fr", "id", "it", "pl", "pt-BR", "ru"],
  "Conversions": ["de", "fr"],
  "Dashboard": ["de", "it"],
  "Destinations": ["fr"],
  "Dimensions": ["fr"],
  "File: {filename}": ["it"],
  "INSIGHTS": ["pt-BR"],
  "Impressions": ["fr"],
  "Leads": ["de", "pt-BR"],
  "Marketing": ["de", "es", "fr", "hu", "it", "pl", "pt-BR"],
  "Media": ["id", "it"],
  "Message": ["fr"],
  "Messages": ["fr"],
  "Modern": ["de", "hu", "id", "tr"],
  "Modern Premium": ["de", "id", "tr"],
  "Name": ["de"],
  "Original": ["de", "es", "fr", "pt-BR"],
  "Original: {reference}": ["de", "es", "pt-BR"],
  "Plugins": ["es", "pt-BR"],
  "Podcasts": ["de", "fr", "pt-BR"],
  "Revision": ["de"],
  "Revision {revision} · {name}": ["de"],
  "Revision {revision} · {status} · {date}": ["de"],
  "SYSTEM": ["de", "pl"],
  "Skills": ["de"],
  "Source": ["fr"],
  "Spam": ["de", "es", "hu", "id", "it", "pl", "pt-BR", "tr"],
  "Status": ["de", "id", "pt-BR"],
  "Status: {status}": ["de", "id", "pt-BR"],
  "System": ["de"],
  "Tag": ["id", "it", "pl"],
  "Version": ["de", "fr"],
  "Version {version}": ["de", "fr"],
  "Violet": ["fr"],
  "final": ["id", "pt-BR"],
  "form": ["tr"],
  "leads": ["pt-BR"],
  "manual": ["es", "id", "pt-BR"],
  "plugin": ["es", "id", "it", "pt-BR"],
  "provisional": ["es"],
  "total {amount}": ["id"],
  "{count} segment": ["fr", "pl"],
  "{count} segments": ["fr"],
  "{name} ({status})": ["ar", "bn", "de", "es", "fa", "fr", "hi", "hu", "id", "it", "ko", "pl", "pt-BR", "ru", "th", "tr", "uk", "ur"]
};
const identicalCopy = [
  ...Object.entries(commonSpellings).flatMap(([key, locales]) =>
    locales.map(locale => ({ locale, key, reason: 'Shared local spelling, abbreviated label, or language-neutral template' }))),
  ...[
    'Stop the AI when I close the chat',
    'Lead form: {form} ({id})',
    'Results',
    'Results overview',
    'Results dates in UTC',
    'Choose a period of 1–366 days.',
    'Website visitors',
    'No website visits in this period.',
    'New leads',
    'Some connected reports could not be shown.',
    'This report has partial coverage.',
    'Net sales',
    'Orders',
    'Comments',
    'Messages',
    'Check my comments',
    'Check my messages',
    'The assistant checks this in your browser.',
    'Check my recent comments in the connected browser. Summarize them without posting a reply.',
    'Check my recent messages in the connected browser. Summarize them without sending a reply.',
    "Privacy",
    "Planning",
    "Removing from connected accounts",
    "Deleting here",
    "Finishing up",
    "Could not finish",
    "Help me find a contact and prepare a request to erase their personal data for my review.",
    "Request data erasure",
    "Find the contact in chat and review the erasure request before it starts.",
    "Erasure request ID",
    "Erasure status unavailable. Check the request ID and try again.",
    "Saved text",
    "Saved text unavailable.",
    "No saved text yet.",
    "Copied.",
    "Could not copy text.",
    "Save reply",
    "Reply saved.",
    "Could not save the reply.",
  ].flatMap(key => locales.map(locale => ({ locale, key,
    reason: 'English placeholder requested for each locale until reviewed translations are available' }))),
];

function translationProblem({ text, key, locale, allow }) {
  if (typeof text !== 'string' || text.trim() === '') return 'empty or invalid translation';
  if (placeholderSignature({ text }) !== placeholderSignature({ text: key })) return 'placeholder mismatch';
  if (text.trim() === key && !allow.some(({ locale: code, key: source, reason }) => code === locale && source === key && reason.trim())) {
    return 'identical to English without a reviewed exception';
  }
  return null;
}

/** Text missing from a language is not a problem: Studio shows it in English until it is translated. */
export function wordProblems({ words, locale, sourceKeys }, { allow = identicalCopy } = {}) {
  if (words === null || typeof words !== 'object' || Array.isArray(words)) return [`${locale}: not a list of words`];
  const entries = Object.entries(words);
  if (!entries.length) return [`${locale}: no words`];
  return entries.flatMap(([key, text]) => {
    const problem = sourceKeys.has(key) ? translationProblem({ text, key, locale, allow }) : 'stale key';
    return problem ? [`${locale}: ${problem} ${JSON.stringify(key)}`] : [];
  });
}

function readSourceKeys({ source, file, areas, candidates }) {
  collectKeys({ file, source, areas });
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest);
  function visit({ node }) {
    if (ts.isStringLiteralLike(node)) candidates.add(node.text);
    ts.forEachChild(node, child => visit({ node: child }));
  }
  visit({ node: ast });
}

function sourceTranslationKeys({ root }) {
  const areas = new Map();
  const candidates = new Set(dialogSourceKeys);
  for (const file of sourceFiles({ root })) {
    if (!/^(apps|packages|features|content)\//.test(file) || /(?:^|\/)(tests?|fixtures)\//.test(file)) continue;
    if (file.startsWith('content/plugins/') && pluginClientIntegrity({ root, file }).excluded) continue;
    readSourceKeys({ source: readFileSync(join(root, file), 'utf8'), file, areas, candidates });
  }
  const requested = new Set([...dialogSourceKeys, ...Array.from(areas.values()).flatMap(keys => Array.from(keys.keys()))]);
  return { requested, candidates };
}

function languageProblems({ root, locale, sourceKeys }) {
  const file = join(root, wordsFolder, `${locale}.json`);
  if (!existsSync(file)) return [`${locale}: missing ${wordsFolder}/${locale}.json`];
  return wordProblems({ words: JSON.parse(readFileSync(file, 'utf8')), locale, sourceKeys });
}

function checkWorkspace({ root }) {
  const { requested, candidates } = sourceTranslationKeys({ root });
  const unsupported = readdirSync(join(root, wordsFolder)).filter(file => !locales.includes(file.replace(/\.json$/, '')));
  const issues = [...unsupported.map(file => `${wordsFolder}/${file}: unsupported language`),
    ...locales.flatMap(locale => languageProblems({ root, locale, sourceKeys: candidates }))];
  if (issues.length) return { issues, uncovered: 0 };
  const spanish = JSON.parse(readFileSync(join(root, wordsFolder, 'es.json'), 'utf8'));
  return { issues, uncovered: [...requested].filter(key => !Object.hasOwn(spanish, key)).length };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  try {
    const { issues, uncovered } = checkWorkspace({ root });
    if (issues.length) { console.error(issues.join('\n')); process.exitCode = 1; }
    else console.log(`i18n parity PASS across ${locales.length} languages; ${uncovered} source texts have no Studio translation (Jini words them, or they show in English)`);
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
