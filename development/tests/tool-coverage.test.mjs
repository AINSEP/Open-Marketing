import { expect, it } from 'vitest';
import { toolCoverage } from '../e2e/tool-coverage/gate.mjs';

const snapshot = {
  catalog: [{ name: 'covered', available: true }, { name: 'old', available: true },
    { name: 'new', available: true }, { name: 'hidden', available: false }],
  tested: new Set(['covered']),
  capabilities: [{ surface: 'Studio', action: 'Invisible draft', tools: ['hidden'] },
    { surface: 'Playbook', action: 'Read things', tools: ['missing', 'covered'] }],
};

it('rejects a new executable tool without passing behavior evidence', () => {
  const result = toolCoverage({ ...snapshot, allowlist: { old: 'TODO-1' }, base: { old: 'TODO-1' } });
  expect(result.failures).toEqual(['Uncovered tool: new']);
  expect(result.gaps.map(({ action }) => action)).toEqual(['Invisible draft']);
});

it(' rejects new, undocumented and stale exceptions'.trim(), () => {
  const result = toolCoverage({ ...snapshot,
    allowlist: { old: 'TODO-1', new: '', covered: 'TODO-3', hidden: 'TODO-4' }, base: { old: 'TODO-1' } });
  expect(result.failures).toEqual(['Exception needs a todo: new', 'Allowlist grew: new',
    'Allowlist grew: covered', 'Remove stale exception: covered', 'Allowlist grew: hidden', 'Remove stale exception: hidden']);
});
