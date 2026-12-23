/** @vitest-environment jsdom */
import { createElement } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { FormsSettings } from '../src/pages/workspace-settings/index.js';
import { createSampleStudioApi } from '../src/shared/api/index.js';
import type { StudioApiPort } from '../src/shared/api/index.js';
import type { Page } from '@open-marketing/contracts';
import type { FormResponse } from '../src/pages/workspace-settings/form-responses.hooks.js';
import { testRuntime } from './support/runtime.js';

afterEach(cleanup);

it('sends only field edits when publishing an updated lead form', async () => {
  const { runtime } = testRuntime();
  const publication = { formDefinitionId: 'contact', slug: 'contact', publicationId: 'original', version: 1, publishedAt: 100,
    scope: { workspaceId: 'workspace', ownerId: 'owner' },
    fields: [{ id: 'email', label: 'Email address', type: 'email', required: true }, { id: 'updates', label: 'Email updates', type: 'checkbox', required: false }],
    consent: [{ fieldId: 'updates', purpose: 'marketing_email', topic: 'news', target: 'email', wording: 'Send me news.', wordingVersion: 'v1', wordingDigest: 'a'.repeat(64) }] };
  const writes: unknown[] = [];
  let current = publication;
  const tool: NonNullable<StudioApiPort['tool']> = async ({ call }) => {
    if (call.name === 'om_forms_list') return { ok: true, value: { status: 'completed', output: [
      { slug: current.slug, publicationId: current.publicationId, fieldCount: 2, responseCount: 0 },
    ] } };
    if (call.name === 'om_forms_get') return { ok: true, value: { status: 'completed', output: current } };
    if (call.name === 'om_forms_submissions') return { ok: true, value: { status: 'completed', output: { items: [], cursor: null } } };
    writes.push(call.input);
    current = { ...publication, version: 2, fields: [{ ...publication.fields[0], label: 'Work email' }, publication.fields[1]] };
    return { ok: true, value: { status: 'completed', output: current } };
  };
  render(createElement(FormsSettings, { api: { ...createSampleStudioApi({ runtime }), tool }, runtime }));
  fireEvent.click(await screen.findByRole('button', { name: 'Edit Contact' }));
  fireEvent.change(await screen.findByRole('textbox', { name: 'Field label for email' }), { target: { value: 'Work email' } });
  fireEvent.click(screen.getByRole('button', { name: 'Publish changes' }));
  expect((await screen.findByText('Form published.')).textContent).toBe('Form published.');
  expect(writes).toEqual([{ slug: 'contact', expectedPublicationId: 'original', fields: [
    { id: 'email', label: 'Work email', required: true }, { id: 'updates', label: 'Email updates', required: false },
  ] }]);
});

it('shows the published form and its answers when asked', async () => {
  const { runtime } = testRuntime();
  const calls: unknown[] = [];
  const outputs: Record<string, unknown> = {
    om_forms_list: [{ slug: 'contact', publicationId: 'original', fieldCount: 1, responseCount: 1 }],
    om_forms_get: { slug: 'contact', publicationId: 'original', fields: [{ id: 'email', label: 'Email address', required: true }], consent: [] },
    om_forms_preview: { html: '<form>Email address</form>', publicationId: 'original' },
    om_forms_submissions: { items: [{ id: 'answer-1', data: { email: 'ada@example.test' }, submittedAt: '2026-12-01T10:00:00.000Z' }], cursor: null } satisfies Page<FormResponse>,
  };
  const tool: NonNullable<StudioApiPort['tool']> = async ({ call }) => {
    calls.push({ name: call.name, input: call.input });
    return { ok: true, value: { status: 'completed', output: outputs[call.name] as never } };
  };
  render(createElement(FormsSettings, { api: { ...createSampleStudioApi({ runtime }), tool }, runtime }));
  fireEvent.click(await screen.findByRole('button', { name: 'Edit Contact' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Preview form' }));
  expect((await screen.findByTitle('Preview form')).getAttribute('sandbox')).toBe('');
  fireEvent.click(screen.getByRole('button', { name: 'Show responses' }));
  expect(await screen.findByText(/email: ada@example\.test/)).toBeTruthy();
  expect(calls).toContainEqual({ name: 'om_forms_submissions', input: { publicationId: 'original', allVersions: true, page: { limit: 25 } } });
});

it('lists each form by a readable title with its field and response counts', async () => {
  const { runtime } = testRuntime();
  const outputs: Record<string, unknown> = {
    om_forms_list: [{ slug: 'spring-sign-up', publicationId: 'original', fieldCount: 3, responseCount: 140 },
      ...Array.from({ length: 11 }, (_, index) => ({ slug: `event-${index + 1}`, publicationId: `event-${index + 1}`, fieldCount: 1, responseCount: 0 }))],
  };
  const calls: string[] = [];
  const tool: NonNullable<StudioApiPort['tool']> = async ({ call }) => {
    calls.push(call.name);
    return { ok: true, value: { status: 'completed', output: outputs[call.name] as never } };
  };
  render(createElement(FormsSettings, { api: { ...createSampleStudioApi({ runtime }), tool }, runtime }));
  expect(await screen.findByRole('cell', { name: 'Spring sign up' })).toBeTruthy();
  expect(await screen.findByRole('cell', { name: '3' })).toBeTruthy();
  expect(screen.getByRole('cell', { name: '140' })).toBeTruthy();
  expect(screen.getByRole('cell', { name: 'Event 11' })).toBeTruthy();
  expect(calls).toEqual(['om_forms_list']);
  expect(screen.queryByText('spring-sign-up')).toBeNull();
});
