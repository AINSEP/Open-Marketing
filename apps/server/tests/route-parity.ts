import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { workspaceLanguagePath } from '@open-marketing/contracts';
import fg from 'fast-glob';
import ts from 'typescript';
import { browserRoutes } from '../src/composition/browser.js';
import { addonRoutes } from '../src/inbound/addons.js';
import { frontendRouteKeys } from '../src/inbound/frontend.js';
import { integrationRoutes } from '../src/inbound/integrations.js';
import { mediaActions } from '../src/inbound/media.js';
import { providerRoutes } from '../src/inbound/provider-settings.js';
import { publicRouteKeys } from '../src/inbound/public.js';
import { destructiveRoutes, routeDispositions, routeVariants } from '../src/inbound/route-parity.js';
import { oauthCallbackPath } from '../src/integration-oauth-contracts.js';
import { modelProtocols } from '../src/model-protocols.js';
import type { OmToolDefinition } from '../src/om-tool-types.js';

const baseline = JSON.parse(readFileSync(new URL('../../../development/parity-baseline.json', import.meta.url), 'utf8')) as Record<string, string>;
const modelKeys = Object.values(modelProtocols).map(protocol => 'POST /api/agent/v1/model/:providerId' + protocol.inboundSuffix.replace('{model}', ':model'));
const outerKeys = ['GET /health', 'GET /bootstrap', 'GET /sandbox-proxy', 'GET /:studioAsset',
    'GET ' + oauthCallbackPath, 'POST /hooks/agent-plugins/:pluginId/:connectionId/:accountId',
    'GET /api/addons/v1/chart-providers', 'GET /api/addons/v1/chart-assets/:digest/:file',
    'POST /api/agent/v1/mcp', 'GET /api/agent/v1/runs/:id/operations/:operationId', 'GET /api/agent/v1/runs/:id/operations/:operationId/card',
    'GET /api/agent/v1/runs/:id/context', 'GET /api/agent/v1/runs/:id/context/documents/:assetId', 'POST /api/agent/v1/runs/:id/events'];
const ownerResourceKeys = ['GET /api/tools', 'POST /api/tools/call', 'GET /api/tools/describe/:id', 'GET /api/tools/operations/:id',
    'POST /api/runs/:id/surfaces', 'GET /api/runs/:id/events', 'POST /api/runs/:id/cancel',
    'GET /api/conversations/:id', 'DELETE /api/conversations/:id', 'POST /api/conversations/:id/rename'];

function ownerCase({ clause }: { clause: ts.CaseClause }): string {
    const expression = clause.expression;
    if (ts.isStringLiteral(expression)) return expression.text;
    if (ts.isBinaryExpression(expression) && expression.operatorToken.kind === ts.SyntaxKind.PlusToken
        && ts.isStringLiteral(expression.left) && expression.right.getText() === 'workspaceLanguagePath')
        return expression.left.text + workspaceLanguagePath;
    throw new Error('Unresolved owner case: ' + expression.getText());
}

export function mountedRouteVariants({ ownerSource = readFileSync(new URL('../src/inbound/owner.ts', import.meta.url), 'utf8') } = {}): string[] {
    const ast = ts.createSourceFile('owner.ts', ownerSource, ts.ScriptTarget.Latest, true);
    const keys: string[] = [];
    function visit(node: ts.Node): void { // TypeScript visitor ABI
        if (ts.isSwitchStatement(node) && node.expression.getText().startsWith('required.request.method +'))
            keys.push(...node.caseBlock.clauses.filter(ts.isCaseClause).map(clause => ownerCase({ clause })));
        ts.forEachChild(node, visit);
    }
    visit(ast);
    return [...keys.map(route => route.startsWith('GET campaigns') || route.includes(' safety/approvals')
        ? route.replace(' ', ' /api/').replace(/(campaigns|approvals)/, '$1/:id') : route),
        ...ownerResourceKeys, ...outerKeys, ...modelKeys, ...publicRouteKeys, ...frontendRouteKeys,
        ...[browserRoutes, addonRoutes, integrationRoutes, providerRoutes].flatMap(table => Object.values(table)),
        ...Object.values(mediaActions).map(action => action.replace(' ', ' /api/media/:id/'))]
        .flatMap(route => routeVariants[route]?.map(variant => route + ' [' + variant + ']') ?? [route]);
}

export function parityFailures({ mounted, definitions, dispositions = routeDispositions, gaps = baseline, sensitive = destructiveRoutes }:
    { mounted: readonly string[]; definitions: readonly OmToolDefinition[]; dispositions?: typeof routeDispositions; gaps?: typeof baseline; sensitive?: ReadonlySet<string> }): string[] {
    const catalog = new Map(definitions.map(tool => [tool.name, tool]));
    const failures = mounted.flatMap(route => {
        const disposition = dispositions.get(route);
        if (!disposition) return Object.hasOwn(gaps, route) ? [] : ['Unclassified: ' + route];
        if (disposition.kind === 'exempt' && sensitive.has(route)) return ['Sensitive route exempted: ' + route];
        if (disposition.kind !== 'tool') return [];
        const tool = catalog.get(disposition.name);
        if (!tool) return ['Unbound: ' + route + ' → ' + disposition.name];
        return sensitive.has(route) && !tool.effects.some(effect => effect === 'destructive' || effect === 'ad_spend')
            ? ['Sensitive operation lacks an effect binding: ' + route] : [];
    });
    const stale = [...dispositions.keys(), ...Object.keys(gaps)].filter(route => !mounted.includes(route) || (dispositions.has(route) && Object.hasOwn(gaps, route)));
    return [...failures, ...stale.map(route => 'Stale parity evidence: ' + route)];
}

function literalNames({ node }: { node: ts.Node | undefined }): string[] {
    if (!node) return [];
    if (ts.isStringLiteralLike(node)) return [node.text];
    if (ts.isJsxExpression(node)) return literalNames({ node: node.expression });
    return ts.isConditionalExpression(node) ? [node.whenTrue, node.whenFalse].flatMap(branch => literalNames({ node: branch })) : [];
}

export function studioToolReferences(): { name: string; location: string }[] {
    const root = fileURLToPath(new URL('../../../', import.meta.url));
    return fg.sync('apps/studio/src/**/*.{ts,tsx}', { cwd: root }).flatMap(file => {
        const source = readFileSync(new URL(file, new URL('../../../', import.meta.url)), 'utf8');
        const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
        const references: { name: string; location: string }[] = [];
        function visit(node: ts.Node): void { // TypeScript visitor ABI
            const names = authoredNames({ node, checkCalls: /\.tool\??\.?\(/.test(source) });
            const location = file + ':' + (ast.getLineAndCharacterOfPosition(node.getStart()).line + 1);
            references.push(...names.map(name => ({ name, location })));
            ts.forEachChild(node, visit);
        }
        visit(ast);
        return references;
    });
}

function authoredNames({ node, checkCalls }: { node: ts.Node; checkCalls: boolean }): string[] {
    if (ts.isJsxAttribute(node) && node.name.getText() === 'data-action')
        return literalNames({ node: node.initializer }).map(name => name === 'navigate' ? 'page.navigate' : name);
    if (!checkCalls || !ts.isPropertyAssignment(node) || node.name.getText() !== 'name' || !ts.isObjectLiteralExpression(node.parent)) return [];
    const parent = node.parent;
    if (!parent.properties.some(prop => ['operationId', 'input'].includes(prop.name?.getText() ?? ''))
        && !(ts.isCallExpression(parent.parent) && parent.parent.expression.getText() === 'read')) return [];
    return literalNames({ node: node.initializer });
}
