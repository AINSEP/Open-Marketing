import { expect, it } from 'vitest';
import { argumentRows, moneyValue } from '../src/features/approve/model/argument-rows.js';

it('turns frozen arguments into labelled rows without dropping any of them', () => {
  const args = { tool: 'om_pdf_sign', input: { documentId: 'doc', page_number: 2 }, review: 'Sign it.', origin: 'https://example.test' };
  expect(argumentRows({ args }).map(row => [row.label, row.value])).toEqual([
    ['Document id', 'doc'], ['Page number', 2], ['Origin', 'https://example.test'], ['Review', 'Sign it.']]);
  expect(argumentRows({ args }, { shown: 'Sign it. · Plugin' }).map(row => row.label)).not.toContain('Review');
});

it('shows money only when the value holds nothing but an amount and a currency', () => {
  expect(moneyValue({ value: { minorUnits: 500, currency: 'USD' } })).toEqual({ minorUnits: 500, currency: 'USD' });
  expect(moneyValue({ value: { minorUnits: 500, currency: 'USD', daily: true } })).toBeUndefined();
});
