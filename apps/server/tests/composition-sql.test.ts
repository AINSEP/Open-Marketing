import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it.each(['addons', 'campaigns', 'campaign-edit', 'ad-results', 'agent-plugin-backends'])(
    'keeps SQL statements out of the %s composition',
    name => {
        const source = readFileSync(new URL('../src/composition/' + name + '.ts', import.meta.url), 'utf8');
        expect(/\btext:\s*['"`](?:SELECT|INSERT|UPDATE|DELETE)\b/i.test(source)).toBe(false);
    },
);

it.each(['browser-settings', 'bundled-addon-choices', 'database', 'local-access-settings', 'schedule-erasure', 'sqlite-trace', 'text-erasure'])(
    'keeps storage statements outside %s wiring',
    name => {
        const source = readFileSync(new URL('../src/composition/' + name + '.ts', import.meta.url), 'utf8');
        expect(/(?:\btext:\s*|\.(?:prepare|exec)\(\s*)['"`](?:SELECT|INSERT|UPDATE|DELETE|BEGIN|COMMIT|ROLLBACK)\b/i.test(source)).toBe(false);
    },
);
