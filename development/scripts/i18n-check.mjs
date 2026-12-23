/** Check the shipped TypeScript dictionaries against English source keys without contacting a translator. */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { register } from 'tsx/esm/api';
import ts from 'typescript';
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
  'Send', 'Stop run', 'Sending…', 'Add context', 'Attach files', 'Attaching files…', 'Message draft', 'Rename chat', 'Files',
  '{title} preview', 'Close', 'Fullscreen', 'Exit fullscreen',
  'Remove from canvas', // RoutedA2uiSurfaceCard's injected translator.
  'This tab is running an older version. Reload to get the new one.', 'Reload', // StaleBuildNotice's injected translator.
];

// The conversation delete dialog uses the published dock translator for this copy.
const dockDeleteKeys = ['Delete conversation', 'Delete "{title}"? This cannot be undone.', 'Untitled'];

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
const identicalCopy = Object.entries(commonSpellings).flatMap(([key, locales]) =>
  locales.map(locale => ({ locale, key, reason: 'Shared local spelling, abbreviated label, or language-neutral template' })));

/** New text that shows in English everywhere until the next translation batch. Empty this list when that batch lands. */
const awaitingTranslation = ['Add connector', 'No connectors added yet', 'Turned off', 'Curated', 'Registry', 'Pasted URL',
  'No people yet',
  'Add-on files could not be read.', 'Add-on tools could not load.', 'The add-on did not answer.',
  "Your connected accounts will appear here. Open Agent Plugins to connect one.",
  "Your measurement reports will appear here. Connect an account in Agent Plugins to begin.",
  "Connect an account in Agent Plugins",
  "Connect an ad account in Agent Plugins",
  "Manage connections in Agent Plugins",
  "Your connected accounts will appear here. Open Agent Plugins or ask the assistant to connect one.",
  "Review connections in Agent Plugins",'Pauses every ad in this account, not just one campaign.', 'Pauses every ad in this account, not just one campaign. Enter its ID to turn on the button.', 
  "Ad account to pause",'This chart could not be drawn.', 'Ready to use', 
  "Control what the assistant does in a web browser, or stop it.",
  "Which browser the assistant uses",'Leave empty to use the sender address that comes with the provider.', 'The server sent a reply the app could not read.', 'Enter one fact or rule per line. The assistant uses the version you confirmed.', 'Logo IDs from Media', 'Enter one colour per line: the colour code, then where to use it. For example: #123456 Primary', 'Enter one font per line: the font name, then |, then where to use it. For example: Inter | body',
  'Could not load the mail provider.', 'This request expired before anyone answered. You can ask the assistant again.',
  'Form submission', 'Open lead', 'Suggested reply',
  'Local only · latest 100 events · cleared when the app restarts.', 'Screen opened', 'Approval shown', 'Approval answered',
  'Approval expired', 'Approval could not be shown', 'Approval answer not saved', 'Screen stopped working', 'Unexpected error', 'Approval answer sent',
  "Results can't be fetched for {connection}, account {account}.", "Results that can't be fetched", 'The platform refused access.',
  'The sign-in expired.', 'The platform could not be reached.', 'Fetching keeps failing.', 'Since {since}.', 'Last results arrived {last}.',
  'No results have arrived yet.', 'Reconnect with a sign-in that has access, or disconnect.', 'Check the connection, or disconnect it.',
  'Open Marketing still tries, less often.', 'Nothing is fetched until you reconnect.', 'Reconnect or disconnect',
  'Usage sharing', 'Share anonymous usage', 'Counts which screens and actions you use, never what you type or who you are. Nothing is sent until you connect an analytics add-on.', 'Usage sharing could not be loaded', 'Not saved. Try again.',
  'Video edit', 'Turn raw video into a clean cut, without the pauses and mistakes.'];

function translationProblem({ text, key, locale, allow }) {
  if (typeof text !== 'string' || text.trim() === '') return 'empty or invalid translation';
  if (placeholderSignature({ text }) !== placeholderSignature({ text: key })) return 'placeholder mismatch';
  if (locale === 'en') return text === key ? null : 'English must match its source key';
  if (awaitingTranslation.includes(key)) return null;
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

async function checkModule({ root, file, sourceKeys, covered, loader, allow }) {
  const module = await loader.import(pathToFileURL(join(root, file)).href, import.meta.url);
  const dictionaries = new Set(Object.values(module).filter(value => record({ value }) && Object.keys(value).some(locale => supportedLocales.includes(locale))));
  if (!dictionaries.size) return [`${file}: no locale dictionary exported`];
  const issues = [];
  for (const dictionary of dictionaries) {
    const result = dictionaryProblems({ dictionary, sourceKeys }, { allow: moduleExceptions({ file, dictionary, allow }) });
    for (const key of result.keys) covered.add(key);
    issues.push(...result.issues.map(problem => `${file}: ${problem}`));
  }
  return issues;
}

function moduleExceptions({ file, dictionary, allow }) {
  if (file !== 'apps/studio/src/widgets/workspace-canvas/overview-i18n.ts') return allow;
  // The Overview brief explicitly ships English copy until this dictionary is translated.
  return [...allow, ...Object.keys(dictionary.en ?? {}).flatMap(key =>
    locales.map(locale => ({ key, locale, reason: 'English fallback approved for the Overview release' })))];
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

function sourceTranslationKeys({ root, files }) {
  const areas = new Map();
  const candidates = new Set(dialogSourceKeys);
  for (const file of files) {
    if (!/^(apps|packages|features|content)\//.test(file) || /(?:^|\/)(tests?|fixtures)\//.test(file) || file.endsWith('-i18n.ts')) continue;
    if (file.startsWith('content/plugins/') && pluginClientIntegrity({ root, file }).excluded) continue;
    readSourceKeys({ source: readFileSync(join(root, file), 'utf8'), file, areas, candidates });
  }
  const required = new Set([...dialogSourceKeys, ...Array.from(areas.values()).flatMap(keys => Array.from(keys.keys()))]);
  return { required, candidates };
}

function jiniDictionaryKeys({ root }) {
  const require = createRequire(join(root, 'apps/studio/package.json'));
  const { SETTINGS_DIALOG_DICTIONARIES } = require('@jini-ai/ui');
  const { createChatI18nAdapter } = require('@jini-ai/admin/shell/components/AssistantDock/assistant-dock-i18n');
  const dockLocales = locales.map(locale => createChatI18nAdapter({ locale, hostDictionary: {}, settingsDialogKeys: [], settingsDialogDictionaries: {} }));
  const dockKeys = dockDeleteKeys.filter(key => dockLocales.every(({ t, locale }) => !translationProblem({ text: t(key), key, locale, allow: [] })));
  return new Set([...Object.keys(SETTINGS_DIALOG_DICTIONARIES.en), ...dockKeys]);
}

async function checkWorkspace({ root }) {
  const files = sourceFiles({ root }).sort();
  const dictionaries = files.filter(file => file.endsWith('-i18n.ts'));
  if (!dictionaries.length) return { dictionaries, issues: ['No *-i18n.ts dictionaries found'] };
  const { required, candidates } = sourceTranslationKeys({ root, files });
  const covered = jiniDictionaryKeys({ root });
  const loader = register({ namespace: 'om-i18n-check' });
  try {
    const checks = await Promise.all(dictionaries.map(file => checkModule({ root, file, sourceKeys: candidates, covered, loader, allow: identicalCopy })
      .catch(error => [`${file}: ${error.message}`])));
    const missing = [...required].filter(key => !covered.has(key));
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
