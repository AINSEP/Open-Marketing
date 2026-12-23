import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const src = fileURLToPath(new URL('../src', import.meta.url));
/** Jini's plugin screens use the package sheets and set some of their variables. */
const pluginUis = fileURLToPath(new URL('../node_modules/@jini-ai/agent-plugins', import.meta.url));
const imports = /(?:@import\s+|\bimport(?:\s*\(\s*|\s+(?:[\w$]+\s+from\s+)?))["']([^"'?]+\.css)(?:\?[\w&=]+)?["']/g;

function filesUnder({ dir, ending }: { dir: string; ending: RegExp }): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : filesUnder({ dir: path, ending });
        return ending.test(entry.name) ? [path] : [];
    });
}

function read({ path }: { path: string }): string {
    return readFileSync(path, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
}

function cssImportedBy({ path }: { path: string }): string[] {
    const own = createRequire(path);
    return [...read({ path }).matchAll(imports)].flatMap(([, spec = '']) => {
        if (spec.startsWith('.')) return [resolve(dirname(path), spec)];
        return spec.startsWith('@jini-ai/') ? [own.resolve(spec)] : [];
    });
}

/** Every stylesheet Studio's own source reaches, following `@import`. */
function loadedStylesheets(): string[] {
    const queue = filesUnder({ dir: src, ending: /\.(css|tsx?)$/ });
    const seen = new Set(queue);
    for (const path of queue) {
        for (const found of cssImportedBy({ path })) {
            if (!seen.has(found)) queue.push(found);
            seen.add(found);
        }
    }
    return queue.filter((path) => path.endsWith('.css'));
}

/** The arguments of each outermost `var(...)` in a value. */
function varCalls({ value }: { value: string }): string[] {
    const calls: string[] = [];
    let from = value.indexOf('var(');
    while (from >= 0) {
        const end = closingParen({ value, start: from + 4 });
        calls.push(value.slice(from + 4, end));
        from = value.indexOf('var(', end);
    }
    return calls;
}

function closingParen({ value, start }: { value: string; start: number }): number {
    let open = 1;
    let at = start;
    for (; at < value.length && open > 0; at += 1) {
        if (value[at] === '(') open += 1;
        if (value[at] === ')') open -= 1;
    }
    return at - 1;
}

/** Jini variables a value needs and cannot get, following `var(--a, var(--b))` chains. */
function missingIn({ value, defined }: { value: string; defined: Set<string> }): string[] {
    return varCalls({ value }).flatMap((call) => {
        const comma = call.indexOf(',');
        const name = (comma < 0 ? call : call.slice(0, comma)).trim();
        // `--jini-theme-*` are Jini's optional theme hooks: unset on purpose.
        if (defined.has(name) || name.startsWith('--jini-theme-')) return [];
        if (comma >= 0) return missingIn({ value: call.slice(comma + 1), defined });
        return name.startsWith('--jini-') ? [name] : [];
    });
}

/** Whether a component sets the variable from script: its own package or a plugin screen names it. */
function setFromScript({ stylesheet, name }: { stylesheet: string; name: string }): boolean {
    const own = /^.*?@jini-ai[\\/][^\\/]+/.exec(stylesheet)![0];
    return [own, pluginUis].some((root) => filesUnder({ dir: root, ending: /\.(m?js|tsx?)$/ })
        .some((path) => readFileSync(path, 'utf8').includes(name)));
}

it('defines every Jini variable that a loaded stylesheet reads without a fallback', () => {
    const sheets = loadedStylesheets();
    const defined = new Set(sheets.flatMap((path) => read({ path }).match(/--jini-[\w-]+(?=\s*:)/g) ?? []));
    const jini = sheets.filter((path) => path.includes(`@jini-ai${sep}`));
    const missing = jini.flatMap((path) => [...new Set(missingIn({ value: read({ path }), defined }))]
        .filter((name) => !setFromScript({ stylesheet: path, name }))
        .map((name) => `${name} in ${path.split(`@jini-ai${sep}`).pop()}`));

    expect(jini.length).toBeGreaterThan(5);
    expect(missing).toEqual([]);
});
