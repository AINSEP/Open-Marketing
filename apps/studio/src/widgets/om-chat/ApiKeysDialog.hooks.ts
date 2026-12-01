import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { FocusEvent, FormEvent, KeyboardEvent } from 'react';
import { MIN_PLAUSIBLE_API_KEY_LENGTH } from '@jini-ai/ui';
import type { CredentialCard } from '@open-marketing/contracts';
import type { StudioApiPort, StudioRuntime } from '../../shared/api/index.js';
import { cardFields, readCardForm } from '../../shared/integrations/credential-form.js';
import { compareRows, matchesKeyPattern, readKeysCatalog, refreshKeyStatus, saveKey } from './api-keys.rules.js';
import type { KeyCard, KeysApi, KeysRow } from './api-keys.rules.js';

export type UpdateKey = (row: KeyCard) => void;
export type KeysHost = { api: StudioApiPort; runtime: StudioRuntime };

export function useApiKeysDialog(required: KeysHost & { close(): void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [catalog, setCatalog] = useState<{ rows: KeysRow[]; message: string }>({ rows: [], message: 'Loading API keys…' });
  useLayoutEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => { if (dialog?.open) dialog.close(); };
  }, []);
  useEffect(() => {
    const active = required.runtime.abort();
    const addons = required.api.addons;
    const failure = { rows: [], message: 'API keys could not be loaded.' };
    if (!addons) { setCatalog(failure); return; }
    void readKeysCatalog({ addons, signal: active.signal }).then(rows => {
      if (!active.signal.aborted) setCatalog({ rows, message: rows.length ? '' : 'No enabled plugins need credentials.' });
    }).catch(() => { if (!active.signal.aborted) setCatalog(failure); });
    return () => active.abort();
  }, [required.api, required.runtime]);
  const cancel = (event: FormEvent<HTMLDialogElement>): void => { event.preventDefault(); required.close(); };
  const keyDown = (event: KeyboardEvent<HTMLDialogElement>): void => {
    if (event.key !== 'Tab' || event.defaultPrevented) return;
    const elements = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('button:enabled, input:enabled, a[href], summary, select:enabled, textarea:enabled'))
      .filter(control => control.tabIndex >= 0 && !control.closest('[hidden]') && !control.matches('details:not([open]) :not(summary)'));
    const edge = event.shiftKey ? elements[0] : elements.at(-1);
    if (!edge || edge !== document.activeElement) return;
    event.preventDefault();
    (event.shiftKey ? elements.at(-1) : elements[0])?.focus();
  };
  const update: UpdateKey = updated => setCatalog(current => ({
    ...current, rows: current.rows.map(row => row.plugin.id === updated.card.pluginId
      ? { ...row, cards: row.cards.map(item => item.card.target === updated.card.target ? updated : item) } : row).sort(compareRows),
  }));
  return { ref, titleId, cancel, keyDown, update, ...catalog };
}

export function useKeyForm(required: KeysHost & { addons: KeysApi; row: KeyCard; update: UpdateKey }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [warning, setWarning] = useState(false);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (active.current) return;
    const { card } = required.row;
    const { values } = readCardForm({ event, card });
    setWarning(false);
    if (!matchesKeyPattern({ pattern: card.tokenPattern, token: values.token })) {
      setMessage('The key does not match the required format.'); return;
    }
    const controller = required.runtime.abort();
    active.current = controller;
    setBusy(true); setMessage('');
    try {
      const result = await saveKey({ ...required, values, signal: controller.signal });
      if (!result) throw new Error('Save unconfirmed.');
      if (controller.signal.aborted) return;
      const refreshed = await refreshKeyStatus({ ...required, signal: controller.signal }).catch(() => ({ ...required.row, saved: null }));
      if (controller.signal.aborted) return;
      required.update(refreshed);
      setMessage(refreshed.saved === true ? 'Credential saved.' : 'Credential saved. Status could not be confirmed.');
    } catch { if (!controller.signal.aborted) setMessage('Save could not be confirmed. Reopen API keys to check status.'); }
    finally { if (!controller.signal.aborted) { active.current = null; setBusy(false); } }
  };
  const checkFormat = (event: FocusEvent<HTMLInputElement>): void => {
    const length = event.currentTarget.value.trim().length;
    setWarning(length > 0 && length < MIN_PLAUSIBLE_API_KEY_LENGTH);
  };
  return { ...keyFields({ card: required.row.card, busy }), submit, busy, message, warning, checkFormat };
}

export function keyFields(required: { card: CredentialCard; busy: boolean }) {
  return { fields: cardFields(required).map(field => ({ ...field, id: 'api-keys-' + field.id })) };
}

export function useOAuthClientForm(required: { card: CredentialCard; busy: boolean; saveClient(input: { client: unknown }): void }) {
  const submit = (event: FormEvent<HTMLFormElement>): void => {
    required.saveClient({ client: readCardForm({ event, card: required.card }).values });
  };
  return { submit, ...keyFields(required) };
}
