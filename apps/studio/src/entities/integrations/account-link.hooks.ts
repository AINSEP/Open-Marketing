/** Link a found ad account to this workspace through the same om_account_bind service the chat uses. */
import { useEffect, useState } from 'react';
import { announceAccountLinked, useLinkRevision, type AdChoices, type Translate } from './ad-choices.hooks.js';
import type { StudioApiPort, StudioRuntime } from '../../shared/api/index.js';

type Scope = { api: StudioApiPort; runtime: StudioRuntime };
type Account = { pluginId: string; connectionId: string; accountId: string };
type Problem = { code: string; message: string };
export type AccountLinkState = { status: 'hidden' | 'linked' | 'unlinked' | 'linking' | 'done' | 'failed'; problem?: Problem };
export type AccountLinkModel = AccountLinkState & { link(): void };
type Stored = AccountLinkState & { key: string };

const noAnswer: Problem = { code: 'unavailable', message: '' };

/** Null when the lookup cannot be read; an account linked through another sign-in is not linked for this one. */
async function readLinked({ api, runtime, account }: Scope & { account: Account }): Promise<boolean | null> {
  const result = await api.tool?.({ call: { name: 'om_account_binding_get', operationId: runtime.ids.next({}),
    input: { pluginId: account.pluginId, externalAccountId: account.accountId } } });
  if (!result?.ok || result.value.status !== 'completed') return null;
  const binding = result.value.output as { connectionId?: string } | null;
  return binding?.connectionId === account.connectionId;
}

async function bindAccount({ api, runtime, account }: Scope & { account: Account }): Promise<Problem | null> {
  const result = await api.tool?.({ call: { name: 'om_account_bind', operationId: runtime.ids.next({}), input: account } });
  if (!result) return noAnswer;
  if (!result.ok) return result.error;
  return result.value.status === 'completed' ? null : noAnswer;
}

/** Offers linking only for an account that a list or a check found. */
export function useAccountLink({ api, runtime, connection, accounts, accountCheck, accountId }: Scope & {
  connection: Omit<Account, 'accountId'> | null; accounts: AdChoices; accountCheck: AdChoices; accountId: string }): AccountLinkModel {
  const found = [...accounts.items, ...accountCheck.items].some(item => item.id === accountId);
  const account = connection && accountId && found ? { pluginId: connection.pluginId, connectionId: connection.connectionId, accountId } : null;
  const key = account ? JSON.stringify(account) : '';
  const revision = useLinkRevision({ api });
  const [stored, setStored] = useState<Stored | null>(null);
  useEffect(() => {
    if (!key) return;
    let live = true;
    const read = async () => {
      const linked = await readLinked({ api, runtime, account: JSON.parse(key) as Account }).catch(() => { /* An unavailable binding remains unconfirmed. */ return null; });
      if (!live || linked === null) return;
      setStored(prior => prior?.key === key && prior.status === 'done' ? prior : { key, status: linked ? 'linked' : 'unlinked' });
    };
    void read();
    return () => { live = false; };
  }, [api, runtime, key, revision]);
  async function link() {
    if (!account) return;
    setStored({ key, status: 'linking' });
    const problem = await bindAccount({ api, runtime, account }).catch(() => /* The connection remains unconfirmed until the account responds. */ noAnswer);
    setStored(problem ? { key, status: 'failed', problem } : { key, status: 'done' });
    if (!problem) announceAccountLinked({ api });
  }
  const state: AccountLinkState = stored && stored.key === key ? stored : { status: 'hidden' };
  return { ...state, link: () => void link() };
}

/** Only invalid_input is written for the person; the other codes get translated sentences. */
function problemSentence({ problem, translate }: { problem: Problem; translate: Translate }): string {
  if (problem.code === 'invalid_input') return problem.message;
  if (problem.code === 'conflict') return translate('This account is already linked through another sign-in.');
  if (problem.code === 'forbidden') return translate('This sign-in cannot use that account.');
  return translate('The account could not be linked.');
}

/** What to show for one state: a sentence, a button label, or neither. */
export function accountLinkView({ link, translate }: { link: AccountLinkState; translate: Translate }): { sentence: string; button: string } {
  if (link.status === 'unlinked') return { sentence: '', button: translate('Use this account') };
  if (link.status === 'linking') return { sentence: '', button: translate('Linking…') };
  if (link.status === 'done') return { sentence: translate('Account linked.'), button: '' };
  if (link.status === 'failed') return { sentence: problemSentence({ problem: link.problem ?? noAnswer, translate }), button: translate('Try again') };
  return { sentence: '', button: '' };
}
