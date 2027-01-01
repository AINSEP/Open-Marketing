import { idSchema, oauthClientStatusSchema } from '@open-marketing/contracts';
import { copyToClipboard } from '@jini-ai/ui';
import { useAddonOperation } from './addon-operation.hooks.js';
import { useEffect, useRef, useState } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import type { ConfirmationCard, CredentialCard, credentialPluginStatusSchema, ToolOperation, ToolResult } from '@open-marketing/contracts';
import type { z } from 'zod';
import { oauthChallengeSchema, oauthClientSetSchema } from './index.js';
import type { OAuthStatus, StudioApiPort, StudioRuntime } from './index.js';

type OAuthPreflight = z.infer<typeof credentialPluginStatusSchema>['preflight'];
type OAuthFlow = {
  signal?: AbortSignal; cards: CredentialCard[]; configured: boolean | null; guidance: string; notice: string; error: string; busy: boolean;
  preflight: OAuthPreflight;
  card: ConfirmationCard | null; challenge: { transactionId: string; authorizationUrl: string; expiresAt: number } | null;
  requiresClient: boolean; canSignIn: boolean; awaitingOperation: boolean; connected: boolean;
  clear: ReturnType<typeof useAddonOperation>; clearClient(): void;
  saveClient(input: { client: unknown }): void; signIn(): void; refresh(): void; copyLink(): void;
};

/** Owners share the same policy approval, browser challenge and cancellable status reads. */
export function usePluginOAuth(required: { api: StudioApiPort; runtime: StudioRuntime; pluginId: string; deferStatus?: boolean; initial?: z.infer<typeof credentialPluginStatusSchema> }): OAuthFlow {
  const clear = useAddonOperation(required);
  const [cards, setCards] = useState<CredentialCard[]>(required.initial?.credentialCards ?? []);
  const [configured, setConfigured] = useState<boolean | null>(required.initial?.configured ?? null);
  const [guidance, setGuidance] = useState(required.initial?.guidance ?? '');
  const [preflight, setPreflight] = useState<OAuthPreflight>(required.initial?.preflight);
  const [connected, setConnected] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [card, setCard] = useState<ConfirmationCard | null>(null);
  const [activeChallenge, setChallenge] = useState<{ value: z.infer<typeof oauthChallengeSchema>; signal?: AbortSignal } | null>(null);
  const challenge = activeChallenge?.value ?? null;
  const operationId = useRef<string | null>(null);
  const reconcileTransaction = useRef(false);
  const pendingCardId = useRef<string | null>(null);
  const controller = useRef<AbortController | null>(null);
  const lock = useRef(false);
  const expiry = useRef<unknown>(null);
  const requiresClient = cards.some(candidate => candidate.saveKind === 'oauth-client');
  const canSignIn = preflight ? preflight.status === 'ready_to_sign_in'
    : cards.some(candidate => candidate.saveKind === 'oauth' && candidate.actionSupported) && (!requiresClient || configured === true);
  const remember = (input: { id: string | null }): void => {
    operationId.current = input.id;
    reconcileTransaction.current = false;
    storeHandoff({ pluginId: required.pluginId, ...input });
  };
  /** Replace the active expiry timer; an elapsed deadline schedules the same callback immediately. */
  const scheduleExpiry = (input: { expiresAt: number; onExpire: () => void }): void => {
    required.runtime.timers.cancel({ handle: expiry.current });
    expiry.current = required.runtime.timers.schedule({ delayMs: Math.max(0, input.expiresAt - required.runtime.clock.now({})), callback: input.onExpire });
  };
  function endChallenge() {
    required.runtime.timers.cancel({ handle: expiry.current });
    controller.current?.abort();
    controller.current = required.runtime.abort();
    lock.current = false;
    setBusy(false);
    setChallenge(null);
  }
  const acceptChallenge = (input: { output: unknown }): void => {
    const parsed = oauthChallengeSchema.safeParse(input.output);
    if (!parsed.success || parsed.data.expiresAt <= required.runtime.clock.now({})) { remember({ id: null }); setCard(null); setError('Sign-in link unavailable or expired. Start a new sign-in.'); return; }
    setCard(null); setChallenge({ value: parsed.data, signal: controller.current?.signal }); setNotice('Sign-in pending. Open the secure sign-in link.');
    scheduleExpiry({ expiresAt: parsed.data.expiresAt, onExpire: () => {
      endChallenge();
      reconcileTransaction.current = true;
      setNotice('Sign-in link expired. Check sign-in status before starting again.');
    } });
  };
  const readStatus = async (input?: { configuration?: true; transactionId?: string }): Promise<boolean> => {
    const signal = controller.current?.signal;
    if (!required.api.addons) { setError('Sign-in status unavailable.'); return false; }
    const transactionId = input?.configuration ? undefined : input?.transactionId ?? challenge?.transactionId;
    const query = transactionId ? { transactionId } : { pluginId: required.pluginId };
    const result = await required.api.addons.oauthStatus({ query, signal });
    if (signal?.aborted) return false;
    if (!result.ok) { setError('Sign-in status unavailable. Refresh before another submission.'); return false; }
    applyOAuthStatus({ status: result.value, setConfigured, setGuidance, setNotice, setCards });
    if ('configured' in result.value) {
      setPreflight('preflight' in result.value ? result.value.preflight : undefined);
      return false;
    }
    if (result.value.status === 'pending') return true;
    setConnected(result.value.connection?.status === 'saved');
    endChallenge(); remember({ id: null });
    return false;
  };
  const perform = async (input: { work: () => Promise<void> }): Promise<void> => {
    if (lock.current || controller.current?.signal.aborted) return;
    const signal = controller.current?.signal;
    lock.current = true; setBusy(true); setError('');
    try { await input.work(); }
    catch { if (!signal?.aborted) setError('Response unavailable. Refresh before another submission.'); }
    finally { if (!signal?.aborted) lock.current = false; if (!signal?.aborted) setBusy(false); }
  };
  /** Fetch/recover the same receipt's card; a failed read preserves its identity for the next check. */
  const readApproval = async (input: { id: string; cardId: string }): Promise<void> => {
    pendingCardId.current = input.cardId;
    const signal = controller.current?.signal;
    const pending = await required.api.approvalCard?.({ cardId: input.cardId, signal });
    if (signal?.aborted) return;
    if (!pending?.ok) { setError('Sign-in approval unavailable. Check sign-in status to try loading it again.'); return; }
    if (pending.value.operationId !== input.id || pending.value.cardId !== input.cardId) { setCard(null); setError('Sign-in approval identity mismatch.'); return; }
    setCard(pending.value); setNotice('Review the sign-in request, then check sign-in status.');
    scheduleExpiry({ expiresAt: pending.value.expiresAt, onExpire: () => {
      setCard(null); setNotice('Sign-in approval expired. Check status before starting again.');
    } });
  };
  /** Check any supplied identity before applying UI transitions; unknown outcomes retain the operation.
   * @complexity O(1) time/space, at most one identity-checked approval read; no write retries.
   */
  const applyOperation = async (input: { id: string; value: ToolResult | ToolOperation }): Promise<void> => {
    if ('operationId' in input.value && input.value.operationId !== input.id) { setError('Sign-in operation identity mismatch.'); return; }
    if (input.value.status === 'completed') {
      const parsed = oauthChallengeSchema.safeParse(input.value.output);
      if (!reconcileTransaction.current || !parsed.success || await readStatus({ transactionId: parsed.data.transactionId })) acceptChallenge({ output: input.value.output });
      return;
    }
    if (input.value.status === 'pending') {
      const cardId = input.value.cardId ?? pendingCardId.current;
      if (cardId) { await readApproval({ id: input.id, cardId }); return; }
      setNotice('Awaiting sign-in outcome.'); return;
    }
    setCard(null); required.runtime.timers.cancel({ handle: expiry.current });
    if (input.value.status === 'unknown') { setNotice('Sign-in outcome unresolved. Check status again before starting another sign-in.'); return; }
    remember({ id: null }); pendingCardId.current = null; setNotice('Sign-in did not complete. Start again.');
  };
  const readOperation = async (input: { id: string }): Promise<void> => {
    const signal = controller.current?.signal;
    const result = await required.api.operation?.({ operationId: input.id, signal });
    if (signal?.aborted) return;
    if (!result?.ok) {
      if (result?.error.code === 'forbidden') remember({ id: null });
      setError('Sign-in operation unavailable.'); return;
    }
    await applyOperation({ ...input, value: result.value });
  };
  const load = async (): Promise<void> => {
    await readStatus({ configuration: true });
    if (operationId.current && !controller.current?.signal.aborted) await readOperation({ id: operationId.current });
  };
  const refresh = (): void => { void perform({ work: async () => {
    if (operationId.current && !challenge) {
      await load(); return;
    }
    await readStatus();
  } }); };
  useEffect(() => {
    const active = required.runtime.abort(); controller.current = active; lock.current = false;
    operationId.current = loadHandoff({ pluginId: required.pluginId });
    reconcileTransaction.current = operationId.current !== null;
    if (!required.deferStatus && (!required.initial || operationId.current)) void perform({ work: load });
    return () => { controller.current?.abort(); required.runtime.timers.cancel({ handle: expiry.current }); };
  }, [required.api, required.runtime, required.pluginId, required.deferStatus]);
  /** The private save ingress keeps supplied fields out of operation records. */
  const setClient = (input: { client: unknown }): void => { void perform({ work: async () => {
    const signal = controller.current?.signal;
    const request = oauthClientSetSchema.safeParse({ pluginId: required.pluginId, client: input.client });
    if (!request.success) { setError('Enter a client ID and valid client configuration.'); return; }
    const result = await required.api.addons?.setOAuthClient({ request: request.data, signal });
    if (signal?.aborted) return;
    if (!result?.ok) { setError('Client configuration could not be confirmed. Refresh before resubmitting.'); return; }
    setConfigured(result.value.configured);
    await readStatus({ configuration: true });
    setNotice(result.value.configured ? 'Client configured on the server. Sign-in is a separate step.' : 'Client configuration cleared.');
  } }); };
  const clearClient = (): void => { void perform({ work: async () => {
    const result = await clear.run({ name: 'integrations_oauth_client_clear', input: { pluginId: required.pluginId }, schema: oauthClientStatusSchema });
    if (!result.ok) { setError('Client configuration could not be confirmed. Refresh before resubmitting.'); return; }
    setConfigured(result.value.configured);
    await readStatus({ configuration: true });
    setNotice('Client configuration cleared.');
  } }); };
  const signIn = (): void => {
    if (!canSignIn || operationId.current) return;
    void perform({ work: async () => {
    const signal = controller.current?.signal;
    setChallenge(null); setCard(null); required.runtime.timers.cancel({ handle: expiry.current });
    const id = required.runtime.ids.next({}); remember({ id }); pendingCardId.current = null;
    const result = await required.api.tool?.({ call: { name: 'integrations_oauth_start', operationId: id, input: { pluginId: required.pluginId } }, signal });
    if (signal?.aborted) return;
    if (!result?.ok) { setError('Sign-in could not be confirmed. Check status before starting again.'); return; }
    await applyOperation({ id, value: result.value });
  } }); };
  const copyLink = (): void => { void perform({ work: async () => {
    if (!challenge || challenge.expiresAt <= required.runtime.clock.now({})) return;
    const copied = await copyToClipboard({ text: challenge.authorizationUrl });
    setNotice(copied ? 'Link copied. Open it in your browser, then return here to check sign-in status.' : 'Could not copy the sign-in link.');
  } }); };
  return { signal: activeChallenge?.signal, cards, configured, guidance, notice, error, busy, card, challenge, requiresClient, canSignIn, preflight,
    awaitingOperation: operationId.current !== null, clear, clearClient, saveClient: setClient, signIn, refresh, copyLink, connected };
}
/** Configuration and saved account status remain separate; neither claims a working vendor connection. */
function applyOAuthStatus(required: { status: OAuthStatus; setConfigured: Dispatch<SetStateAction<boolean | null>>; setGuidance: Dispatch<SetStateAction<string>>; setNotice: Dispatch<SetStateAction<string>>; setCards: Dispatch<SetStateAction<CredentialCard[]>> }): void {
  if ('credentialCards' in required.status) required.setCards(required.status.credentialCards);
  if ('configured' in required.status) { required.setConfigured(required.status.configured); required.setGuidance(required.status.guidance ?? ''); return; }
  const labels = { pending: 'Sign-in pending.', complete: 'Sign-in saved. Vendor access still needs a read-only check.', expired: 'Sign-in expired. Start again.' };
  required.setNotice(required.status.connection?.status === 'reconnect_required' ? 'Reconnect required.' : labels[required.status.status]);
}

/** Persist only the opaque receipt ID in this Studio tab, not the link, OAuth state, or secrets. */
function loadHandoff(required: { pluginId: string }): string | null {
  try { return idSchema.safeParse(window.sessionStorage.getItem('om-oauth-handoff:' + required.pluginId)).data ?? null; }
  catch { /* Without the receipt the tab cannot resume a handoff. */ return null; }
}

function storeHandoff(required: { pluginId: string; id: string | null }): void {
  try {
    const key = 'om-oauth-handoff:' + required.pluginId;
    if (required.id) window.sessionStorage.setItem(key, required.id);
    else window.sessionStorage.removeItem(key);
  } catch { /* In-memory handoff still works when browser storage is unavailable. */ }
}
