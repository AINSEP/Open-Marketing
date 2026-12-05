import { expect, it } from 'vitest';
import { usageEvidenceKeys } from '../src/widgets/om-chat/usage-evidence.rules.js';

it('adds no second cost line when Jini already shows the reported cost and total', () => {
  expect(usageEvidenceKeys({ data: { costBasis: 'reported', complete: true } })).toBeNull();
});
it('still explains cost that is unknown, estimated or partial, without repeating the total', () => {
  expect(usageEvidenceKeys({ data: { costBasis: 'unavailable', complete: true } })).toEqual({ text: 'Cost unknown', partial: false });
  expect(usageEvidenceKeys({ data: { costBasis: 'reported', complete: false } })).toEqual({ text: '', partial: true });
  expect(usageEvidenceKeys({ data: { costBasis: 'estimated', complete: false } })?.partial).toBe(false);
});
