import { createRoot } from 'react-dom/client';
import { chatWatchPreferenceHandle, watchCapability, type ApprovalResponse, type ToolCall, type ConfirmationCard, type MediaItem, type RunEvent, type WatchMessage } from '@open-marketing/contracts';
import { createStudioApp } from '../../src/composition/index.js';
import { browserRuntime, browserRoutes } from '../../src/composition/adapters/browser.js';
import { createSampleStudioApi, type StudioApiPort, type StudioRun } from '../../src/shared/api/index.js';
import { sampleRuntimes } from '../../src/widgets/om-chat/runtime.rules.js';
import { sampleCards } from '../../src/shared/api/sample-data.js';
import '../../src/styles.css';

const runtime = browserRuntime({ host: window, now: () => Date.now(), nextId: () => crypto.randomUUID() });
const sample = createSampleStudioApi({ runtime });
const node = document.getElementById('root')!;
const binding = { runId: 'watch-run', frontendSessionId: 'watch-frontend' };
const channel = Object.assign(new EventTarget(), { close() {} });
const responses = new Map<string, (required: { output: unknown }) => void>();
const deliveries = Promise.withResolvers<RunEvent>();
const kit = { business: { name: 'Fixture studio', facts: ['Owner-operated'] }, offers: [], audience: { pains: [], goals: [] },
  voice: { use: ['Plain language'], avoid: ['Hype'] }, prohibitedClaims: [], colours: [], fonts: [], logoAssetIds: [], assetIds: [] };
const intended = { expectedRevision: 7, kit: { ...kit, voice: { use: ['Short sentences'], avoid: ['Superlatives'] } } };
let revision = { revision: 7, status: 'draft', at: runtime.clock.now({}), kit };
let media: MediaItem = { id: 'fixture-photo', title: 'Spring photo', alt: 'Photo', caption: '', credit: '', status: 'active', origin: 'upload',
  filename: 'photo.png', contentType: 'image/png', width: 64, height: 64, createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z' };
let starts: Parameters<StudioApiPort['start']>[0] | undefined;
let card: ConfirmationCard | undefined;
let approvals = 0;
const decisions: ApprovalResponse[] = [];
function pendingBrand({ operationId, input }: Pick<ToolCall, 'operationId' | 'input'>) {
  card = { ...sampleCards({ clock: runtime.clock })[0], cardId: 'brand-review', operationId, classification: 'write',
    arguments: { tool: 'om_brand_save_draft', input } };
  return { ok: true, value: { status: 'pending', cardId: card.cardId, operationId } } as const;
}
const writes: { call: ToolCall; runId?: string; frontendSessionId?: string; watchToken?: string }[] = [];
const events = ({ input }: { input: unknown }) => channel.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(input) }));
const api: StudioApiPort = { ...sample,
  async snapshot() {
    const base = await sample.snapshot({});
    return base.ok ? { ok: true, value: { ...base.value, cards: [], mode: 'connected' } } : base;
  },
  async settings() { return { ok: true, value: {
    settings: { mode: 'model', provider: 'sample-provider-a', model: 'sample-large', connectionId: 'sample-key', effort: 'default' },
    models: sampleRuntimes[0].models, runtimes: [...sampleRuntimes], ready: true, status: 'ready',
  } }; },
  async start(input) {
    starts = input;
    const value: StudioRun = { runId: binding.runId, status: 'pending', expiresAt: runtime.clock.now({}) + 60000 };
    events({ input: { type: 'bound', ...binding, expiresAt: value.expiresAt } });
    return { ok: true, value };
  },
  async *events() { yield { ok: true, value: await deliveries.promise }; await new Promise<void>(() => {}); },
  async tool(input) {
    if (input.call.name === 'om_brand_get') return { ok: true, value: { status: 'completed', output: revision } };
    if (input.call.name === 'om_brand_confirmed') return { ok: true, value: { status: 'completed', output: null } };
    writes.push({ call: input.call, runId: input.runId, frontendSessionId: input.frontendSessionId, watchToken: input.watchToken });
    if (input.call.name === 'om_brand_save_draft' && !input.watchToken) return pendingBrand(input.call);
    revision = { ...revision, revision: 8, kit: intended.kit };
    return { ok: true, value: { status: 'completed', output: revision } };
  },
  async approvalCard() {
    if (!card) throw new Error('Missing review');
    return { ok: true, value: card };
  },
  async operation({ operationId }) {
    if (card?.cardId === 'brand-review' && card.operationId === operationId) {
      if (!approvals) return { ok: true, value: { status: 'pending', operationId, cardId: card.cardId } };
      return { ok: true, value: { status: 'unknown', operationId, error: { code: 'conflict', message: 'Brand revision changed', retryable: false } } };
    }
    return { ok: true, value: { status: 'completed', operationId, output: operationId === 'media-op' ? media : revision } }; },
  async approve({ response }) {
    if (response.cardId === card?.cardId && response.operationId === card.operationId && response.argumentsDigest === card.argumentsDigest && response.choice === 'allow') {
      approvals++;
      decisions.push(response);
      if (card.cardId === 'media-card') media = { ...media, status: 'trashed' };
      if (card.cardId === 'brand-review') revision = { ...revision, revision: 8,
        kit: { ...kit, business: { ...kit.business, name: 'Changed elsewhere' } } };
      return { ok: true, value: { status: 'recorded' } };
    }
    return { ok: false, error: { code: 'forbidden', message: 'Fixture card mismatch', retryable: false } };
  },
  media: { async list({ status }) { return { ok: true, value: { items: media.status === status ? [media] : [], cursor: null } }; },
    contentUrl: () => 'data:image/png;base64,iVBORw0KGgo=', saveDetails: async () => ({ ok: true, value: media }),
    restore: async () => ({ ok: true, value: media }), purge: async () => ({ ok: true, value: { purged: true } }) },
};

createStudioApp({ root: createRoot(node), runtime, api, doc: document, browser: browserRoutes({ host: window }),
  appearance: { root: document.documentElement, storage: window.localStorage },
  frontend: { root: node, reducedMotion: () => true,
    scroll: ({ element, options }) => element.scrollIntoView(options),
    transport: { baseUrl: '', openStream: () => {
      queueMicrotask(() => events({ input: { type: 'attached', sessionId: binding.frontendSessionId, bindToken: 'watch-token' } }));
      return channel as Pick<EventSource, 'addEventListener' | 'close'>;
    }, async request({ init }) {
      const response = JSON.parse(String(init.body));
      responses.get(response.invocationId)?.({ output: response.ok ? response.output : response.message });
      return new Response('{}');
    } },
  },
}).start();

function invoke({ capabilityId, input, frontendSessionId = binding.frontendSessionId }: { capabilityId: string; input: unknown; frontendSessionId?: string }) {
  const invocationId = crypto.randomUUID();
  return new Promise(resolve => {
    responses.set(invocationId, ({ output }) => { responses.delete(invocationId); resolve(output); });
    events({ input: { type: 'invocation', capabilityId, ...binding, frontendSessionId, invocationId, input } });
  });
}

export const watchFixture = {
  publishReply({ text }: { text: string }) {
    deliveries.resolve({ protocolVersion: 1, eventId: 'reply-event', kind: 'delta', sequence: 1, runId: binding.runId,
      correlationId: 'correlation', traceId: 'trace', payload: { type: 'text_delta', text } });
  },
  started: () => !!starts,
  requestedWatch: () => starts?.watch,
  requestedScreen: () => starts?.screen,
  effects: () => ({ approvals, writes }),
  mediaStatus: () => media.status,
  decisions: () => decisions,
  activation() {
    card = { ...sampleCards({ clock: runtime.clock })[1], cardId: 'launch-review', operationId: 'launch',
      arguments: { tool: 'om_campaign_activate', input: { campaignId: 'draft', deploymentOperationId: 'paused' } } };
    return card;
  },
  intended,
  review() {
    card = { ...sampleCards({ clock: runtime.clock })[0], cardId: 'media-card', operationId: 'media-op',
      allowedChoices: ['allow', 'cancel'], classification: 'write', arguments: { tool: 'om_media_trash', input: { assetId: media.id } } };
    return card;
  },
  publish({ value }: { value: ConfirmationCard }) {
    deliveries.resolve({ protocolVersion: 1, eventId: 'card-event', kind: 'tool_requested', sequence: 1, runId: binding.runId,
      correlationId: 'correlation', traceId: 'trace', payload: { type: 'confirmation', card: value } });
  },
  relay({ message, frontendSessionId }: { message: WatchMessage; frontendSessionId?: string }) {
    return invoke({ capabilityId: watchCapability, input: message, frontendSessionId });
  },
  setWorkMode({ text }: { text: string }) {
    return invoke({ capabilityId: 'page.fill', input: { handle: chatWatchPreferenceHandle, text } });
  },
  clickChat({ handle, frontendSessionId }: { handle: string; frontendSessionId?: string }) {
    return invoke({ capabilityId: 'page.click', input: { handle }, frontendSessionId });
  },
};
Object.assign(window, { watchFixture });
