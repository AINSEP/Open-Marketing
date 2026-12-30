import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { diagnosticExportRoutes, localAccessPath, voiceAvailabilityPath, voiceTranscribePath, workspaceLanguagePath } from '@open-marketing/contracts';
import fg from 'fast-glob';
import ts from 'typescript';
import { sandboxProxyPath } from '../src/inbound/sandbox-proxy.js';
import { browserRoutes } from '../src/composition/browser.js';
import { addonRoutes } from '../src/inbound/addons.js';
import { frontendRouteKeys } from '../src/inbound/frontend.js';
import { integrationRoutes } from '../src/inbound/integrations.js';
import { mediaActions } from '../src/inbound/media.js';
import { providerRoutes } from '../src/inbound/provider-settings.js';
import { budgetAlertRoutes } from '../src/inbound/budget-alerts.js';
import { publicRouteKeys } from '../src/inbound/public.js';
import { destructiveRoutes, routeDispositions, routeVariants } from '../src/inbound/route-parity.js';
import { oauthCallbackPath } from '../src/integration-oauth-contracts.js';
import { modelProtocols } from '../src/model-protocols.js';
import type { OmToolDefinition } from '../src/om-tool-types.js';

const baseline = JSON.parse(readFileSync(new URL('../../../development/parity-baseline.json', import.meta.url), 'utf8')) as Record<string, number>;
const modelKeys = Object.values(modelProtocols).map(protocol => 'POST /api/agent/v1/model/:providerId' + protocol.inboundSuffix.replace('{model}', ':model'));
type RouteSource = { file: string; source?: string; constants?: Readonly<Record<string, string>>; map?: string };
const sourceFiles: RouteSource[] = [
    { file: 'composition/local-auth.ts' }, { file: 'inbound/chart-assets.ts' }, { file: 'inbound/calendar-page.ts' }, { file: 'inbound/office-page.ts' }, { file: 'inbound/scheduler-page.ts' },
    { file: 'inbound/public.ts' }, { file: 'inbound/observability.ts' },
    { file: 'inbound/voice.ts', constants: { voiceAvailabilityPath, voiceTranscribePath } },
    { file: 'inbound/messaging-webhooks.ts' }, { file: 'inbound/om.ts' },
    { file: 'inbound/frontend.ts', constants: Object.fromEntries(frontendRouteKeys.map((route, index) => ['frontendRouteKeys[' + index + ']', route])) },
    { file: 'inbound/sandbox-proxy.ts', constants: { sandboxProxyPath } },
    { file: 'inbound/connectors.ts', map: 'connectorRoutes' },
    { file: 'inbound/addons.ts', constants: qualifiedRoutes({ name: 'addonRoutes', routes: addonRoutes }) },
    { file: 'inbound/integrations.ts', constants: qualifiedRoutes({ name: 'integrationRoutes', routes: integrationRoutes }) },
    { file: 'inbound/provider-settings.ts', constants: qualifiedRoutes({ name: 'providerRoutes', routes: providerRoutes }) },
    { file: 'inbound/diagnostic-export.ts', constants: qualifiedRoutes({ name: 'diagnosticExportRoutes', routes: diagnosticExportRoutes }) },
    { file: 'inbound/budget-alerts.ts', constants: qualifiedRoutes({ name: 'budgetAlertRoutes', routes: budgetAlertRoutes }) },
    { file: 'inbound/media.ts', constants: qualifiedRoutes({ name: 'mediaActions', routes: mediaActions, prefix: '/api/media/:id/' }) },
];

function qualifiedRoutes({ name, routes, prefix }: { name: string; routes: Readonly<Record<string, string>>; prefix?: string }): Record<string, string> {
    return Object.fromEntries(Object.entries(routes).map(([key, route]) => [name + '.' + key, prefix ? route.replace(' ', ' ' + prefix) : route]));
}

function routeValue({ node, constants }: { node: ts.Node; constants: Readonly<Record<string, string>> }): string {
    if (ts.isStringLiteralLike(node)) return node.text;
    if (ts.isComputedPropertyName(node)) return routeValue({ node: node.expression, constants });
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken)
        return routeValue({ node: node.left, constants }) + routeValue({ node: node.right, constants });
    const value = constants[node.getText()];
    if (value === undefined) throw new Error('Unresolved route: ' + node.getText());
    return value;
}

function routeEntries({ node, map }: { node: ts.Node; map?: string }): ts.Node[] {
    if (ts.isSwitchStatement(node) && /^(required|input)\.request\.method \+/.test(node.expression.getText()))
        return node.caseBlock.clauses.filter(ts.isCaseClause).map(clause => clause.expression);
    if (ts.isVariableDeclaration(node) && node.name.getText() === map && node.initializer && ts.isObjectLiteralExpression(node.initializer))
        return node.initializer.properties.map(property => property.name ?? property);
    if (!ts.isCallExpression(node) || node.expression.getText() !== 'matchesRoute') return [];
    const input = node.arguments[0];
    const route = input && ts.isObjectLiteralExpression(input) && input.properties.filter(ts.isPropertyAssignment).find(prop => prop.name.getText() === 'route');
    if (!route) throw new Error('Missing route in ' + node.getText());
    return [route.initializer];
}

function dispatchedRoutes({ file, source, constants = {}, map }: RouteSource): string[] {
    const ast = ts.createSourceFile(file, source ?? readFileSync(new URL('../src/' + file, import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true);
    const keys: string[] = [];
    function visit(node: ts.Node): void { // TypeScript visitor ABI
        for (const entry of routeEntries({ node, map })) keys.push(routeValue({ node: entry, constants }));
        const direct = directRoute({ node });
        if (direct) keys.push(direct);
        ts.forEachChild(node, visit);
    }
    visit(ast);
    return keys;
}

function comparedLiteral({ node, property }: { node: ts.Expression; property: 'method' | 'path' }): string | undefined {
    if (!ts.isBinaryExpression(node) || node.operatorToken.kind !== ts.SyntaxKind.EqualsEqualsEqualsToken) return;
    const name = node.left.getText();
    if (/^(required|input|request)\b/.test(name) && name.endsWith('.' + property) && ts.isStringLiteralLike(node.right)) return node.right.text;
}

function directRoute({ node }: { node: ts.Node }): string | undefined {
    if (!ts.isBinaryExpression(node) || node.operatorToken.kind !== ts.SyntaxKind.AmpersandAmpersandToken) return;
    const sides = [node.left, node.right];
    const method = sides.map(side => comparedLiteral({ node: side, property: 'method' })).find(Boolean);
    const path = sides.map(side => comparedLiteral({ node: side, property: 'path' })).find(Boolean);
    if (method && path?.startsWith('/')) return method + ' ' + path;
}

export function mountedRouteVariants({ ownerSource, browserSource, bootSource }: { ownerSource?: string; browserSource?: string; bootSource?: string } = {}): string[] {
    const sources = [...sourceFiles,
        { file: 'inbound/owner.ts', source: ownerSource, constants: { workspaceLanguagePath } },
        { file: 'composition/index.ts', source: bootSource, constants: { oauthCallbackPath, localAccessPath } },
        { file: 'composition/browser.ts', source: browserSource, map: 'routes', constants: qualifiedRoutes({ name: 'browserRoutes', routes: browserRoutes }) },
    ];
    return [...sources.flatMap(dispatchedRoutes), ...modelKeys, ...publicRouteKeys, 'GET /api/connectors/grants', 'POST /api/connectors/grants', 'GET /api/connectors/oauth/start/:id', 'GET /api/connectors/oauth/callback/:id']
        .flatMap(route => routeVariants[route]?.map(variant => route + ' [' + variant + ']') ?? [route]);
}

export function parityFailures({ mounted, definitions, dispositions = routeDispositions, gaps = baseline, sensitive = destructiveRoutes }:
    { mounted: readonly string[]; definitions: readonly OmToolDefinition[]; dispositions?: typeof routeDispositions; gaps?: typeof baseline; sensitive?: ReadonlySet<string> }): string[] {
    const catalog = new Map(definitions.map(tool => [tool.name, tool]));
    const counts = new Map<string, number>();
    for (const route of mounted) counts.set(route, (counts.get(route) ?? 0) + 1);
    const failures = [...counts].flatMap(([route, count]) => {
        const disposition = dispositions.get(route);
        if (disposition) return routeFailure({ route, disposition, catalog, sensitive: sensitive.has(route) });
        return count <= (Object.hasOwn(gaps, route) ? gaps[route] : 0) && !sensitive.has(route) ? [] : ['Unclassified: ' + route];
    });
    const stale = [...dispositions.keys()].filter(route => !counts.has(route));
    for (const [route, count] of Object.entries(gaps)) {
        if (!Number.isSafeInteger(count) || count < 1 || (counts.get(route) ?? 0) < count || dispositions.has(route)) stale.push(route);
    }
    return [...failures, ...stale.map(route => 'Stale parity evidence: ' + route)];
}

function routeFailure({ route, disposition, catalog, sensitive }: { route: string; disposition: NonNullable<ReturnType<typeof routeDispositions.get>>;
    catalog: ReadonlyMap<string, OmToolDefinition>; sensitive: boolean }): string[] {
    if (disposition.kind !== 'tool') return sensitive ? ['Sensitive route exempted: ' + route] : [];
    const tool = catalog.get(disposition.name);
    if (!tool) return ['Unbound: ' + route + ' → ' + disposition.name];
    if (sensitive && !tool.effects.some(effect => effect === 'destructive' || effect === 'ad_spend'))
        return ['Sensitive operation lacks an effect binding: ' + route];
    return tool.parse({ input: disposition.input }).ok ? [] : ['Tool rejects translated input: ' + route + ' → ' + disposition.name];
}

type Source = { file: string; source: string };
type ToolReference = { name: string; location: string };
type FieldQuery = { node: ts.Node; fields: readonly string[]; checker: ts.TypeChecker; depth?: number };

function studioProgram({ root, sources }: { root: string; sources: readonly Source[] }): ts.Program {
    const options: ts.CompilerOptions = {
        target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
        jsx: ts.JsxEmit.ReactJSX, noEmit: true, strict: true, types: [],
        paths: { '@open-marketing/contracts': [resolve(root, 'packages/contracts/src/index.ts')] },
    };
    const host = ts.createCompilerHost(options);
    const originals = new Map(sources.map(({ file, source }) => [resolve(root, file), source]));
    const get = host.getSourceFile;
    const exists = host.fileExists;
    host.fileExists = file => originals.has(file) || exists(file);
    host.getSourceFile = (file, target, onError, fresh) => {
        const source = originals.get(file);
        return source === undefined ? get(file, target, onError, fresh) : ts.createSourceFile(file, source, target, true);
    };
    return ts.createProgram([...originals.keys()], options, host);
}

function typedNames({ type, fields, checker }: { type: ts.Type; fields: readonly string[]; checker: ts.TypeChecker }): string[] {
    if (type.isUnion()) return provenBranches({ branches: type.types.map(branch => typedNames({ type: branch, fields, checker })) });
    const [field, ...rest] = fields;
    if (!field) return type.isStringLiteral() ? [type.value] : [];
    const property = type.getProperty(field);
    return property ? typedNames({ type: checker.getTypeOfSymbol(property), fields: rest, checker }) : [];
}

function provenBranches({ branches }: { branches: string[][] }): string[] {
    return branches.every(branch => branch.length > 0) ? [...new Set(branches.flat())] : [];
}

function fieldNames({ node, fields, checker, depth = 0 }: FieldQuery): string[] {
    if (depth > 20) return [];
    const next = { fields, checker, depth: depth + 1 };
    if (ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node)) return fieldNames({ ...next, node: node.expression });
    if (!fields.length && ts.isStringLiteralLike(node)) return [node.text];
    if (ts.isConditionalExpression(node)) {
        return provenBranches({ branches: [node.whenTrue, node.whenFalse].map(branch => fieldNames({ ...next, node: branch })) });
    }
    if (ts.isObjectLiteralExpression(node) && fields.length) return objectFieldNames({ ...next, node });
    const initializer = ts.isIdentifier(node) ? declaredValue({ node, checker }) : undefined;
    const names = initializer ? fieldNames({ ...next, node: initializer }) : [];
    return names.length ? names : typedNames({ type: checker.getTypeAtLocation(node), fields, checker });
}

function declaredValue({ node, checker }: { node: ts.Identifier; checker: ts.TypeChecker }): ts.Expression | undefined {
    const symbol = checker.getSymbolAtLocation(node);
    if (!symbol) return;
    const resolved = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
    const declaration = resolved.valueDeclaration;
    if (declaration && ts.isVariableDeclaration(declaration) && ts.isVariableDeclarationList(declaration.parent)
        && (declaration.parent.flags & ts.NodeFlags.Const)) return declaration.initializer;
}

function objectFieldNames({ node, fields, checker, depth }: FieldQuery & { node: ts.ObjectLiteralExpression }): string[] {
    const [field, ...rest] = fields;
    const prop = [...node.properties].reverse().find(item => mayDefineField({ prop: item, field, checker }));
    if (!prop) return [];
    if (ts.isSpreadAssignment(prop)) return fieldNames({ node: prop.expression, fields, checker, depth });
    const names = prop.name ? propertyNames({ node: prop.name, checker }) : [];
    if (names.length !== 1 || names[0] !== field) return [];
    if (ts.isPropertyAssignment(prop)) return fieldNames({ node: prop.initializer, fields: rest, checker, depth });
    return ts.isShorthandPropertyAssignment(prop) ? shorthandNames({ prop, fields: rest, checker, depth }) : [];
}

function mayDefineField({ prop, field, checker }: { prop: ts.ObjectLiteralElementLike; field: string; checker: ts.TypeChecker }): boolean {
    if (ts.isSpreadAssignment(prop)) return !definitelyOmits({ node: prop.expression, field, checker });
    if (!prop.name) return true;
    const names = propertyNames({ node: prop.name, checker });
    return names.length === 0 || names.includes(field);
}

function definitelyOmits({ node, field, checker }: { node: ts.Expression; field: string; checker: ts.TypeChecker }): boolean {
    const type = checker.getTypeAtLocation(node);
    const alternatives = type.isUnion() ? type.types : [type];
    return alternatives.every(branch => branch.flags & ts.TypeFlags.Object && !branch.getProperty(field)
        && !checker.getIndexInfoOfType(branch, ts.IndexKind.String));
}

function shorthandNames({ prop, fields, checker, depth }: Omit<FieldQuery, 'node'> & { prop: ts.ShorthandPropertyAssignment }): string[] {
    const value = checker.getShorthandAssignmentValueSymbol(prop)?.valueDeclaration;
    if (value && ts.isVariableDeclaration(value) && value.initializer) return fieldNames({ node: value.initializer, fields, checker, depth });
    return typedNames({ type: checker.getTypeAtLocation(prop.name), fields, checker });
}

function propertyNames({ node, checker }: { node: ts.PropertyName; checker: ts.TypeChecker }): string[] {
    if (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) return [node.text];
    return ts.isComputedPropertyName(node) ? fieldNames({ node: node.expression, fields: [], checker }) : [];
}

const adapter = 'apps/studio/src/shared/api/http.ts';
// These calls forward tool names supplied by their callers. Catalog dispatch checks the names at runtime.
const forwardedCalls: Readonly<Record<string, string>> = {
    // Jini supplies the tool name. The bridge restricts it to calendar_* before adding the OM prefix.
    'apps/studio/src/pages/calendar/model/calendar.ts': "operations.run({ ...context, name: 'om_' + name, input, schema: z.unknown(), target: required.runtime.ids.next({}) })",
    [adapter]: 'toolOperations.run({ ...input, api, runtime: required.runtime })',
    'apps/studio/src/composition/index.ts': 'api.tool!(input)',
    'apps/studio/src/widgets/om-chat/A2uiSurface.hooks.ts': 'required.props.api.tool({ call: call.data, runId: required.props.surface.runId, frontendSessionId: required.props.surface.frontendSessionId })',
    'apps/studio/src/shared/api/tool-operation.ts': 'api.tool?.({ call: attempt.call, signal, trace })',
    'apps/studio/src/shared/api/addon-operation.hooks.ts': 'operations.run({ ...required, ...input, signal: controller.signal })',
};

function callFields({ node, checker, file }: { node: ts.CallExpression; checker: ts.TypeChecker; file: string }): string[] {
    const forwarded = forwardedCalls[file];
    if (forwarded && node.getText() === forwarded) return [];
    const callee = ts.isNonNullExpression(node.expression) ? node.expression.expression : node.expression;
    if (file === adapter && callee.getText() === 'action') return ['name'];
    const member = calleeName({ node: callee, checker });
    if (member === 'tool') return ['call', 'name'];
    if (member === 'run' && operationWrapper({ node: callee, checker })) return ['name'];
    return [];
}

function calleeName({ node, checker }: { node: ts.Expression; checker: ts.TypeChecker }): string | undefined {
    if (ts.isPropertyAccessExpression(node)) return node.name.text;
    if (ts.isElementAccessExpression(node)) {
        const names = fieldNames({ node: node.argumentExpression, fields: [], checker });
        return names.length === 1 ? names[0] : undefined;
    }
    if (ts.isIdentifier(node)) {
        const value = declaredValue({ node, checker });
        if (value && (ts.isPropertyAccessExpression(value) || ts.isElementAccessExpression(value))) return calleeName({ node: value, checker });
    }
}

function operationWrapper({ node, checker }: { node: ts.Expression; checker: ts.TypeChecker }): boolean {
    if (!ts.isPropertyAccessExpression(node) && !ts.isElementAccessExpression(node)) return false;
    const receiver = checker.getTypeAtLocation(node.expression);
    const run = receiver.getProperty('run');
    return run?.declarations?.some(declaration => /\/(addon-operation\.hooks|types)\.ts$/.test(declaration.getSourceFile().fileName)
        && /StudioToolOperations|addon-operation\.hooks/.test(declaration.parent.getText() + declaration.getSourceFile().fileName)) ?? false;
}

function jsxActionNames({ node, checker }: { node: ts.JsxAttribute; checker: ts.TypeChecker }): string[] {
    const input = node.initializer && ts.isJsxExpression(node.initializer) ? node.initializer.expression : node.initializer;
    const names = input ? fieldNames({ node: input, checker, fields: [] }) : [];
    return names.length ? names.map(name => name === 'navigate' ? 'page.navigate' : name) : ['<unresolved>'];
}

function authoredNames({ node, checker, file }: { node: ts.Node; checker: ts.TypeChecker; file: string }): string[] {
    if (ts.isJsxAttribute(node) && node.name.getText() === 'data-action') return jsxActionNames({ node, checker });
    if (!ts.isCallExpression(node)) return [];
    const fields = callFields({ node, checker, file });
    if (!fields.length) return [];
    const input = node.arguments[0];
    const names = input ? fieldNames({ node: input, fields, checker }) : [];
    return names.length ? names : ['<unresolved>'];
}

export function studioToolReferences({ sources }: { sources?: readonly Source[] } = {}): ToolReference[] {
    const root = fileURLToPath(new URL('../../../', import.meta.url));
    const files = sources ?? fg.sync('apps/studio/src/**/*.{ts,tsx}', { cwd: root })
        .map(file => ({ file, source: readFileSync(resolve(root, file), 'utf8') }));
    const program = studioProgram({ root, sources: files });
    const checker = program.getTypeChecker();
    return files.flatMap(({ file }) => fileReferences({ ast: program.getSourceFile(resolve(root, file))!, checker, file }));
}

function fileReferences({ ast, checker, file }: { ast: ts.SourceFile; checker: ts.TypeChecker; file: string }): ToolReference[] {
    const references: ToolReference[] = [];
    function visit(node: ts.Node): void { // TypeScript visitor ABI
        for (const name of authoredNames({ node, checker, file })) {
            const line = ast.getLineAndCharacterOfPosition(node.getStart()).line + 1;
            references.push({ name, location: file + ':' + line });
        }
        ts.forEachChild(node, visit);
    }
    visit(ast);
    return references;
}
