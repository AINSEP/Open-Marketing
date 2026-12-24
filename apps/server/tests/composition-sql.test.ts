import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it.each(['addons', 'campaigns', 'campaign-edit', 'ad-results', 'agent-plugin-backends'])(
    'keeps SQL statements out of the %s composition',
    name => {
        const source = readFileSync(new URL('../src/composition/' + name + '.ts', import.meta.url), 'utf8');
        expect(/\btext:\s*['"`](?:SELECT|INSERT|UPDATE|DELETE)\b/i.test(source)).toBe(false);
    },
);
