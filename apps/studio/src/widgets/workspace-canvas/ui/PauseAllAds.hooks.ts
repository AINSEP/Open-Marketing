import { useState } from 'react';
import type { FormEvent } from 'react';
import { z } from 'zod';
import { idSchema } from '@open-marketing/contracts';
import type { StudioApiPort, StudioRuntime } from '../../../shared/api/index.js';
import { useAddonOperation } from '../../../shared/api/addon-operation.hooks.js';

/** The halt receipt is display evidence; remote status is never inferred from a local halt. */
const haltReceiptSchema = z.strictObject({ haltId: idSchema, adAccountId: idSchema, epoch: z.int().nonnegative(),
    remoteStatus: z.enum(['pending', 'stopped', 'partial', 'unknown']) });

export interface PauseAllAdsProps {
  api: StudioApiPort;
  runtime: StudioRuntime;
  onHalted?(): void;
}

/** One owner control for the same halt service the assistant reaches through `om_halt_account`. */
export function usePauseAllAds(props: PauseAllAdsProps) {
  const operation = useAddonOperation(props);
  const [account, setAccount] = useState('');
  const [message, setMessage] = useState('');
  const accountId = idSchema.safeParse(account.trim());
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!accountId.success || operation.waiting) return;
    setMessage('');
    const result = await operation.run({ name: 'om_halt_account', input: { accountId: accountId.data }, schema: haltReceiptSchema, target: accountId.data });
    if (!result.ok) { setMessage('The halt could not be confirmed. Read the account status before trying again.'); return; }
    setMessage('Local halt recorded. Remote ads are paused when the ad platform confirms.');
    props.onHalted?.();
  }
  return { account, change: ({ value }: { value: string }) => setAccount(value), canHalt: accountId.success,
    pending: operation.waiting, message, submit };
}
