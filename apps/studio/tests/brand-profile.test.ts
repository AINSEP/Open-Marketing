/** @vitest-environment jsdom */
import { afterEach, expect, it, vi } from 'vitest';
import { I18nProvider } from '@jini-ai/ui';
import { createElement } from 'react';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { toolOperationSchema, watchMessageSchema, type ConfirmationCard, type ToolCall, type ToolOperation } from '@open-marketing/contracts';
import { studioDictionaries } from './support/words.js';
import { BrandProfile } from '../src/widgets/workspace-canvas/ui/BrandProfile.js';
import { readBrandRevision, useBrandProfile, type BrandProfileProps } from '../src/widgets/workspace-canvas/ui/BrandProfile.hooks.js';
import { createProjectionRevisions } from '../src/shared/api/projections.js';
import { createSampleStudioApi } from '../src/shared/api/index.js';
import type { StudioApiPort } from '../src/shared/api/index.js';
import { sampleCards } from '../src/shared/api/sample-data.js';
import { testRuntime } from './support/runtime.js';
import { screenDriver } from './support/page-driver.js';
import { TestStudioUi } from './support/studio.js';
import { binding, mode, watchToken } from './support/watch-mode.js';
import { completedTool } from './support/addon-calls.js';

afterEach(cleanup);
type Revision = NonNullable<Awaited<ReturnType<typeof readBrandRevision>>>;
const kit: Revision['kit'] = { business: { name: 'Fixture studio', facts: ['Owner-operated'] }, offers: [{ name: 'Consultation', facts: ['Thirty minutes'] }],
  audience: { pains: ['Limited time'], goals: ['Clarity'] }, voice: { use: ['Plain language'], avoid: ['Hype'] }, prohibitedClaims: ['Guaranteed results'],
  colours: [{ hex: '#00C896', role: 'accent' }], fonts: [{ family: 'Fixture font', role: 'body' }], logoAssetIds: ['logo-one'], assetIds: ['asset-one'] };

/** Real editor and ApprovalCard, fixture-only port responses, independently controlled ack and completion. */
function fixture({ externalConflict = false } = {}) {
  const { runtime } = testRuntime();
  let latest: Revision = { revision: 7, status: 'draft', at: 1000, kit };
  let confirmed: typeof latest | null = null;
  let writeCall: ToolCall | null = null;
  let result: 'pending' | 'conflict' | 'completed' = 'pending';
  let card: ConfirmationCard = sampleCards({ clock: runtime.clock })[0];
  const tool = vi.fn<NonNullable<StudioApiPort['tool']>>(async ({ call }) => {
    if (call.name === 'om_brand_get') return { ok: true, value: { status: 'completed', output: latest } };
    if (call.name === 'om_brand_confirmed') return { ok: true, value: { status: 'completed', output: confirmed } };
    writeCall = call;
    card = { ...card, cardId: 'brand-card', operationId: call.operationId, classification: 'write', allowedChoices: ['allow', 'cancel'], arguments: { tool: call.name, input: call.input } };
    return { ok: true, value: { status: 'pending', operationId: call.operationId, cardId: card.cardId } };
  });
  const operation = vi.fn<NonNullable<StudioApiPort['operation']>>(async ({ operationId }) => {
    let value: ToolOperation = { status: 'pending', operationId, cardId: card.cardId };
    if (result === 'completed') value = { status: 'completed', operationId, output: latest };
    if (result === 'conflict') value = { status: 'unknown', operationId, error: { code: 'conflict', message: 'Brand revision changed', retryable: false } };
    return { ok: true, value };
  });
  const approve = vi.fn<StudioApiPort['approve']>(async () => ({ ok: true, value: { status: 'recorded' } }));
  const approvalCard = vi.fn<NonNullable<StudioApiPort['approvalCard']>>(async () => {
    if (externalConflict) {
      result = 'conflict';
      latest = { ...latest, revision: 8, kit: { ...kit, business: { ...kit.business, name: 'Changed elsewhere' } } };
    }
    return { ok: true, value: card };
  });
  const projections = createProjectionRevisions();
  const api: StudioApiPort = { ...createSampleStudioApi({ runtime }), tool, operation, approve, approvalCard, projections };
  return { props: { api, runtime, sample: false, onOpenChat: vi.fn() }, tool, operation, approve, approvalCard, projections,
    lastWrite: () => writeCall, latest: () => latest, setLatest({ value }: { value: Revision }) { latest = value; },
    complete() { result = 'completed'; latest = { ...latest, revision: 8, status: 'confirmed' }; confirmed = latest; } };
}

it('saves the loaded expectedRevision and preserves colours, fonts and asset references', async () => {
  const f = fixture(); const user = userEvent.setup(); const { container } = render(createElement(BrandProfile, f.props));
  await waitFor(() => expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Business name' }).value).toBe('Fixture studio'));
  const page = screenDriver({ root: container, runtime: f.props.runtime });
  expect(await page.driver.findElements({})).toEqual(expect.arrayContaining([expect.objectContaining({ handle: 'brand-business-name', label: 'Business name' }), expect.objectContaining({ handle: 'brand-offers' })]));
  await page.driver.highlight({ handle: 'brand-business-name', durationMs: 50 }); await page.driver.scrollTo({ handle: 'brand-offers' });
  expect(page.scroll).toHaveBeenCalledWith(expect.objectContaining({ element: screen.getByRole('group', { name: 'Offers / products and services' }) }));
  await expect(page.driver.fill({ handle: 'brand-business-name', text: 'Denied' })).rejects.toThrow('Use the tool catalog for this business action');
  for (const handle of ['brand-add-offer', 'brand-offer-0-remove']) await expect(page.driver.click({ handle })).rejects.toThrow('This control cannot be clicked by the assistant. Use the tool catalog for business actions.');
  await user.click(screen.getByRole('button', { name: 'Add offer' }));
  const second = screen.getAllByRole('textbox', { name: 'Offer name' })[1]; const handle = second.getAttribute('data-agent-element');
  fireEvent.change(second, { target: { value: 'Workshop' } });
  await user.click(screen.getByRole('button', { name: 'Remove offer 1' }));
  expect(handle).toMatch(/^brand-offer-/); expect(screen.getByRole('textbox', { name: 'Offer name' }).getAttribute('data-agent-element')).toBe(handle);
  page.dispose();
  fireEvent.change(screen.getByRole('textbox', { name: 'Business name' }), { target: { value: 'Edited studio' } });
  fireEvent.change(screen.getByRole('textbox', { name: 'Business facts' }), { target: { value: 'Owner-operated\nBy appointment' } });
  await user.click(screen.getByRole('button', { name: 'Save draft' }));
  await screen.findByRole('article', { name: 'Review tool call' });
  expect(f.lastWrite()?.input).toEqual({ expectedRevision: 7, kit: { ...kit, offers: [{ name: 'Workshop', facts: [] }], business: { name: 'Edited studio', facts: ['Owner-operated', 'By appointment'] } } });
  expect(f.tool.mock.calls.filter(([input]) => input.call.name === 'om_brand_save_draft')).toHaveLength(1);
});

it('keeps typed text on conflict and requires an explicit refresh before another write', async () => {
  const f = fixture({ externalConflict: true }); const user = userEvent.setup(); render(createElement(BrandProfile, f.props));
  const name = await screen.findByRole<HTMLInputElement>('textbox', { name: 'Business name' });
  await waitFor(() => expect(name.value).toBe('Fixture studio'));
  fireEvent.change(name, { target: { value: 'Keep my typed text' } });
  await user.click(screen.getByRole('button', { name: 'Save draft' }));
  await user.click(await screen.findByRole('button', { name: 'Allow' }));
  expect(f.approve.mock.calls).toEqual([]);
  await user.click(screen.getByRole('button', { name: 'Refresh' }));
  await screen.findByText('Brand changed elsewhere. Copy your edits, then Refresh');
  expect(name.value).toBe('Keep my typed text');
  expect(screen.getByRole<HTMLFieldSetElement>('group', { name: 'Business facts and copy guidance' }).disabled).toBe(true);
  await user.click(screen.getByRole('button', { name: 'Refresh' }));
  await waitFor(() => expect(name.value).toBe('Changed elsewhere'));
  expect(f.tool.mock.calls.filter(([input]) => input.call.name === 'om_brand_save_draft')).toHaveLength(1);
});

it('shows Confirmed only after a completed operation and both reloads, never on card acknowledgement', async () => {
  const f = fixture(); const user = userEvent.setup(); render(createElement(BrandProfile, f.props));
  const confirm = await screen.findByRole('button', { name: 'Confirm revision 7' });
  await user.click(confirm);
  await user.click(await screen.findByRole('button', { name: 'Allow' }));
  await screen.findByText('Choice recorded · awaiting the server action result');
  expect(f.lastWrite()).toMatchObject({ name: 'om_brand_confirm', input: { revision: 7 } });
  expect(f.approve).toHaveBeenCalledTimes(1);
  expect(screen.queryByText('Confirmed', { exact: true })).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Refresh' }));
  expect(screen.queryByText('Confirmed', { exact: true })).toBeNull();
  f.complete();
  await user.click(screen.getByRole('button', { name: 'Refresh' }));
  await screen.findByText('Confirmed', { exact: true });
  expect(screen.getByText('Revision 8 · Fixture studio')).toBeDefined();
  const readNames = f.tool.mock.calls.slice(-2).map(([input]) => input.call.name);
  expect(readNames).toEqual(['om_brand_get', 'om_brand_confirmed']);
});

it('adds and removes translated offers without changing the editor hook order', async () => {
  const f = fixture();
  const errors = vi.spyOn(console, 'error');
  try {
    const page = createElement(BrandProfile, f.props);
    render(createElement(I18nProvider, { initialLocale: 'es', dictionaries: studioDictionaries, children: page }));
    await screen.findByRole('group', { name: 'Oferta 1' });
    fireEvent.click(screen.getByRole('button', { name: 'Añadir oferta' }));
    expect(screen.getByRole('group', { name: 'Oferta 2' })).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Quitar oferta 2' }));
    expect(screen.queryByRole('group', { name: 'Oferta 2' })).toBeNull();
    expect(errors.mock.calls.flat().join(' ')).not.toContain('change in the order of Hooks');
  } finally {
    errors.mockRestore();
  }
});

it('keeps the exact draft approval human-only in the regular Brand profile', async () => {
  const f = fixture();
  render(createElement(BrandProfile, f.props));
  await waitFor(() => expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Save draft' }).disabled).toBe(false));
  fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
  const allow = await screen.findByRole('button', { name: 'Allow' });
  fireEvent.click(allow);
  expect(f.approve).not.toHaveBeenCalled();
  expect(f.lastWrite()).toMatchObject({ name: 'om_brand_save_draft', input: { expectedRevision: 7 } });
});

const readFailure = { ok: false, error: { code: 'unavailable', message: 'Fixture read failed', retryable: false } } as const;
const failures = [
  { label: 'non-completed', result: { ok: true, value: { status: 'pending', operationId: 'read-operation', cardId: 'read-card' } } },
  { label: 'not-ok', result: readFailure },
] satisfies { label: string; result: Awaited<ReturnType<NonNullable<StudioApiPort['tool']>>> }[];

it('parses a completed brand read and accepts a null confirmed revision', async () => {
  const { props, tool, latest } = fixture();
  const signal = props.runtime.abort().signal;
  expect(await readBrandRevision({ ...props, name: 'om_brand_get', signal })).toStrictEqual(latest());
  expect(await readBrandRevision({ ...props, name: 'om_brand_confirmed', signal })).toBeNull();
  expect(tool.mock.calls.map(([input]) => [input.call, input.signal])).toStrictEqual([
    [{ name: 'om_brand_get', input: {}, operationId: 'test-1' }, signal],
    [{ name: 'om_brand_confirmed', input: {}, operationId: 'test-2' }, signal],
  ]);
});

it.each(failures)('rejects a $label brand read with the fixed unavailable error', async ({ result }) => {
  const { props, tool } = fixture();
  tool.mockResolvedValueOnce(result);
  await expect(readBrandRevision({ ...props, name: 'om_brand_get' })).rejects.toThrow(/^Brand read unavailable$/);
});

it('rejects malformed output even after a completed brand read', async () => {
  const { props, tool, latest } = fixture();
  tool.mockResolvedValueOnce(completedTool({ output: { ...latest(), revision: '7' } }));
  await expect(readBrandRevision({ ...props, name: 'om_brand_get' })).rejects.toMatchObject({
    issues: [{ code: 'invalid_type', expected: 'number', path: ['revision'], message: 'Invalid input: expected number, received string' }],
  });
});

function editor({ props }: { props: BrandProfileProps }) {
  return renderHook(() => useBrandProfile(props), { wrapper: TestStudioUi });
}

async function loadBrand({ result }: Pick<ReturnType<typeof editor>, 'result'>) {
  await waitFor(() => expect(result.current.businessName.value).toBe('Fixture studio'));
}

async function draft({ result }: Pick<ReturnType<typeof editor>, 'result'>) {
  const form = render(createElement('form', { onSubmit: result.current.save, 'aria-label': 'Brand editor' }));
  try {
    await act(async () => { expect(fireEvent.submit(form.getByRole('form', { name: 'Brand editor' }))).toBe(false); });
  } finally { form.unmount(); }
}

function nameEvent({ value }: { value: string }) {
  const input = document.createElement('input');
  input.value = value;
  return { currentTarget: input } as Parameters<ReturnType<typeof useBrandProfile>['businessName']['onChange']>[0];
}

it.each(['cancelled', 'interrupted', 'failed'] as const)('clears a terminal %s reconciliation and shows its exact notice', async status => {
  const f = fixture();
  const { result } = editor(f);
  f.operation.mockImplementationOnce(async ({ operationId }) => ({ ok: true, value: toolOperationSchema.parse({
    operationId, status, ...(status === 'failed' ? { error: readFailure.error } : {}),
  }) }));
  await loadBrand({ result });
  await draft({ result });
  expect(result.current.notice).toBe('Operation ' + status + '. Review before submitting again.');
  expect(result.current.pending).toBe(false);
  expect(result.current.card).toBeNull();
  expect(result.current.error).toBe('');
  expect(f.operation.mock.calls.map(([input]) => input.operationId)).toEqual([f.lastWrite()?.operationId]);
});

const reconciliationCases = [
  { label: 'unknown non-conflict', notice: 'Outcome unresolved. Refresh before another submission.',
    configure({ operation }: ReturnType<typeof fixture>) {
      operation.mockImplementationOnce(async ({ operationId }) => ({ ok: true,
        value: toolOperationSchema.parse({ operationId, status: 'unknown', error: readFailure.error }) }));
    } },
  { label: 'pending with unavailable approval', notice: 'Approval unavailable. Refresh to check again.',
    configure({ approvalCard }: ReturnType<typeof fixture>) { approvalCard.mockResolvedValueOnce(readFailure); } },
  { label: 'unavailable operation', notice: 'Operation unavailable. Refresh before another submission.',
    configure({ operation }: ReturnType<typeof fixture>) { operation.mockResolvedValueOnce(readFailure); } },
];

it.each(reconciliationCases)('retains the same write after $label and recovers its card on refresh', async ({ configure, notice }) => {
  const f = fixture();
  const { result } = editor(f);
  await loadBrand({ result });
  configure(f);
  act(() => result.current.businessName.onChange(nameEvent({ value: 'Keep this edit' })));
  await draft({ result });
  expect(result.current.error).toBe(notice);
  expect(result.current.pending).toBe(true);
  expect(result.current.card).toBeNull();
  expect(result.current.businessName.value).toBe('Keep this edit');
  const operationId = f.lastWrite()?.operationId;
  expect(f.operation.mock.calls.map(([input]) => input.operationId)).toEqual([operationId]);
  await act(async () => result.current.refresh());
  expect(f.operation.mock.calls.map(([input]) => input.operationId)).toEqual([operationId, operationId]);
  expect(result.current.error).toBe('');
  expect(result.current.card?.cardId).toBe('brand-card');
  expect(result.current.card?.operationId).toBe(operationId);
  expect(result.current.businessName.value).toBe('Keep this edit');
  expect(f.tool.mock.calls.filter(([input]) => input.call.name === 'om_brand_save_draft')).toHaveLength(1);
});

it.each([
  { code: 'invalid_input', message: 'Brand request rejected. Check the fields, then Refresh.', retained: false },
  { code: 'forbidden', message: 'Brand outcome unavailable. Refresh before another submission.', retained: true },
] as const)('applies the $code refusal and reports whether reconciliation is required', async ({ code, message, retained }) => {
  const f = fixture();
  const { result } = editor(f);
  await loadBrand({ result });
  f.tool.mockResolvedValueOnce({ ok: false, error: { code, message: 'Private transport message', retryable: false } });
  await draft({ result });
  expect(result.current.error).toBe(message);
  expect(result.current.pending).toBe(retained);
  expect(result.current.busy).toBe(false);
  expect(result.current.card).toBeNull();
  expect(f.operation).not.toHaveBeenCalled();
  expect(f.tool.mock.calls.map(([input]) => input.call.name)).toEqual(['om_brand_get', 'om_brand_confirmed', 'om_brand_save_draft']);
});

it('reports a throwing tool call and releases busy while retaining the write for reconciliation', async () => {
  const f = fixture();
  const { result } = editor(f);
  await loadBrand({ result });
  f.tool.mockRejectedValueOnce(new Error('Tool connection dropped'));
  await draft({ result });
  expect(result.current.error).toBe('Brand response unavailable. Refresh before another submission.');
  expect(result.current.busy).toBe(false);
  expect(result.current.pending).toBe(true);
  expect(f.operation).not.toHaveBeenCalled();
  const operationId = f.tool.mock.calls[2][0].call.operationId;
  f.operation.mockResolvedValueOnce({ ok: true, value: { status: 'interrupted', operationId } });
  await act(async () => result.current.refresh());
  expect(f.operation.mock.calls.map(([input]) => input.operationId)).toEqual([operationId]);
  expect(result.current.pending).toBe(false);
  expect(result.current.notice).toBe('Operation interrupted. Review before submitting again.');
});

it.each([
  { dirty: false, expected: 'New server name', disabled: false, notice: '' },
  { dirty: true, expected: 'Keep local edits', disabled: true, notice: 'Brand changed elsewhere. Copy your edits, then Refresh' },
])('applies an external brand revision with local edits=$dirty', async ({ dirty, expected, disabled, notice }) => {
  const f = fixture();
  const { result } = editor(f);
  await loadBrand({ result });
  if (dirty) act(() => result.current.businessName.onChange(nameEvent({ value: 'Keep local edits' })));
  const latest: Revision = { ...f.latest(), revision: 8, kit: { ...kit, business: { ...kit.business, name: 'New server name' } } };
  f.setLatest({ value: latest });
  await act(async () => f.projections.brand.invalidate());
  expect(result.current.latest).toEqual(latest);
  expect(result.current.businessName.value).toBe(expected);
  expect(result.current.disabled).toBe(disabled);
  expect(result.current.notice).toBe(notice);
  expect(f.tool.mock.calls.map(([input]) => input.call.name)).toEqual(['om_brand_get', 'om_brand_confirmed', 'om_brand_get', 'om_brand_confirmed']);
});

it('keeps at most 20 offers and permits a new offer after removing one at the cap', async () => {
  const f = fixture();
  const offers = Array.from({ length: 19 }, (_, index) => ({ name: 'Offer ' + index, facts: [] }));
  f.setLatest({ value: { ...f.latest(), kit: { ...kit, offers } } });
  const { result } = editor(f);
  await loadBrand({ result });
  act(result.current.addOffer);
  expect(result.current.offers.map(({ name }) => name)).toEqual([...offers.map(({ name }) => name), '']);
  const keys = result.current.offers.map(({ key }) => key);
  act(result.current.addOffer);
  expect(result.current.offers.map(({ key }) => key)).toEqual(keys);
  act(result.current.offers[0].remove);
  expect(result.current.offers.map(({ key }) => key)).toEqual(keys.slice(1));
  act(result.current.addOffer);
  expect(result.current.offers.map(({ key }) => key)).toEqual([...keys.slice(1), 21]);
});

it('issues exactly two reads on explicit sample refresh and reads the editable brand visuals', async () => {
  const f = fixture();
  const { result } = editor({ props: { ...f.props, sample: true } });
  expect(f.tool).not.toHaveBeenCalled();
  expect(result.current.latest).toBeNull();
  await act(async () => result.current.refresh());
  expect(f.tool.mock.calls.map(([input]) => input.call.name)).toEqual(['om_brand_get', 'om_brand_confirmed']);
  expect(f.operation).not.toHaveBeenCalled();
  expect(result.current.latest).toEqual(f.latest());
  expect(result.current.swatches).toMatchObject(kit.colours);
  expect(result.current.fonts.value).toBe('Fixture font | body');
});

it('does not send confirmation for a confirmed revision', async () => {
  const f = fixture();
  f.complete();
  const { result } = editor(f);
  await loadBrand({ result });
  expect(result.current.latest?.status).toBe('confirmed');
  await act(async () => result.current.confirm());
  expect(f.tool.mock.calls.map(([input]) => input.call.name)).toEqual(['om_brand_get', 'om_brand_confirmed']);
  expect(f.operation).not.toHaveBeenCalled();
});

function brandCall({ voice = kit.voice }: { voice?: Revision['kit']['voice'] } = {}): ToolCall {
  return { name: 'om_brand_save_draft', operationId: 'watched-brand-op', input: { expectedRevision: 7, kit: { ...kit, voice } } };
}

it('stages projected voice edits through the page driver and submits the inspected form with its exact continuation', async () => {
  const f = fixture();
  const w = mode({ page: 'creative' });
  const voice = { use: ['Short sentences', 'Specific examples'], avoid: ['Hype'] };
  const call = brandCall({ voice });
  const container = document.createElement('div');
  w.canvas.append(container);
  const view = render(createElement(BrandProfile, { ...f.props, watch: w.watch }), { container, wrapper: TestStudioUi });
  w.page.fill.mockImplementation(async ({ handle, text }) => {
    const target = w.canvas.querySelector('[data-agent-element="' + handle + '"]');
    if (!target) throw new Error('Missing brand field ' + handle);
    fireEvent.change(target, { target: { value: text } });
  });
  try {
    const use = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'Voice: use' });
    await waitFor(() => expect(use.value).toBe('Plain language'));
    const pending = w.watch.execute({ input: { phase: 'stage', runId: binding.runId, call } });
    await act(async () => w.tick({ ms: 0 }));
    expect(use.value).toBe('Short sentences\nSpecific examples');
    expect(w.page.fill.mock.calls.map(([input]) => input)).toStrictEqual([{ handle: 'brand-voice-use', text: 'Short sentences\nSpecific examples' }]);
    await act(async () => w.tick({ ms: 150 }));
    await act(async () => w.tick({ ms: 1400 }));
    expect(await pending).toBe('ready');
    expect(f.tool.mock.calls.map(([input]) => input.call.name)).toEqual(['om_brand_get', 'om_brand_confirmed']);
    f.setLatest({ value: { ...f.latest(), revision: 8, kit: { ...kit, voice } } });
    f.operation.mockResolvedValueOnce({ ok: true, value: { status: 'completed', operationId: call.operationId, output: null } });
    await act(async () => {
      expect(await w.watch.execute({ input: { phase: 'submit', runId: binding.runId, operationId: call.operationId } })).toBe('submitted');
    });
    const [write] = f.tool.mock.calls[2];
    const { signal, ...execution } = write;
    expect(execution).toStrictEqual({ call, ...binding, watchToken });
    expect(signal?.aborted).toBe(false);
    expect(w.watch.getSnapshot().status).toBe('Applied');
    expect(screen.getByRole('status').textContent).toBe('Saved');
  } finally { view.unmount(); w.dispose(); }
});

it('blocks draft confirmation during watch and reconciles only a recorded watched-card decision', async () => {
  const f = fixture();
  const w = mode({ page: 'creative' });
  const call = brandCall();
  const view = editor({ props: { ...f.props, watch: w.watch } });
  const card = { ...sampleCards({ clock: f.props.runtime.clock })[0], cardId: 'watched-brand-card',
    operationId: call.operationId, arguments: { tool: call.name, input: call.input } };
  w.canvas.insertAdjacentHTML('beforeend', '<textarea data-agent-element="brand-voice-use">Plain language</textarea>'
    + '<textarea data-agent-element="brand-voice-avoid">Hype</textarea><article data-agent-element="approval-card-watched-brand-card"></article>');
  try {
    await loadBrand(view);
    await act(async () => view.result.current.onWatchDecision({ recorded: true }));
    expect(f.operation).not.toHaveBeenCalled();
    expect(w.watch.turn({ text: 'Review the draft', attached: true }).screen?.brandRevision).toBe(7);
    const pending = w.watch.execute({ input: { phase: 'stage', runId: binding.runId, call } });
    await act(async () => w.tick({ ms: 0 }));
    await act(async () => w.tick({ ms: 1400 }));
    expect(await pending).toBe('ready');
    await act(async () => view.result.current.confirm());
    expect(f.tool.mock.calls.map(([input]) => input.call.name)).toEqual(['om_brand_get', 'om_brand_confirmed']);
    const review = watchMessageSchema.parse({ phase: 'review', runId: binding.runId, card });
    await act(async () => expect(await w.watch.execute({ input: review })).toBe('ready'));
    expect(view.result.current.watchedCard).toEqual(card);
    await act(async () => view.result.current.onWatchDecision({ recorded: false }));
    expect(f.operation).not.toHaveBeenCalled();
    expect(w.watch.getSnapshot().status).toBe('Pending');
    f.operation.mockResolvedValueOnce({ ok: true, value: { status: 'completed', operationId: call.operationId, output: null } });
    await act(async () => view.result.current.onWatchDecision({ recorded: true }));
    expect(f.operation.mock.calls.map(([input]) => input.operationId)).toEqual([call.operationId]);
    expect(view.result.current.watchedCard).toBeNull();
    expect(view.result.current.notice).toBe('Saved');
    expect(w.watch.getSnapshot().status).toBe('Applied');
    expect(f.tool.mock.calls.map(([input]) => input.call.name)).toEqual(['om_brand_get', 'om_brand_confirmed', 'om_brand_get', 'om_brand_confirmed']);
  } finally { view.unmount(); w.dispose(); }
});

it('edits logo, colours and fonts on the default Brand route and previews colour swatches', async () => {
  const f = fixture();
  render(createElement(BrandProfile, f.props));
  const logo = await screen.findByRole<HTMLInputElement>('textbox', { name: 'Logo IDs from Media' });
  await waitFor(() => expect(logo.value).toBe('logo-one'));
  expect(screen.getByRole('img', { name: 'accent #00C896' })).toBeTruthy();
  fireEvent.change(screen.getByRole('textbox', { name: 'Brand fonts' }), { target: { value: 'Inter | heading' } });
  fireEvent.change(logo, { target: { value: 'new-logo' } });
  fireEvent.change(screen.getByRole('textbox', { name: 'Brand colours' }), { target: { value: '#123456 Primary' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
  await screen.findByRole('article', { name: 'Review tool call' });
  expect(f.lastWrite()?.input).toEqual({ expectedRevision: 7,
    kit: { ...kit, logoAssetIds: ['new-logo'], colours: [{ hex: '#123456', role: 'Primary' }], fonts: [{ family: 'Inter', role: 'heading' }] } });
});
