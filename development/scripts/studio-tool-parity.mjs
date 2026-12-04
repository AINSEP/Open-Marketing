import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import fg from 'fast-glob';
import ts from 'typescript';

const adapter = 'apps/studio/src/shared/api/http.ts';
const writes = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const ingress = new Set([
  'POST /api/tools/call', 'POST /api/attachments', 'DELETE /api/attachments', 'POST /api/media/upload', 'POST /api/runs',
  'POST /api/runs/:id/surfaces', 'POST /api/safety/approvals/:id/answer',
  'POST /api/addons/v1/integrations/token', 'POST /api/addons/v1/integrations/token-paste',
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
  if (ts.isParenthesizedExpression(node)) return values({ node: node.expression, constants });
  if (ts.isTemplateExpression(node)) return [node.head.text + node.templateSpans.map(span => ':id' + span.literal.text).join('')];
  if (ts.isCallExpression(node) && node.expression.getText() === 'encodeURIComponent') return [':id'];
  return compoundValues({ node, constants });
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

/** @param {{ node: ts.CallExpression, constants: Map<string, string[]> }} input @returns {string[]} */
function routeKeys({ node, constants }) {
  const call = node.expression.getText();
  const arg = node.arguments[0];
  if (call !== 'addonWrite' && call !== 'request') return [];
  if (!arg || !ts.isObjectLiteralExpression(arg)) return ['unresolved Studio request'];
  const props = new Map(arg.properties.filter(prop => ts.isPropertyAssignment(prop) || ts.isShorthandPropertyAssignment(prop))
    .map(prop => [prop.name.getText(), prop.initializer ?? prop.name]));
  if (call === 'request' && node.parent?.parent?.parent?.name?.text === 'addonWrite'
    && !props.has('path') && arg.properties.some(prop => ts.isSpreadAssignment(prop) && prop.expression.getText() === 'required')) return [];
  const methods = call === 'addonWrite' ? ['POST'] : values({ node: props.get('method'), constants });
  if (!methods.length || methods.some(method => !writes.has(method) && method !== 'GET' && method !== 'READ_POST'))
    return ['unresolved Studio request method'];
  if (!methods.some(method => writes.has(method))) return [];
  const paths = values({ node: props.get('path'), constants });
  if (!paths.length || paths.some(path => !path.startsWith('/'))) return ['unresolved Studio request path'];
  const keys = methods.filter(method => writes.has(method)).flatMap(method => paths.map(path => method + ' ' + path.split('?')[0]));
  return keys.filter(key => !verifiedSecretSave({ key, node, arg, call }));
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
  const constants = new Map([['workspaceLanguagePath', ['/api/workspace/language']]]);
  const occurrences = [];
  const exempted = new Set();
  /** @param {{ node: ts.Node }} input */
  function visit({ node }) {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) constants.set(node.name.text, values({ node: node.initializer, constants }));
    if (ts.isCallExpression(node)) {
      const exception = callbackKind({ node, file, constants });
      if (exception && !exempted.has(exception)) exempted.add(exception);
      else recordWrites({ ast, node, file, constants, occurrences });
    }
    ts.forEachChild(node, child => visit({ node: child }));
  }
  visit({ node: ast });
  return occurrences;
}

function recordWrites({ ast, node, file, constants, occurrences }) {
  const line = ast.getLineAndCharacterOfPosition(node.getStart()).line + 1;
  const keys = directFetch({ node, file });
  if (file === adapter) keys.push(...routeKeys({ node, constants }));
  for (const key of keys.filter(key => !ingress.has(key))) occurrences.push({ key: studioWriteKey({ key }), location: file + ':' + line });
}

function callbackKind({ node, file, constants }) {
  if (file === adapter && diagnosticCallback({ node })) return 'inbound-callback';
  if (file === adapter && node.expression.getText() === 'required.dependencies.fetch' && node.arguments[0]?.getText() === 'url'
      && withinDeclaration({ node, name: 'request' })) return 'http-adapter';
  if (verifiedFrontend({ node, file, constants })) return 'streaming-transport';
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

function pinnedFetchOptions({ node }) {
  if (!node || !ts.isObjectLiteralExpression(node)) return false;
  const final = [...node.properties].reverse();
  return Object.entries({ method: 'POST', credentials: 'same-origin', redirect: 'error' }).every(([key, value]) => {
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

/** @param {{ node: ts.CallExpression, file: string }} input @returns {string[]} */
function directFetch({ node, file }) {
  if (!/(^|\.)fetch$/.test(node.expression.getText())) return [];
  const arg = node.arguments[0];
  const path = arg && ts.isStringLiteralLike(arg) ? arg.text : arg?.getText();
  return ['fetch ' + file + ' ' + (path ?? '<missing>')];
}

export function checkStudioWriteBaseline({ occurrences, baseline }) {
  const counts = new Map();
  const failures = [];
  for (const { key, location } of occurrences) {
    const count = (counts.get(key) ?? 0) + 1;
    counts.set(key, count);
    if (count > (baseline[key] ?? 0) || key.startsWith('unresolved')) failures.push(location + ': ' + key);
  }
  for (const [key, count] of Object.entries(baseline))
    if ((counts.get(key) ?? 0) < count) failures.push('Stale Studio tool parity baseline: ' + key);
  return failures;
}

export function checkStudioToolParity({ root, print = false }) {
  const files = fg.sync('apps/studio/src/**/*.{ts,tsx}', { cwd: root });
  if (!files.length) return [];
  const occurrences = files.flatMap(file => studioWriteOccurrences({ file, source: readFileSync(resolve(root, file), 'utf8') }));
  if (print) {
    const keys = occurrences.map(row => row.key).sort();
    console.log(JSON.stringify(Object.fromEntries([...new Set(keys)].map(key => [key, keys.filter(item => item === key).length])), null, 2));
    return [];
  }
  const baseline = JSON.parse(readFileSync(resolve(root, 'development/studio-tool-parity-baseline.json'), 'utf8'));
  return checkStudioWriteBaseline({ occurrences, baseline });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const failures = checkStudioToolParity({ root: process.cwd(), print: process.argv.includes('--print') });
  if (failures.length) console.error(failures.join('\n'));
  process.exitCode = Number(failures.length > 0);
}
