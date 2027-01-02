/** @vitest-environment jsdom */
import { createElement } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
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
    writes.push({ name: call.name, input: call.input });
    current = { ...publication, version: 2, fields: [{ ...publication.fields[0], label: 'Work email' }, publication.fields[1]] };
    return { ok: true, value: { status: 'completed', output: current } };
  };
  render(createElement(FormsSettings, { api: { ...createSampleStudioApi({ runtime }), tool }, runtime }));
  fireEvent.click(await screen.findByRole('button', { name: 'Edit Contact' }));
  fireEvent.change(await screen.findByRole('textbox', { name: 'Field label for email' }), { target: { value: 'Work email' } });
  fireEvent.click(screen.getByRole('button', { name: 'Publish changes' }));
  expect((await screen.findByText('Form published.')).textContent).toBe('Form published.');
  expect(writes).toEqual([{ name: 'om_forms_edit', input: { slug: 'contact', expectedPublicationId: 'original', fields: [
    { id: 'email', label: 'Work email', required: true }, { id: 'updates', label: 'Email updates', required: false },
  ] } }]);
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

function formsApi(required: { url?: string; calls?: { name: string; input: unknown }[] }) {
  const { runtime } = testRuntime();
  const tool: NonNullable<StudioApiPort['tool']> = async ({ call }) => {
    required.calls?.push({ name: call.name, input: call.input });
    if (call.name === 'om_forms_list') return { ok: true, value: { status: 'completed', output: [
      { slug: 'spring-2', publicationId: 'original', fieldCount: 2, responseCount: 0, title: 'Spring "A" & <B>', ...(required.url ? { url: required.url } : {}) },
    ] } };
    return { ok: true, value: { status: 'completed', output: (call.input as { publication: never }).publication } };
  };
  return { api: { ...createSampleStudioApi({ runtime }), tool }, runtime };
}

function fakeClipboard() {
  const writeText = vi.fn(async () => undefined);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  return { written: () => writeText.mock.calls.flat() };
}

it('copies a form share link and website code under its own title', async () => {
  const clipboard = fakeClipboard();
  render(createElement(FormsSettings, formsApi({ url: 'https://forms.example.test/f/spring-2' })));
  expect(await screen.findByText(/collects sign-ups and enquiries/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Copy link for Spring "A" & <B>' }));
  expect(await screen.findByText('Copied. Paste it wherever you need it.')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Copy website code for Spring "A" & <B>' }));
  await waitFor(() => expect(clipboard.written()).toEqual(['https://forms.example.test/f/spring-2',
    '<a href="https://forms.example.test/f/spring-2">Spring &quot;A&quot; &amp; &lt;B&gt;</a>']));
});

it('says a link only works on this computer when the workspace has no public address', async () => {
  const clipboard = fakeClipboard();
  render(createElement(FormsSettings, formsApi({})));
  expect(await screen.findByText(/work only on this computer/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: /Copy website code/ })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: /Copy link/ }));
  await waitFor(() => expect(clipboard.written()).toEqual([window.location.origin + '/f/spring-2']));
});

it('creates a new form from a name, with name and email questions', async () => {
  const calls: { name: string; input: unknown }[] = [];
  render(createElement(FormsSettings, formsApi({ calls })));
  fireEvent.click(await screen.findByRole('button', { name: 'New form' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Form name' }), { target: { value: 'Spring 2!' } });
  fireEvent.click(screen.getByRole('button', { name: 'Create form' }));
  expect(await screen.findByText('Form created. Copy its link to share it.')).toBeTruthy();
  const publish = calls.find(call => call.name === 'om_forms_publish')!.input as { publication: Record<string, unknown> };
  // "spring-2" is taken, so the new address gets the next free number.
  expect(publish.publication).toMatchObject({ slug: 'spring-2-2', title: 'Spring 2!', version: 1, consent: [], publishedAt: 1000,
    fields: [{ id: 'name', label: 'Name', type: 'text', required: false }, { id: 'email', label: 'Email', type: 'email', required: true }] });
});
