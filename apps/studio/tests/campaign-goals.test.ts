import { expect, it } from 'vitest';
import { editFields, updateInput } from '../src/widgets/workspace-canvas/ui/CampaignDetail.rules.js';
import { costFromRows } from '../src/widgets/workspace-canvas/ui/CampaignGoals.hooks.js';
import type { StudioRow } from '../src/shared/api/index.js';

const row: StudioRow = { id: '00000000-0000-4000-8000-000000000001', title: 'Spring', detail: '', status: 'Draft', objective: 'leads', localState: 'draft', revision: 0,
  offer: 'Starter kit', targetCostPerLead: { currency: 'USD', minorUnits: 1500 } };
const original = editFields({ row });
const patch = (change: Partial<typeof original>) => updateInput({ id: row.id, revision: 0, original, fields: { ...original, ...change } })?.patch;

it('writes only the changed offer or cost target and clears them with null', () => {
  expect(original).toMatchObject({ offer: 'Starter kit', targetAmount: '15', currency: 'USD' });
  expect(patch({ name: 'Summer' })).toEqual({ name: 'Summer' });
  expect(patch({ targetAmount: '12.5' })).toEqual({ targetCostPerLead: { currency: 'USD', minorUnits: 1250 } });
  expect(patch({ offer: '', targetAmount: '' })).toEqual({ offer: null, targetCostPerLead: null });
});

const campaign = { pluginId: 'fixture', accountId: 'a', vendorCampaignId: 'v1' };
const exact = { status: 'exact', numerator: '12000000', denominator: '1' } as const;

it('reports actual cost per lead only for one matching campaign with spend and leads', () => {
  const read = (cplMicros: Parameters<typeof costFromRows>[0]['results']['campaigns'][number]['cplMicros']) =>
    costFromRows({ results: { currency: 'USD', campaigns: [{ campaign, cplMicros }] }, accountId: 'a', references: ['v1'] });
  expect(read(exact)).toEqual({ amount: 12, currency: 'USD' });
  expect(read({ ...exact, numerator: '0' })).toBeNull();
  expect(costFromRows({ results: { currency: 'USD', campaigns: [{ campaign, cplMicros: exact }] }, accountId: 'other', references: ['v1'] })).toBeNull();
});
