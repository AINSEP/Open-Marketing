/** `METHOD /route/:template` for one request, so no record id or query reaches a timing label.
 * Templates are the parity gate's inventory: a mounted route missing from it already fails CI. */
import { routeDispositions } from '../inbound/route-parity.js';

const assetTemplate = '/:studioAsset';

function pattern({ template }: { template: string }): RegExp {
    const source = template.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        .replace(/:path\b/g, '.+').replace(/:[A-Za-z]+/g, '[^/]+');
    return new RegExp('^' + source + '$');
}

const parameterCount = ({ template }: { template: string }): number => template.split(':').length - 1;

const templates = [...new Set([...routeDispositions.keys()].map(key => key.replace(/ \[.*\]$/, '')))]
    .map(key => { const [method = '', template = ''] = key.split(' ', 2); return { method, template, matcher: pattern({ template }) }; })
    .filter(route => route.template !== assetTemplate)
    .sort((left, right) => parameterCount(left) - parameterCount(right));

/** Every studio asset is one label; anything unknown is `unmatched`.
 * @example routeLabel({ method: 'GET', path: '/api/campaigns/abc' }) // 'GET /api/campaigns/:id' */
export function routeLabel({ method, path }: { method: string; path: string }): string {
    const found = templates.find(route => route.method === method && route.matcher.test(path));
    if (found) return method + ' ' + found.template;
    if (method === 'GET' && !path.startsWith('/api/')) return 'GET ' + assetTemplate;
    return (/^[A-Z]{3,7}$/.test(method) ? method : 'OTHER') + ' unmatched';
}
