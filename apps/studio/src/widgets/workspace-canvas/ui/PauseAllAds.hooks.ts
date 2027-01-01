import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { z } from 'zod';
import { idSchema, parseBoundary } from '@open-marketing/contracts';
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

const snapshotSchema = z.object({ halted: z.boolean(), halt: z.object({ epoch: z.int().positive(), at: z.int().nonnegative().nullable() }).optional() });
const resumeReceiptSchema = z.strictObject({ accountId: idSchema, status: z.literal('resumed') });
type SafetyStatus = z.infer<typeof snapshotSchema>;

/** Both account controls use the same local safety service as their assistant tools. */
export function usePauseAllAds(props: PauseAllAdsProps) {
  const operation = useAddonOperation(props);
  const [account, setAccount] = useState('');
  const [message, setMessage] = useState('');
  const [revision, refresh] = useState(0);
  const accountId = idSchema.safeParse(account.trim()).data;
  const status = useSafetyStatus({ ...props, accountId, revision });
  const halted = status?.halted === true;
  const halt = status?.halt;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!accountId || operation.waiting || halted) return;
    setMessage('');
    const result = await operation.run({ name: 'om_halt_account', input: { accountId }, schema: haltReceiptSchema, target: accountId });
    setMessage(result.ok ? 'Local halt recorded. Remote ads are paused when the ad platform confirms.'
      : 'The halt could not be confirmed. Read the account status before trying again.');
    refresh(current => current + 1);
    if (result.ok) props.onHalted?.();
  }

  async function resume() {
    if (!accountId || !halt || operation.waiting) return;
    setMessage('');
    const result = await operation.run({ name: 'om_resume_account', input: { accountId, haltEpoch: halt.epoch },
      schema: resumeReceiptSchema, target: accountId });
    setMessage(result.ok ? 'Account resumed. Paused campaigns stay paused until you turn them on.'
      : 'The resume could not be confirmed. Check the current halt before trying again.');
    refresh(current => current + 1);
  }

  return { account, change: ({ value }: { value: string }) => { setAccount(value); setMessage(''); },
    canHalt: Boolean(accountId) && !halted, pending: operation.waiting, halted, halt, message, submit, resume };
}

function useSafetyStatus({ api, runtime, accountId, revision }: PauseAllAdsProps & { accountId?: string; revision: number }): SafetyStatus | undefined {
  const [read, setRead] = useState<{ accountId: string; status?: SafetyStatus }>();
  useEffect(() => {
    if (!accountId || !api.tool) return;
    const controller = runtime.abort();
    const call = { name: 'om_safety_status', input: { accountId }, operationId: runtime.ids.next({}) };
    void api.tool({ call, signal: controller.signal }).then(result => {
      if (controller.signal.aborted) return;
      const parsed = parseBoundary({ schema: snapshotSchema, input: result.ok && result.value.status === 'completed' ? result.value.output : undefined });
      setRead({ accountId, status: parsed.ok ? parsed.value : undefined });
    }, () => { /* A failed read provides no confirmed pause status for this account. */ if (!controller.signal.aborted) setRead({ accountId }); });
    return () => controller.abort();
  }, [api, runtime, accountId, revision]);
  return read?.accountId === accountId ? read?.status : undefined;
}
