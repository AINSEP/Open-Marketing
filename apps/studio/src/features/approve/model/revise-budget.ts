import type { z } from 'zod';
import { campaignActivationName, capabilityCatalog, type campaignActivationInputSchema, type ConfirmationCard } from '@open-marketing/contracts';
import type { StudioApiPort, StudioRuntime } from '../../../shared/api/index.js';
import { prepareApproval } from './rules.js';

type Activation = z.infer<typeof campaignActivationInputSchema>;
type Revision = {
  api: StudioApiPort;
  runtime: StudioRuntime;
  card: ConfirmationCard;
  operations: NonNullable<StudioApiPort['toolOperations']>;
  selection: Activation & { budgetIncrease: NonNullable<Activation['budgetIncrease']> };
  minorUnits: number;
  retired: boolean;
  onRetired(): void;
};

async function retire({ card, runtime, api }: Revision): Promise<boolean> {
  const response = prepareApproval({ card, choice: 'cancel', now: runtime.clock.now({}) });
  if (!response.ok) return response.error.code === 'expired';
  return (await api.approve({ response: response.value })).ok;
}

/** Remember retirement even when the replacement request throws and the owner retries. */
export async function reviseBudget(required: Revision): Promise<boolean> {
  if (!required.retired) {
    if (!await retire(required)) return false;
    required.onRetired();
  }
  const { api, runtime, operations, selection, minorUnits, card } = required;
  const budget = selection.budgetIncrease;
  const input: Activation = { ...selection, budgetIncrease: { ...budget, spendCap: { ...budget.spendCap, minorUnits } } };
  const result = await operations.run({ api, runtime, name: campaignActivationName,
    target: card.operationId, input, schema: capabilityCatalog['campaign.activate-exact.v1'].output });
  return result.ok;
}
