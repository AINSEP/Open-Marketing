import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { buildUiToolDefinitions } from '../src/ui-tools.js';

it('requires the assistant to account for all CSV rows and explain exclusions', () => {
    const chart = buildUiToolDefinitions({ runtime: null }).find(tool => tool.name === 'assistant_render_ui')!;
    const playbook = readFileSync(new URL('../../../content/agent-plugins/om-playbook/skills/om-playbook/SKILL.md', import.meta.url), 'utf8');
    const spreadsheet = playbook.split('## Analyse an attached spreadsheet')[1]!.split('\n## ')[0];
    for (const guidance of [chart.description, spreadsheet]) {
        expect(guidance).toContain('Use every source row');
        expect(guidance).toContain('repeated date and channel alone does not make a row a duplicate');
        expect(guidance).toContain('identify each excluded row, explain why, and state the effect on totals');
    }
});
