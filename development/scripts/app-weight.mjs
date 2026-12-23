import { appendFileSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

/** @typedef {{ name: string, bytes: number }} BuiltFile */
/** @typedef {{ measure: string, bytes: number, limit: number, over: boolean }} WeightRow */

/** Files the first page needs before anything shows: what index.html names, minus the /assets/ prefix.
 * @param {{ html: string }} required */
export function firstLoadNames({ html }) {
    return [...html.matchAll(/(?:src|href)="\/assets\/([^"]+\.(?:js|css))"/g)].map(match => match[1] ?? '');
}

/** Compare the built Studio with its limits. A limit without a measure, or the reverse, is an error, so
 * renaming one cannot silently switch the check off.
 * @param {{ files: readonly BuiltFile[], firstLoad: readonly string[], limits: Record<string, number> }} required
 * @returns {WeightRow[]} */
export function weighApp({ files, firstLoad, limits }) {
    const sizes = new Map(files.map(file => [file.name, file.bytes]));
    const missing = firstLoad.filter(name => !sizes.has(name));
    if (!firstLoad.length || missing.length) throw new Error(`First-load files not found: ${missing.join(', ') || 'none named'}`);
    const scripts = files.filter(file => file.name.endsWith('.js'));
    /** @type {Record<string, number>} */
    const measured = {
        firstLoadBytes: firstLoad.reduce((total, name) => total + (sizes.get(name) ?? 0), 0),
        largestScriptBytes: Math.max(...scripts.map(file => file.bytes)),
        allScriptBytes: scripts.reduce((total, file) => total + file.bytes, 0),
    };
    const unknown = Object.keys(limits).filter(name => !(name in measured));
    if (unknown.length) throw new Error(`Unknown limits: ${unknown.join(', ')}`);
    return Object.entries(measured).map(([measure, bytes]) => {
        const limit = limits[measure];
        if (typeof limit !== 'number') throw new Error(`No limit for ${measure}`);
        return { measure, bytes, limit, over: bytes > limit };
    });
}

/** @param {{ bytes: number }} required */
const megabytes = ({ bytes }) => `${(bytes / 1e6).toFixed(2)} MB`;

/** @param {{ rows: readonly WeightRow[] }} required */
export function weightTable({ rows }) {
    return ['| Studio download | Size | Limit | |', '|---|---|---|---|',
        ...rows.map(row => `| ${row.measure} | ${megabytes(row)} | ${megabytes({ bytes: row.limit })} | ${row.over ? 'OVER' : 'ok'} |`)].join('\n');
}

/** @param {{ dist: string }} required @returns {BuiltFile[]} */
function builtFiles({ dist }) {
    const assets = join(dist, 'assets');
    return readdirSync(assets).map(name => ({ name, bytes: statSync(join(assets, name)).size }));
}

/** @param {{ root: string, summary?: string }} required */
function main({ root, summary }) {
    const dist = join(root, 'apps/studio/dist');
    const { limits } = JSON.parse(readFileSync(join(root, 'development/app-weight-limits.json'), 'utf8'));
    const rows = weighApp({ files: builtFiles({ dist }), limits,
        firstLoad: firstLoadNames({ html: readFileSync(join(dist, 'index.html'), 'utf8') }) });
    const table = weightTable({ rows });
    console.log(table);
    if (summary) appendFileSync(summary, `${table}\n`);
    if (!rows.some(row => row.over)) return;
    console.error('Studio grew past a limit. Load the new code or text only when it is needed (development/COMMON.md 14). '
        + 'If the growth is justified, raise the limit in development/app-weight-limits.json and say why in the PR.');
    process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
    main({ root: process.cwd(), ...(process.env.GITHUB_STEP_SUMMARY ? { summary: process.env.GITHUB_STEP_SUMMARY } : {}) });
}
