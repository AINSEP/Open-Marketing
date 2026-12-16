/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { LeadsPage } from '../src/pages/leads/index.js';
import { fixture, unattributed } from './support/leads.js';

afterEach(cleanup);

it('searches the lead inbox and filters it by stage', async () => {
  const won = { ...unattributed, leadId: 'lead-won', source: { kind: 'manual' as const, ref: 'desk-2' }, stage: 'won' as const };
  const f = fixture({ items: [unattributed, won] });
  render(<LeadsPage api={f.api} runtime={f.host.runtime} />);
  await screen.findByLabelText('Stage for Form submission');
  const search = screen.getByRole('textbox', { name: 'Search' });
  fireEvent.change(search, { target: { value: 'form' } });
  expect(screen.getByLabelText('Stage for Form submission')).toBeDefined();
  expect(screen.queryByLabelText('Stage for Manual lead')).toBeNull();
  fireEvent.change(search, { target: { value: '' } });
  fireEvent.change(screen.getByRole('combobox', { name: 'Status' }), { target: { value: 'won' } });
  expect(screen.queryByLabelText('Stage for Form submission')).toBeNull();
  expect(screen.getByLabelText('Stage for Manual lead')).toBeDefined();
  fireEvent.change(search, { target: { value: 'no such lead' } });
  expect(screen.getByText('No matching results')).toBeDefined();
  expect(screen.queryByText('No leads yet.')).toBeNull();
});
