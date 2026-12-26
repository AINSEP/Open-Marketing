import { checkStudioWriteBaseline, studioWriteOccurrences } from '../scripts/studio-tool-parity.mjs';
import { describe, it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { graphCycles, edgeViolations, importSpecifiers, checkBoundaries, nonliteralImportAllowed } from '../scripts/boundaries.mjs';
import { workspacePackages } from '../scripts/workspace.mjs';
import ts from 'typescript';
const packages = [
 { name: '@open-marketing/policy', path: 'features/policy', om: { kind: 'feature' } },
 { name: '@open-marketing/safety', path: 'features/safety', om: { kind: 'feature' } },
 { name: '@open-marketing/jobs', path: 'features/jobs', om: { kind: 'feature' } },
];
describe('boundary conformance', () => {
 it.each([2,3])('%s-node cycle fails', count => { const edges = Array.from({ length: count }, (_, index) => ({ from: String(index), to: String((index+1)%count) })); expect(graphCycles({ edges }).length).toBeGreaterThan(0); });
 it('cycle through unchanged source fails', () => expect(graphCycles({ edges: [{ from: 'changed', to: 'unchanged' },{ from: 'unchanged', to: 'changed' }] }).length).toBeGreaterThan(0));
 it('acyclic high fanout passes', () => expect(graphCycles({ edges: Array.from({ length: 100 }, (_, index) => ({ from: 'root', to: String(index) })) })).toEqual([]));
 it.each(['@open-marketing/policy/src/gates','../../features/policy/index.ts','@alias/policy'])('feature spelling %s fails', specifier => expect(edgeViolations({ from: 'apps/server/src/composition/index.ts', to: 'features/policy/index.ts', specifier, packages })).toContain('feature-public-name'));
 it('only the server and studio executable boundaries may load plugin code by computed URL', () => {
  for (const file of ['apps/server/src/composition/serve.ts', 'apps/studio/src/main.ts']) expect(nonliteralImportAllowed({ file })).toBe(true);
  for (const file of ['apps/server/src/composition/index.ts', 'apps/server/src/composition/addons.ts', 'features/jobs/src/service.ts', 'apps/agent/src/composition/serve.ts', 'apps/studio/src/composition/index.ts', 'apps/studio/src/features/chart-providers/index.ts']) expect(nonliteralImportAllowed({ file })).toBe(false);
 });
 it('type-only spellings and require/dynamic/reexport are captured', () => { for (const source of ['import type { A } from "bad";', 'export { A } from "bad";', 'require("bad");', 'import("bad");', 'type A = import("bad").A;']) expect(importSpecifiers({ source, file: 'test.ts' })[0].specifier).toBe('bad'); });
 it('default feature edges fail and pure policy exception is narrow', () => { expect(edgeViolations({ from: 'features/jobs/src/service.ts', to: 'features/policy/index.ts', specifier: '@open-marketing/policy', packages })).toContain('feature-to-feature'); expect(edgeViolations({ from: 'features/safety/src/service.ts', to: 'features/policy/index.ts', specifier: '@open-marketing/policy', packages })).toEqual([]); });
 it('policy service, wildcard and memory adapter imports cannot use the pure-gate exception', () => {
  for (const name of ['createPolicyService','createMemoryPolicyRepo','*']) expect(edgeViolations({ from: 'features/safety/src/service.ts', to: 'features/policy/index.ts', specifier: '@open-marketing/policy', names: [name], packages })).toContain('policy-pure-gates-only');
 });
 it.each(['features/policy/index.ts','content/agent-plugins/plugin/index.ts','apps/server/src/index.ts'])('agent backend edge %s fails', to => expect(edgeViolations({ from: 'apps/agent/src/index.ts', to, specifier: '@open-marketing/policy', packages })).toContain('client-to-backend'));
 it('Studio settings cannot import a backend feature contribution directly', () => {
  expect(edgeViolations({ from: 'apps/studio/src/pages/sections/ui/SectionPages.tsx', to: 'features/safety/index.ts', specifier: '@open-marketing/safety', packages })).toContain('client-to-backend');
 });
 it.each(['apps/studio/src/pages/other/ui.tsx','apps/studio/src/features/other/index.ts'])('FSD forbidden edge %s fails', to => expect(edgeViolations({ from: 'apps/studio/src/features/current/ui.tsx', to, specifier: '../other', packages })).toContain('fsd-edge'));
 it.each(['development/parked/render/src/index.ts','features/jobs/tests/helper.ts'])('production edge %s fails', to => expect(edgeViolations({ from: 'apps/server/src/index.ts', to, specifier: './helper', packages })).toContain('production-to-nonproduction'));
 it('sibling relative source fails', () => expect(edgeViolations({ from: 'apps/server/src/index.ts', to: '../Jini/src/index.ts', specifier: '../../../Jini/src/index.ts', packages })).toContain('sibling-source'));
 it('allows only the daemon surface-exchanges server import', () => {
  const edge = { from: 'apps/server/src/composition/index.ts', to: 'node_modules/@jini-ai/daemon/surface-exchanges', packages };
  expect(edgeViolations({ ...edge, specifier: '@jini-ai/daemon/surface-exchanges' })).toEqual([]);
  for (const specifier of ['@jini-ai/daemon', '@jini-ai/daemon/agent-executor', '@jini-ai/daemon/surface-exchanges/other', '@jini-ai/daemon/surface-exchanges.js', '@jini-ai/agent-runtime'])
   expect(edgeViolations({ ...edge, specifier })).toContain('server-agent-runtime');
 });
 it('admits only the published SQLite event store at the server storage binding', () => {
  const from = 'apps/server/src/composition/assistant-event-log.ts';
  for (const specifier of ['@jini-ai/daemon/store/event-log/sqlite', '@jini-ai/daemon/store/event-log/sql']) {
   const edge = { from, to: 'node_modules/' + specifier, specifier, packages };
   expect(edgeViolations(edge)).toEqual([]);
   expect(edgeViolations({ ...edge, from: 'apps/server/src/runs.ts' })).toContain('server-agent-runtime');
  }
  for (const specifier of ['@jini-ai/daemon', '@jini-ai/daemon/store/event-log/sql/other', '@jini-ai/daemon/agent-executor']) {
   expect(edgeViolations({ from, to: 'node_modules/' + specifier, specifier, packages })).toContain('server-agent-runtime');
  }
 });
 it('allows only named timezone helpers through server calendar composition', () => {
  const edge = { from: 'apps/server/src/composition/local-calendar.ts', to: 'node_modules/@jini-ai/daemon', specifier: '@jini-ai/daemon', packages };
  expect(edgeViolations({ ...edge, names: ['partsInTimezone', 'localDayStart'] })).toEqual([]);
  expect(edgeViolations({ ...edge, names: ['*'] })).toContain('server-agent-runtime');
  expect(edgeViolations({ ...edge, names: ['partsInTimezone', 'createRoutineService'] })).toContain('server-agent-runtime');
 });
 it('allows only the routine service and store through server scheduler composition', () => {
  const edge = { from: 'apps/server/src/composition/routines.ts', to: 'node_modules/@jini-ai/daemon', packages };
  expect(edgeViolations({ ...edge, specifier: '@jini-ai/daemon', names: ['RoutineService', 'createRoutineCommands'] })).toEqual([]);
  expect(edgeViolations({ ...edge, specifier: '@jini-ai/daemon/routines/sqlite' })).toEqual([]);
  expect(edgeViolations({ ...edge, specifier: '@jini-ai/daemon', names: ['*'] })).toContain('server-agent-runtime');
  expect(edgeViolations({ ...edge, specifier: '@jini-ai/daemon', names: ['RoutineService', 'createDaemonHost'] })).toContain('server-agent-runtime');
  expect(edgeViolations({ ...edge, from: 'apps/server/src/runs.ts', specifier: '@jini-ai/daemon/routines/sqlite' })).toContain('server-agent-runtime');
 });
 it('relocation changes one glob and leaves consumer spelling/graph unchanged', async () => {
  const root = mkdtempSync(join(tmpdir(),'om-relocate-'));
  try {
   for (const folder of ['features/sample','apps/consumer/src/composition']) mkdirSync(join(root,folder), { recursive: true });
   writeFileSync(join(root,'pnpm-workspace.yaml'),'packages:\n  - features/*\n  - apps/*\n');
   writeFileSync(join(root,'features/sample/package.json'),JSON.stringify({ name: '@open-marketing/sample', om: { kind: 'feature' }, exports: { '.': { types: './index.ts' } } }));
   writeFileSync(join(root,'features/sample/index.ts'),'export const sample = 1;');
   writeFileSync(join(root,'apps/consumer/package.json'),JSON.stringify({ name: '@open-marketing/consumer', om: { kind: 'app', composition: 'src/composition/index.ts' }, dependencies: { '@open-marketing/sample': 'workspace:*' } }));
   writeFileSync(join(root,'apps/consumer/src/composition/index.ts'),'import { sample } from "@open-marketing/sample"; export { sample };');
   expect((await checkBoundaries({ root })).failures).toEqual([]);
   expect(consumerTypecheck({ root })).toEqual([]);
   const { renameSync } = await import('node:fs'); renameSync(join(root,'features'),join(root,'modules'));
   writeFileSync(join(root,'pnpm-workspace.yaml'),'packages:\n  - modules/*\n  - apps/*\n');
   expect((await checkBoundaries({ root })).failures).toEqual([]);
   expect(consumerTypecheck({ root })).toEqual([]);
  } finally { rmSync(root,{ recursive: true, force: true }); }
 });
});
/** Recreate workspace links from manifest discovery, as a fresh pnpm install does after relocation. */
function consumerTypecheck(required: { root: string }) {
 const folder = join(required.root,'apps/consumer/node_modules/@open-marketing');
 rmSync(folder,{ recursive: true, force: true }); mkdirSync(folder,{ recursive: true });
 const feature = workspacePackages({ root: required.root }).find(pkg => pkg.om?.kind === 'feature');
 symlinkSync(feature.absolute,join(folder,feature.name.split('/')[1]),'dir');
 const program = ts.createProgram([join(required.root,'apps/consumer/src/composition/index.ts')],{ strict: true, noEmit: true, skipLibCheck: true, module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext });
 return ts.getPreEmitDiagnostics(program);
}
it('rejects shared packages importing features or apps while allowing shared imports', async () => {
 const root = mkdtempSync(join(tmpdir(), 'om-shared-uphill-'));
 const manifests = [
  { path: 'packages/om-clock', name: 'om-clock', kind: 'shared' },
  { path: 'packages/om-db', name: 'om-db', kind: 'shared' },
  { path: 'features/sample', name: 'sample', kind: 'feature' },
  { path: 'apps/consumer', name: 'consumer', kind: 'app', composition: 'src/composition/index.ts' },
 ];
 try {
  writeFileSync(join(root, 'pnpm-workspace.yaml'), 'packages:\n  - packages/*\n  - features/*\n  - apps/*\n');
  for (const { path, name, kind, composition } of manifests) {
   mkdirSync(join(root, path), { recursive: true });
   writeFileSync(join(root, path, 'package.json'), JSON.stringify({
    name: '@open-marketing/' + name, om: { kind, composition }, exports: { '.': { types: './index.ts' } },
   }));
  }
  mkdirSync(join(root, 'apps/consumer/src/composition'), { recursive: true });
  writeFileSync(join(root, 'apps/consumer/src/composition/index.ts'), 'export {};');
  writeFileSync(join(root, 'apps/consumer/index.ts'), 'export type App = string;');
  writeFileSync(join(root, 'features/sample/index.ts'), 'export const sample = 1;');
  writeFileSync(join(root, 'packages/om-clock/index.ts'), 'export { sample } from "@open-marketing/sample";');
  writeFileSync(join(root, 'packages/om-db/index.ts'), [
   'import type { App } from "../../apps/consumer/index.js";',
   'export type Value = App;',
   'export { sample } from "@open-marketing/om-clock";',
  ].join('\n'));
  const { failures } = await checkBoundaries({ root });
  expect(failures.sort()).toEqual([
   'packages/om-clock/index.ts -> @open-marketing/sample: shared-uphill',
   'packages/om-db/index.ts -> ../../apps/consumer/index.js: shared-uphill',
  ]);
 } finally { rmSync(root, { recursive: true, force: true }); }
});
/** Real temporary files prove full graph collection; unchanged/type-only source is not reduced to touched files. */
it('dependency-cruiser and original-source graph reject a real type-only cycle', async () => {
 const root = mkdtempSync(join(tmpdir(),'om-cycle-'));
 try {
  mkdirSync(join(root,'packages/sample'),{ recursive: true });
  writeFileSync(join(root,'pnpm-workspace.yaml'),'packages:\n  - packages/*\n');
  writeFileSync(join(root,'packages/sample/package.json'),JSON.stringify({ name: '@sample/core' }));
  writeFileSync(join(root,'packages/sample/a.ts'),'import type { B } from "./b.js"; export type A = { b: B };');
  writeFileSync(join(root,'packages/sample/b.ts'),'import type { C } from "./unchanged.js"; export type B = { c: C };');
  writeFileSync(join(root,'packages/sample/unchanged.ts'),'import type { A } from "./a.js"; export type C = { a: A };');
  const result = await checkBoundaries({ root });
  expect(result.failures.some(failure => failure.includes('cycle:'))).toBe(true);
  expect(result.failures.some(failure => failure.includes('dependency-cruiser'))).toBe(true);
 } finally { rmSync(root,{ recursive: true, force: true }); }
});
it.each(['file:../Jini','link:../Tovu','workspace:*'])('sibling declaration %s fails', async version => {
 const root = mkdtempSync(join(tmpdir(),'om-sibling-'));
 try {
  mkdirSync(join(root,'packages/sample'),{ recursive: true });
  writeFileSync(join(root,'pnpm-workspace.yaml'),'packages:\n  - packages/*\n');
  writeFileSync(join(root,'packages/sample/package.json'),JSON.stringify({ name: '@sample/core', dependencies: { '@jini-ai/private-source': version } }));
  writeFileSync(join(root,'packages/sample/index.ts'),'export const inert = 1;');
  expect((await checkBoundaries({ root })).failures.length).toBeGreaterThan(0);
 } finally { rmSync(root,{ recursive: true, force: true }); }
});
it('configured alias and type-only relative feature access fail the real checker', async () => {
 const root = mkdtempSync(join(tmpdir(),'om-alias-'));
 try {
  for (const folder of ['features/sample','apps/consumer/src/composition']) mkdirSync(join(root,folder),{ recursive: true });
  writeFileSync(join(root,'pnpm-workspace.yaml'),'packages:\n  - features/*\n  - apps/*\n');
  writeFileSync(join(root,'features/sample/package.json'),JSON.stringify({ name: '@open-marketing/sample', om: { kind: 'feature' }, exports: { '.': { types: './index.ts' } } }));
  writeFileSync(join(root,'features/sample/index.ts'),'export interface Sample { value: number }');
  writeFileSync(join(root,'apps/consumer/package.json'),JSON.stringify({ name: '@open-marketing/consumer', om: { kind: 'app', composition: 'src/composition/index.ts' } }));
  writeFileSync(join(root,'apps/consumer/tsconfig.json'),JSON.stringify({ compilerOptions: { baseUrl: '../..', paths: { '@alias/*': ['features/*/index.ts'] } } }));
  writeFileSync(join(root,'apps/consumer/src/composition/index.ts'),'import type { Sample } from "@alias/sample"; export type Value = Sample;');
  expect((await checkBoundaries({ root })).failures.some(failure => failure.includes('feature-public-name'))).toBe(true);
 } finally { rmSync(root,{ recursive: true, force: true }); }
});

it('ratchets direct Studio writes and rejects unknown routes even when the total stays fixed', () => {
 const file = 'apps/studio/src/shared/api/http.ts';
 const source = "request({ method: 'POST', path: '/api/business' }); request({ method: 'GET', path: '/api/read' });";
 const occurrences = studioWriteOccurrences({ file, source });
 const baseline = { 'POST /api/business': 1 };
 expect(checkStudioWriteBaseline({ occurrences, baseline })).toEqual([]);
 expect(checkStudioWriteBaseline({ occurrences: [...occurrences, ...occurrences], baseline })).toHaveLength(1);
 expect(checkStudioWriteBaseline({ occurrences: studioWriteOccurrences({ file, source: source.replace('business', 'different') }), baseline })).toHaveLength(2);
 expect(checkStudioWriteBaseline({ occurrences: studioWriteOccurrences({ file, source: "request({ method: verb, path: '/api/business' })" }), baseline: {} })).toEqual([expect.stringContaining('unresolved')]);
 expect(checkStudioWriteBaseline({ occurrences: [], baseline })).toEqual([expect.stringContaining('Stale')]);
 expect(checkStudioWriteBaseline({ occurrences: [], baseline: {} })).toEqual([]);
});

it('allows the shared diagnostics client transport only while it is pinned to GET', () => {
 const file = 'apps/studio/src/shared/api/http.ts';
 const source = `function createHttpStudioApi() { return { diagnostics: createObservabilityClient({ baseUrl,
   fetch: (url, init) => dependencies.fetch(url, { ...init, method: 'GET', credentials: 'same-origin', redirect: 'error' }) }) }; }`;
 const flagged = [expect.objectContaining({ key: 'fetch ' + file + ' url' })];
 expect(studioWriteOccurrences({ file, source })).toEqual([]);
 expect(studioWriteOccurrences({ file, source: source.replace("method: 'GET', ", '') })).toEqual(flagged);
 expect(studioWriteOccurrences({ file, source: source.replace("...init, method: 'GET'", "method: 'GET', ...init") })).toEqual(flagged);
 expect(studioWriteOccurrences({ file, source: source.replace('diagnostics:', 'other:') })).toEqual(flagged);
});

it('keeps credential clears visible and reports direct Studio fetch calls', () => {
 const file = 'apps/studio/src/shared/api/http.ts';
 const source = "addonWrite({ path: '/api/addons/v1/integrations/plugin-secret' });";
 expect(studioWriteOccurrences({ file, source })).toEqual([{ key: 'POST /api/addons/v1/integrations/plugin-secret [values=null]', location: file + ':1' }]);
 expect(studioWriteOccurrences({ file: 'apps/studio/src/example.ts', source: "window.fetch('/new')" })).toHaveLength(1);
});

it('rejects business READ_POST, raw tool ingress and indirect fetch', () => {
 const file = 'apps/studio/src/shared/api/http.ts';
 const source = `request({ method: 'READ_POST', path: '/api/business' });
   request({ method: 'POST', path: '/api/tools/call' });`;
 expect(studioWriteOccurrences({ file, source }).map(row => row.key)).toEqual(['POST /api/business', 'POST /api/tools/call']);
 const indirect = `const method = 'fe' + 'tch'; const send = window[method];
   send('/api/business', { method: 'POST' });
   window['fetch']('/api/tools/call', { method: 'POST' });`;
 expect(studioWriteOccurrences({ file: 'apps/studio/src/example.ts', source: indirect })).toHaveLength(2);
});

it('allows the Office page read only from officeCommand, and only once', () => {
 const file = 'apps/studio/src/shared/api/http.ts';
 const source = `function createHttpStudioApi() { const api = { async officeCommand({ name, input }) {
   return request({ method: 'READ_POST', path: '/api/addons/v1/office-command', body: { name, input } });
 } }; return api; }`;
 const flagged = [expect.objectContaining({ key: 'POST /api/addons/v1/office-command' })];
 expect(studioWriteOccurrences({ file, source })).toEqual([]);
 expect(studioWriteOccurrences({ file, source: source.repeat(2) })).toEqual(flagged);
 expect(studioWriteOccurrences({ file, source: source.replace('async officeCommand', 'async saveDeck') })).toEqual(flagged);
});

it('allows exact tool transport once and rejects increases over the PR base', () => {
 const file = 'apps/studio/src/shared/api/http.ts';
 const source = `function createHttpStudioApi() { const api = { async tool(input) {
   return request({ method: 'READ_POST', path: '/api/tools/call', body: call.value });
 } }; return api; }`;
 expect(studioWriteOccurrences({ file, source })).toEqual([]);
 expect(studioWriteOccurrences({ file, source: source.repeat(2) })).toHaveLength(1);
 const misplacedIngress = `function createHttpStudioApi() { const api = { send() {
   return request({ method: 'POST', path: '/api/runs' });
 } }; return api; }`;
 expect(studioWriteOccurrences({ file, source: misplacedIngress })).toEqual([expect.objectContaining({ key: 'POST /api/runs' })]);
 const occurrences = [{ key: 'POST /api/business', location: file + ':1' }];
 const baseline = { 'POST /api/business': 1 };
 expect(checkStudioWriteBaseline({ occurrences, baseline, base: {} })).toEqual([expect.stringContaining('PR base')]);
 expect(checkStudioWriteBaseline({ occurrences, baseline, base: { 'POST /api/business': 2 } })).toEqual([]);
});

it('admits one exact Studio diagnostic callback and flags copies, raw fetches and stale baseline entries', () => {
 const file = 'apps/studio/src/shared/api/http.ts';
 const call = "return request({ method: 'POST', path: '/api/dev/events' });";
 const source = `const api = { captureEvent() { ${call} } };`;
 expect(studioWriteOccurrences({ file, source })).toEqual([]);
 expect(studioWriteOccurrences({ file, source: source.repeat(2) })).toHaveLength(1);
 expect(studioWriteOccurrences({ file, source: source.replace('/events', '/other') })).toHaveLength(1);
 expect(studioWriteOccurrences({ file, source: "window.fetch('/api/dev/events', { method: 'POST' })" })).toHaveLength(1);
 expect(checkStudioWriteBaseline({ occurrences: [], baseline: { 'POST /api/dev/events': 1 } })).toEqual([expect.stringContaining('Stale')]);
});

it.each([
 ['apps/studio/src/composition/adapters/browser.ts', 'browserFrontendRequest', String.raw`input.init.method !== 'POST' || !/^\/api\/frontend-sessions\/[A-Za-z0-9_-]{1,256}\/responses$/.test(input.url)`, 'required.fetch(input.url'],
 ['apps/studio/src/widgets/om-chat/dock-transcript.hooks.ts', 'postMcpUiAnswer', "input !== mcpUiAnswerPath || init?.method !== 'POST'", 'window.fetch(mcpUiAnswerPath'],
])('admits only the pinned frontend answer call in %s', (file, caller, guard, call) => {
 const source = `const mcpUiAnswerPath = '/api/frontend-sessions/mcp-ui/tool-calls'; function ${caller}() {
   if (${guard}) throw new Error('Invalid route');
   return ${call}, { method: 'POST', credentials: 'same-origin', redirect: 'error' }); }`;
 expect(studioWriteOccurrences({ file, source })).toEqual([]);
 expect(studioWriteOccurrences({ file, source: source.replace("method: 'POST'", "method: verb") })).toHaveLength(1);
 expect(studioWriteOccurrences({ file, source: source.replace(caller, 'nearMiss') })).toHaveLength(1);
 expect(studioWriteOccurrences({ file, source: source + source })).toHaveLength(1);
});

it.each([
 ['plugin-secret', 'values', 'pluginSecretSaveSchema', '@open-marketing/contracts'],
 ['oauth/client', 'client', 'oauthClientSetSchema', './validation.js'],
])('exempts only the schema-bound %s save', (path, field, schema, module) => {
 const file = 'apps/studio/src/shared/api/http.ts';
 const route = '/api/addons/v1/integrations/' + path;
 const source = `import { ${schema} } from '${module}'; addonWrite({ ...input, path: '${route}', inputSchema: ${schema} });`;
 expect(studioWriteOccurrences({ file, source })).toEqual([]);
 expect(studioWriteOccurrences({ file, source: source.replace('...input, ', '').replace(' });', ', ...input });') })).toEqual([
  expect.objectContaining({ key: 'unresolved Studio request path' }),
 ]);
 for (const unsafe of [source.replace('inputSchema: ' + schema, 'inputSchema: nullable'), `request({ method: 'POST', path: '${route}', body: { ${field}: null } });`]) {
  expect(studioWriteOccurrences({ file, source: unsafe })).toEqual([expect.objectContaining({ key: 'POST ' + route + ' [' + field + '=null]' })]);
 }
});

it('recognizes only the matching Studio connector tool routes', () => {
 const file = 'apps/studio/src/shared/api/http.ts';
 const source = `
   function requestConnectorTool({ name, input, common }) {
     switch (name) {
       case 'om_connectors_list': return request({ ...common, path: '/api/connectors/installed', method: 'GET' });
       case 'connect_connector': return request({ ...common, path: '/api/connectors/connect', method: 'POST', body: input });
       case 'om_connector_disconnect': return request({ ...common, path: '/api/connectors/disconnect', method: 'POST', body: input });
     }
   }
 `;
 expect(studioWriteOccurrences({ file, source })).toEqual([]);
 const wrongTool = source.replace("'connect_connector'", "'unrelated_tool'");
 expect(studioWriteOccurrences({ file, source: wrongTool })).toEqual([
   expect.objectContaining({ key: 'POST /api/connectors/connect' }),
 ]);
});
