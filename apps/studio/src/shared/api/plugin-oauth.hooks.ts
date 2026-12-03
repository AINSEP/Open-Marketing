import { oauthClientStatusSchema } from '@open-marketing/contracts';
import { useAddonOperation } from './addon-operation.hooks.js';
import { useEffect, useRef, useState } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import type { ConfirmationCard, CredentialCard, credentialPluginStatusSchema, ToolOperation, ToolResult } from '@open-marketing/contracts';
import type { z } from 'zod';
import { oauthChallengeSchema, oauthClientSetSchema } from './index.js';
import type { OAuthStatus, StudioApiPort, StudioRuntime } from './index.js';

type OAuthFlow = {
  cards: CredentialCard[]; configured: boolean | null; guidance: string; notice: string; error: string; busy: boolean;
  card: ConfirmationCard | null; challenge: { transactionId: string; authorizationUrl: string; expiresAt: number } | null;
  requiresClient: boolean; canSignIn: boolean; awaitingOperation: boolean; connected: boolean;
  clear: ReturnType<typeof useAddonOperation>; clearClient(): void;
  saveClient(input: { client: unknown }): void; signIn(): void; refresh(): void;
};

/** Owners share the same policy approval, browser challenge and cancellable status reads. */
export function usePluginOAuth(required: { api: StudioApiPort; runtime: StudioRuntime; pluginId: string; deferStatus?: boolean; initial?: z.infer<typeof credentialPluginStatusSchema> }): OAuthFlow {
  const clear = useAddonOperation(required);
  const [cards, setCards] = useState<CredentialCard[]>(required.initial?.credentialCards ?? []);
  const [configured, setConfigured] = useState<boolean | null>(required.initial?.configured ?? null);
  const [guidance, setGuidance] = useState(required.initial?.guidance ?? '');
  const [connected, setConnected] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [card, setCard] = useState<ConfirmationCard | null>(null);
  const [challenge, setChallenge] = useState<z.infer<typeof oauthChallengeSchema> | null>(null);
  const operationId = useRef<string | null>(null);
  const pendingCardId = useRef<string | null>(null);
  const controller = useRef<AbortController | null>(null);
  const lock = useRef(false);
  const expiry = useRef<unknown>(null);
  const requiresClient = cards.some(candidate => candidate.saveKind === 'oauth-client');
  const canSignIn = cards.some(candidate => candidate.saveKind === 'oauth' && candidate.actionSupported) && (!requiresClient || configured === true);
  /** Replace the active expiry timer; an elapsed deadline schedules the same callback immediately. */
  const scheduleExpiry = (input: { expiresAt: number; onExpire: () => void }): void => {
    required.runtime.timers.cancel({ handle: expiry.current });
    expiry.current = required.runtime.timers.schedule({ delayMs: Math.max(0, input.expiresAt - required.runtime.clock.now({})), callback: input.onExpire });
  };
  const acceptChallenge = (input: { output: unknown }): void => {
    const parsed = oauthChallengeSchema.safeParse(input.output);
    if (!parsed.success || parsed.data.expiresAt <= required.runtime.clock.now({})) { operationId.current = null; setCard(null); setError('Sign-in link unavailable or expired. Start a new sign-in.'); return; }
    setCard(null); setChallenge(parsed.data); setNotice('Sign-in pending. Open the secure sign-in link.');
    scheduleExpiry({ expiresAt: parsed.data.expiresAt, onExpire: () => {
      setChallenge(null); operationId.current = null; setNotice('Sign-in expired. Start again.');
    } });
  };
  const readStatus = async (input?: { configuration?: true }): Promise<void> => {
    const signal = controller.current?.signal;
    if (!required.api.addons) { setError('Sign-in status unavailable.'); return; }
    const query = challenge && !input?.configuration ? { transactionId: challenge.transactionId } : { pluginId: required.pluginId };
    const result = await required.api.addons.oauthStatus({ query, signal });
    if (signal?.aborted) return;
    if (!result.ok) { setError('Sign-in status unavailable. Refresh before another submission.'); return; }
    applyOAuthStatus({ status: result.value, setConfigured, setGuidance, setNotice, setCards });
    if ('status' in result.value && result.value.status !== 'pending') {
      if (result.value.connection?.status === 'saved') setConnected(true);
      setChallenge(null); operationId.current = null; required.runtime.timers.cancel({ handle: expiry.current });
    }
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
    if (input.value.status === 'completed') { acceptChallenge({ output: input.value.output }); return; }
    if (input.value.status === 'pending') {
      const cardId = input.value.cardId ?? pendingCardId.current;
      if (cardId) { await readApproval({ id: input.id, cardId }); return; }
      setNotice('Awaiting sign-in outcome.'); return;
    }
    setCard(null); required.runtime.timers.cancel({ handle: expiry.current });
    if (input.value.status === 'unknown') { setNotice('Sign-in outcome unresolved. Check status again before starting another sign-in.'); return; }
    operationId.current = null; pendingCardId.current = null; setNotice('Sign-in did not complete. Start again.');
  };
  const readOperation = async (input: { id: string }): Promise<void> => {
    const signal = controller.current?.signal;
    const result = await required.api.operation?.({ operationId: input.id, signal });
    if (signal?.aborted) return;
    if (!result?.ok) { setError('Sign-in operation unavailable.'); return; }
    await applyOperation({ id: input.id, value: result.value });
  };
  const refresh = (): void => { void perform({ work: async () => {
    if (operationId.current && !challenge) {
      await readOperation({ id: operationId.current }); return;
    }
    await readStatus();
  } }); };
  useEffect(() => {
    const active = required.runtime.abort(); controller.current = active; lock.current = false;
    if (!required.initial && !required.deferStatus) void perform({ work: readStatus });
    return () => { active.abort(); required.runtime.timers.cancel({ handle: expiry.current }); };
  }, [required.api, required.runtime, required.pluginId, required.deferStatus]);
  /** The private save ingress keeps supplied fields out of operation records. */
  const setClient = (input: { client: unknown }): void => { void perform({ work: async () => {
    const signal = controller.current?.signal;
    const request = oauthClientSetSchema.safeParse({ pluginId: required.pluginId, client: input.client });
    if (!request.success) { setError('Enter a client ID and valid client configuration.'); return; }
    const result = await required.api.addons?.setOAuthClient({ request: request.data, signal });
    if (signal?.aborted) return;
    if (!result?.ok) { setError('Client configuration could not be confirmed. Refresh before resubmitting.'); return; }
    setConfigured(result.value.configured); setNotice(result.value.configured ? 'Client configured on the server. Sign-in is a separate step.' : 'Client configuration cleared.');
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
    const id = required.runtime.ids.next({}); operationId.current = id; pendingCardId.current = null;
    const result = await required.api.tool?.({ call: { name: 'integrations_oauth_start', operationId: id, input: { pluginId: required.pluginId } }, signal });
    if (signal?.aborted) return;
    if (!result?.ok) { setError('Sign-in could not be confirmed. Check status before starting again.'); return; }
    await applyOperation({ id, value: result.value });
  } }); };
  return { cards, configured, guidance, notice, error, busy, card, challenge, requiresClient, canSignIn,
    awaitingOperation: operationId.current !== null, clear, clearClient, saveClient: setClient, signIn, refresh, connected };
}
/** Configuration and saved account status remain separate; neither claims a working vendor connection. */
function applyOAuthStatus(required: { status: OAuthStatus; setConfigured: Dispatch<SetStateAction<boolean | null>>; setGuidance: Dispatch<SetStateAction<string>>; setNotice: Dispatch<SetStateAction<string>>; setCards: Dispatch<SetStateAction<CredentialCard[]>> }): void {
  if ('credentialCards' in required.status) required.setCards(required.status.credentialCards);
  if ('configured' in required.status) { required.setConfigured(required.status.configured); required.setGuidance(required.status.guidance ?? ''); return; }
  const labels = { pending: 'Sign-in pending.', complete: 'Sign-in saved on the server.', expired: 'Sign-in expired. Start again.' };
  required.setNotice(required.status.connection?.status === 'reconnect_required' ? 'Reconnect required.' : labels[required.status.status]);
}
