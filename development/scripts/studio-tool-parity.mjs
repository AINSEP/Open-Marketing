import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import fg from 'fast-glob';
import ts from 'typescript';

const adapter = 'apps/studio/src/shared/api/http.ts';
const writes = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const ingress = new Map([
  ['POST /api/attachments', ['upload', 'uploadFolder']], ['POST /api/media/upload', ['upload']], ['DELETE /api/attachments', ['rollback']],
  ['POST /api/runs', ['start']], ['POST /api/runs/:id/surfaces', ['acknowledgeSurface']],
  ['POST /api/safety/approvals/:id/answer', ['approve']],
  ['POST /api/connectors/grants', ['revoke']],
  ['POST /api/addons/v1/integrations/token', ['connect']], ['POST /api/addons/v1/integrations/token-paste', ['tokenPaste']],
  // Binary ingress: the owner's microphone recording, turned into text on this computer. It changes nothing.
  ['POST /api/voice/transcribe', ['transcribe']],
  // The owner types a private notification link; the server lists this route as secret-once too.
  ['POST /api/addons/v1/budget-alerts/link', ['setLink']],
  // The owner types a write-only export credential, classified as secret-once at ingress.
  ['POST /api/observability/export-credential', ['storeCredential']],
  // Office page reads: a POST only because an unsaved slide is too long for a URL. Edits run the om_* tools.
  ['POST /api/addons/v1/office-command', ['officeCommand']],
  ['POST /api/audience/emails', ['audienceEmails']],
  // Signed owner settings saves; the assistant changes the same settings through om_*_set tools behind approval cards.
  ['POST /api/storage/diagnostic-retention', ['write']],
  ['POST /api/storage/database-backup', ['write']],
  ['POST /api/observability/export-settings', ['write']],
]);
const connectorTools = new Map([
  ['POST /api/connectors/connect', 'connect_connector'],
  ['POST /api/connectors/disconnect', 'om_connector_disconnect'],
]);
const credentialSaves = new Map([
  ['POST /api/addons/v1/integrations/plugin-secret', { schema: 'pluginSecretSaveSchema', source: '@open-marketing/contracts' }],
  ['POST /api/addons/v1/integrations/oauth/client', { schema: 'oauthClientSetSchema', source: './validation.js' }],
]);
const credentialClears = new Map([
  ['POST /api/addons/v1/integrations/plugin-secret', 'values=null'],
  ['POST /api/addons/v1/integrations/oauth/client', 'client=null'],
]);
const frontendTransports = new Map([
  ['apps/studio/src/composition/adapters/browser.ts', { caller: 'browserFrontendRequest', callee: 'required.fetch', arg: 'input.url', guard:
    String.raw`input.init.method !== 'POST' || !/^\/api\/frontend-sessions\/[A-Za-z0-9_-]{1,256}\/responses$/.test(input.url)` }],
  ['apps/studio/src/widgets/om-chat/dock-transcript.hooks.ts', { caller: 'postMcpUiAnswer', callee: 'window.fetch', arg: 'mcpUiAnswerPath', path: '/api/frontend-sessions/mcp-ui/tool-calls',
    guard: "input !== mcpUiAnswerPath || init?.method !== 'POST'" }],
]);

/** @param {{ node?: ts.Node, constants: Map<string, string[]> }} input @returns {string[]} */
function values({ node, constants }) {
  if (!node) return [];
  if (ts.isStringLiteralLike(node)) return [node.text];
  if (ts.isIdentifier(node)) return constants.get(node.text) ?? [];
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node)) return values({ node: node.expression, constants });
  if (ts.isTemplateExpression(node)) return templateValues({ node, constants });
  if (ts.isCallExpression(node) && node.expression.getText() === 'encodeURIComponent') return [':id'];
  return compoundValues({ node, constants });
}

function templateValues({ node, constants }) {
  let parts = [node.head.text];
  for (const span of node.templateSpans) {
    const substitutions = values({ node: span.expression, constants });
    parts = parts.flatMap(prefix => substitutions.map(value => prefix + value + span.literal.text));
  }
  return parts;
}

/** @param {{ node: ts.Node, constants: Map<string, string[]> }} input @returns {string[]} */
function compoundValues({ node, constants }) {
  if (ts.isConditionalExpression(node)) {
    const yes = values({ node: node.whenTrue, constants });
    const no = values({ node: node.whenFalse, constants });
    return yes.length && no.length ? [...yes, ...no] : [];
  }
  if (!ts.isBinaryExpression(node) || node.operatorToken.kind !== ts.SyntaxKind.PlusToken) return [];
  const right = values({ node: node.right, constants });
  return values({ node: node.left, constants }).flatMap(left => right.map(suffix => left + suffix));
}

/** @param {{ node: ts.CallExpression, constants: Map<string, string[]>, call: string }} input @returns {string[]} */
function routeKeys({ node, constants, call }) {
  const arg = node.arguments[0];
  if (call !== 'addonWrite' && call !== 'request') return [];
  if (!arg || !ts.isObjectLiteralExpression(arg)) return ['unresolved Studio request'];
  const method = finalProperty({ node: arg, name: 'method', constants });
  const methods = writeMethods({ method, constants, call });
  if (!methods) return ['unresolved Studio request method'];
  if (!methods.length) return [];
  const path = finalProperty({ node: arg, name: 'path', constants });
  const paths = values({ node: path, constants });
  if (!paths.length || paths.some(value => !value.startsWith('/') || value.startsWith('//'))) return ['unresolved Studio request path'];
  const keys = methods.flatMap(verb => paths.map(value => verb + ' ' + value.split('?')[0]));
  return [...new Set(keys)].filter(key => !verifiedSecretSave({ key, node, arg, call }));
}

function writeMethods({ method, constants, call }) {
  if (call === 'addonWrite') return ['POST'];
  const methods = values({ node: method, constants }).map(verb => verb === 'READ_POST' ? 'POST' : verb);
  if (!methods.length || methods.some(verb => !writes.has(verb) && verb !== 'GET'))
    return undefined;
  return methods.filter(verb => writes.has(verb));
}

function finalProperty({ node, name, constants }) {
  const prop = [...node.properties].reverse().find(property => possiblySets({ property, name, constants }));
  if (!prop?.name) return undefined;
  const names = propertyNames({ node: prop.name, constants });
  if (names.length !== 1 || names[0] !== name) return undefined;
  return ts.isShorthandPropertyAssignment(prop) ? prop.name : prop.initializer;
}

function possiblySets({ property, name, constants }) {
  if (ts.isSpreadAssignment(property) || !property.name) return true;
  const names = propertyNames({ node: property.name, constants });
  return names.length === 0 || names.includes(name);
}

function propertyNames({ node, constants }) {
  return ts.isComputedPropertyName(node) ? values({ node: node.expression, constants }) : [node.text];
}

function verifiedWriteForwarder({ node }) {
  if (node.expression.getText() !== 'request' || !withinDeclaration({ node, name: 'addonWrite' })) return false;
  const arg = node.arguments[0];
  if (!arg || !ts.isObjectLiteralExpression(arg) || arg.properties.some(prop => !ts.isPropertyAssignment(prop))) return false;
  const props = Object.fromEntries(arg.properties.map(prop => [prop.name.getText(), prop.initializer.getText()]));
  const pinned = { dependencies: 'required.dependencies', origin: 'required.origin', path: 'required.path',
    method: "'POST'", body: 'body.value', signal: 'required.signal', trace: 'required.trace' };
  return arg.properties.length === Object.keys(pinned).length + 1 && Boolean(props.parse)
    && Object.entries(pinned).every(([key, value]) => props[key] === value);
}

/** The write wrapper validates the final schema against the final path before sending any bytes. */
function verifiedSecretSave({ key, node, arg, call }) {
  const binding = credentialSaves.get(key);
  if (!binding || call !== 'addonWrite') return false;
  const properties = [...arg.properties].reverse();
  const path = properties.findIndex(prop => ts.isPropertyAssignment(prop) && prop.name?.getText() === 'path');
  const schema = properties.findIndex(prop => ts.isPropertyAssignment(prop) && prop.name?.getText() === 'inputSchema');
  if (schema < 0 || properties[schema].initializer.getText() !== binding.schema) return false;
  if (properties.slice(0, Math.max(path, schema)).some(prop => unprovenProperty({ prop }))) return false;
  for (const statement of node.getSourceFile().statements) {
    if (hasSaveImport({ statement, binding })) return true;
  }
  return false;
}

function hasSaveImport({ statement, binding }) {
  if (!ts.isImportDeclaration(statement) || statement.moduleSpecifier.text !== binding.source) return false;
  for (const element of statement.importClause?.namedBindings?.elements ?? []) {
    if (validSaveImport({ element, binding })) return true;
  }
  return false;
}

function unprovenProperty({ prop }) {
  return ts.isSpreadAssignment(prop) || Boolean(prop.name && ts.isComputedPropertyName(prop.name));
}

function validSaveImport({ element, binding }) {
  return element.name.text === binding.schema && !element.propertyName;
}

export function studioWriteOccurrences({ file, source }) {
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const constants = new Map([['workspaceLanguagePath', ['/api/workspace/language']], ['localAccessPath', ['/api/settings/local-access']],
    ['usageSharingPath', ['/api/workspace/usage-sharing']], ['connectorGrantsPath', ['/api/connectors/grants']],
    ['diagnosticExportPath', ['/api/observability/export-settings']], ['diagnosticExportCredentialPath', ['/api/observability/export-credential']],
    ['diagnosticRetentionPath', ['/api/storage/diagnostic-retention']], ['databaseBackupPath', ['/api/storage/database-backup']], ['voiceTranscribePath', ['/api/voice/transcribe']]]);
  const occurrences = [];
  const fetchAliases = new Set();
  const requestAliases = new Map();
  const exempted = new Set();
  /** @param {{ node: ts.Node }} input */
  function visit({ node }) {
    recordBindings({ node, constants, fetchAliases, requestAliases });
    if (ts.isCallExpression(node)) {
      const call = requestAliases.get(node.expression.getText()) ?? node.expression.getText();
      const routes = file === adapter ? routeKeys({ node, constants, call }) : [];
      const exception = callbackKind({ node, file, constants }) ?? toolTransport({ node, file, routes })
        ?? connectorTransport({ node, file, routes }) ?? ingressKind({ node, file, routes });
      if (exception && !exempted.has(exception)) exempted.add(exception);
      else recordWrites({ ast, node, file, constants, occurrences, fetchAliases, routes });
    }
    ts.forEachChild(node, child => visit({ node: child }));
  }
  visit({ node: ast });
  return occurrences;
}

function recordBindings({ node, constants, fetchAliases, requestAliases }) {
  if (ts.isVariableDeclaration(node)) recordAliases({ node, constants, fetchAliases, requestAliases });
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken)
    recordAlias({ name: node.left.getText(), initializer: node.right, constants, fetchAliases, requestAliases });
}

function recordAliases({ node, constants, fetchAliases, requestAliases }) {
  const { name, initializer } = node;
  if (ts.isObjectBindingPattern(name)) {
    for (const element of name.elements) {
      const key = element.propertyName ?? element.name;
      const property = ts.isComputedPropertyName(key) ? values({ node: key.expression, constants }) : [key.getText()];
      if (property.includes('fetch')) fetchAliases.add(element.name.getText());
    }
  }
  if (!ts.isIdentifier(name)) return;
  recordAlias({ name: name.text, initializer, constants, fetchAliases, requestAliases });
}

function recordAlias({ name, initializer, constants, fetchAliases, requestAliases }) {
  const resolved = values({ node: initializer, constants });
  // Keep possible values across assignments so a branch cannot erase a recognized transport.
  if (resolved.length) constants.set(name, [...new Set([...(constants.get(name) ?? []), ...resolved])]);
  if (fetchReference({ node: initializer, constants, fetchAliases })) fetchAliases.add(name);
  const alias = initializer?.getText();
  if (alias === 'request' || alias === 'addonWrite' || requestAliases.has(alias)) requestAliases.set(name, requestAliases.get(alias) ?? alias);
}

function recordWrites({ ast, node, file, constants, occurrences, fetchAliases, routes }) {
  const line = ast.getLineAndCharacterOfPosition(node.getStart()).line + 1;
  const keys = [...directFetch({ node, file, constants, fetchAliases }), ...routes];
  for (const key of keys) occurrences.push({ key: studioWriteKey({ key }), location: file + ':' + line });
}

function ingressKind({ node, file, routes }) {
  if (file !== adapter || routes.length !== 1 || !withinDeclaration({ node, name: 'createHttpStudioApi' })) return;
  const caller = ts.findAncestor(node, parent => ts.isMethodDeclaration(parent) || ts.isPropertyAssignment(parent));
  if (caller && ingress.get(routes[0])?.includes(caller.name.getText())) return routes[0] + ' in ' + caller.name.getText();
  if (routes[0] === 'POST /api/settings/local-access' && caller?.name.getText() === 'lock' && exactLocalLock({ node }))
    return 'local-access credential handoff';
}

function exactLocalLock({ node }) {
  const arg = node.arguments[0];
  if (node.expression.getText() !== 'request' || !arg || !ts.isObjectLiteralExpression(arg)) return false;
  const body = finalProperty({ node: arg, name: 'body', constants: new Map() });
  if (!body || !ts.isObjectLiteralExpression(body) || body.properties.length !== 1) return false;
  const [mode] = body.properties;
  return ts.isPropertyAssignment(mode) && mode.name.getText() === 'localAccess' && literalIs({ node: mode.initializer, value: 'locked' });
}

function toolTransport({ node, file, routes }) {
  if (file !== adapter || routes.length !== 1 || routes[0] !== 'POST /api/tools/call') return;
  if (node.expression.getText() !== 'request' || !withinDeclaration({ node, name: 'createHttpStudioApi' })) return;
  const method = ts.findAncestor(node, ts.isMethodDeclaration);
  if (method?.name.getText() === 'tool' && ts.isObjectLiteralExpression(method.parent)
      && ts.isVariableDeclaration(method.parent.parent) && method.parent.parent.name.getText() === 'api') return 'catalog-transport';
}

// The server routes dispatch these exact tool IDs through the shared tool service.
function connectorTransport({ node, file, routes }) {
  if (file !== adapter || routes.length !== 1 || node.expression.getText() !== 'request') return;
  const tool = connectorTools.get(routes[0]);
  if (!tool || !withinDeclaration({ node, name: 'requestConnectorTool' })) return;
  const branch = ts.findAncestor(node, ts.isCaseClause);
  if (branch && literalIs({ node: branch.expression, value: tool })) return routes[0] + ' connector tool';
}

function callbackKind({ node, file, constants }) {
  if (file === adapter && diagnosticCallback({ node })) return 'inbound-callback';
  if (file === adapter && verifiedWriteForwarder({ node })) return 'addon-write-forwarder';
  if (file === adapter && verifiedDiagnosticRead({ node })) return 'diagnostic-read-transport';
  if (file === adapter && node.expression.getText() === 'required.dependencies.fetch' && node.arguments[0]?.getText() === 'url'
      && withinDeclaration({ node, name: 'request' })) return 'http-adapter';
  if (verifiedFrontend({ node, file, constants })) return 'streaming-transport';
}

// The shared diagnostics client builds its own URLs, so the pinned GET is what proves it cannot write.
function verifiedDiagnosticRead({ node }) {
  if (node.expression.getText() !== 'dependencies.fetch' || node.arguments[0]?.getText() !== 'url') return false;
  if (!withinDeclaration({ node, name: 'createHttpStudioApi' })) return false;
  const client = ts.findAncestor(node, parent => ts.isCallExpression(parent) && parent.expression.getText() === 'createObservabilityClient');
  const owner = client && ts.findAncestor(client, ts.isPropertyAssignment);
  return owner?.name.getText() === 'diagnostics' && pinnedFetchOptions({ node: node.arguments[1], method: 'GET' });
}

function verifiedFrontend({ node, file, constants }) {
  const transport = frontendTransports.get(file);
  if (!transport || node.expression.getText() !== transport.callee || node.arguments[0]?.getText() !== transport.arg) return false;
  if (!withinDeclaration({ node, name: transport.caller })) return false;
  if (transport.path && constants.get(transport.arg)?.join() !== transport.path) return false;
  const guard = previousStatement({ node });
  return guard && ts.isIfStatement(guard) && ts.isThrowStatement(guard.thenStatement)
    && guard.expression.getText() === transport.guard && pinnedFetchOptions({ node: node.arguments[1] });
}

function withinDeclaration({ node, name }) {
  for (let parent = node.parent; parent; parent = parent.parent) {
    if ((ts.isFunctionDeclaration(parent) || ts.isVariableDeclaration(parent)) && parent.name?.getText() === name) return true;
  }
  return false;
}

function diagnosticCallback({ node }) {
  if (node.expression.getText() !== 'request' || node.parent?.parent?.parent?.name?.getText() !== 'captureEvent') return false;
  const arg = node.arguments[0];
  if (!arg || !ts.isObjectLiteralExpression(arg) || arg.properties.some(prop => unprovenProperty({ prop }))) return false;
  const props = Object.fromEntries(arg.properties.filter(ts.isPropertyAssignment).map(prop => [prop.name.getText(), prop.initializer]));
  return literalIs({ node: props.method, value: 'POST' }) && literalIs({ node: props.path, value: '/api/dev/events' });
}

function previousStatement({ node }) {
  while (node.parent && !ts.isBlock(node.parent)) node = node.parent;
  const block = node.parent;
  return block?.statements[block.statements.indexOf(node) - 1];
}

function pinnedFetchOptions({ node, method = 'POST' }) {
  if (!node || !ts.isObjectLiteralExpression(node)) return false;
  const final = [...node.properties].reverse();
  return Object.entries({ method, credentials: 'same-origin', redirect: 'error' }).every(([key, value]) => {
    const prop = final.find(item => unprovenProperty({ prop: item }) || item.name?.getText() === key);
    return prop && ts.isPropertyAssignment(prop) && literalIs({ node: prop.initializer, value });
  });
}

function literalIs({ node, value }) {
  return node && ts.isStringLiteralLike(node) && node.text === value;
}

function studioWriteKey({ key }) {
  const clear = credentialClears.get(key);
  return clear ? key + ' [' + clear + ']' : key;
}

function fetchReference({ node, constants, fetchAliases }) {
  if (!node) return false;
  if (fetchAliases.has(node.getText())) return true;
  if (ts.isIdentifier(node)) return node.text === 'fetch';
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node))
    return fetchReference({ node: node.expression, constants, fetchAliases });
  if (ts.isElementAccessExpression(node)) {
    const names = values({ node: node.argumentExpression, constants });
    return names.includes('fetch') || (!names.length && ['window', 'self', 'globalThis'].includes(node.expression.getText()));
  }
  return fetchMember({ node, constants, fetchAliases });
}

function fetchMember({ node, constants, fetchAliases }) {
  if (ts.isPropertyAccessExpression(node)) {
    if (node.name.text === 'fetch') return true;
    if (['call', 'apply', 'bind'].includes(node.name.text)) return fetchReference({ node: node.expression, constants, fetchAliases });
  }
  return ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'bind'
    && fetchReference({ node: node.expression.expression, constants, fetchAliases });
}

function directFetch({ node, file, constants, fetchAliases }) {
  if (file === 'apps/studio/src/main.ts' && node.getText() === 'window.fetch.bind(window)') return [];
  if (!fetchReference({ node: node.expression, constants, fetchAliases })) return [];
  const arg = node.arguments[0];
  const path = arg && ts.isStringLiteralLike(arg) ? arg.text : arg?.getText();
  return ['fetch ' + file + ' ' + (path ?? '<missing>')];
}

export function checkStudioWriteBaseline({ occurrences, baseline, base }) {
  const counts = new Map();
  const failures = [];
  for (const { key, location } of occurrences) {
    const count = (counts.get(key) ?? 0) + 1;
    counts.set(key, count);
    if (count > (Object.hasOwn(baseline, key) ? baseline[key] : 0) || key.startsWith('unresolved')) failures.push(location + ': ' + key);
  }
  for (const [key, count] of Object.entries(baseline))
    if (!Number.isSafeInteger(count) || count < 1 || (counts.get(key) ?? 0) < count) failures.push('Stale Studio tool parity baseline: ' + key);
  return base ? [...failures, ...baselineGrowth({ baseline, base, file: 'studio-tool-parity-baseline.json' })] : failures;
}

function baselineGrowth({ baseline, base, file }) {
  return Object.entries(baseline).flatMap(([key, count]) =>
    Object.hasOwn(base, key) && Number.isSafeInteger(base[key]) && count <= base[key] ? [] : [file + ' grew against the PR base: ' + key]);
}

function compareParityBaselines({ root, baseDirectory }) {
  if (!baseDirectory) return [];
  return ['parity-baseline.json', 'studio-tool-parity-baseline.json'].flatMap(file => {
    const baseline = JSON.parse(readFileSync(resolve(root, 'development', file), 'utf8'));
    const base = JSON.parse(readFileSync(resolve(baseDirectory, file), 'utf8'));
    return baselineGrowth({ baseline, base, file });
  });
}

export function checkStudioToolParity({ root, print = false, baseDirectory }) {
  const files = fg.sync('apps/studio/src/**/*.{ts,tsx}', { cwd: root });
  if (!files.length) return compareParityBaselines({ root, baseDirectory });
  const occurrences = files.flatMap(file => studioWriteOccurrences({ file, source: readFileSync(resolve(root, file), 'utf8') }));
  if (print) {
    const keys = occurrences.map(row => row.key).sort();
    console.log(JSON.stringify(Object.fromEntries([...new Set(keys)].map(key => [key, keys.filter(item => item === key).length])), null, 2));
    return [];
  }
  const baseline = JSON.parse(readFileSync(resolve(root, 'development/studio-tool-parity-baseline.json'), 'utf8'));
  return [...checkStudioWriteBaseline({ occurrences, baseline }), ...compareParityBaselines({ root, baseDirectory })];
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const failures = checkStudioToolParity({ root: process.cwd(), print: process.argv.includes('--print') });
  if (failures.length) console.error(failures.join('\n'));
  process.exitCode = Number(failures.length > 0);
}
