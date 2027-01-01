import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { setupCheckOutputSchema, setupCheckTargetsSchema } from '@open-marketing/contracts';
import type { z } from 'zod';
import { useAddonOperation } from '../../../shared/api/addon-operation.hooks.js';
import type { StudioApiPort, StudioRuntime } from '../../../shared/api/index.js';

export type LaunchSetupProps = { api: StudioApiPort; runtime: StudioRuntime };
type Targets = z.infer<typeof setupCheckTargetsSchema>;
type Report = z.infer<typeof setupCheckOutputSchema>;

export function setupTargetKey({ pluginId, connectionId, accountId }: Targets['items'][number]): string {
  return JSON.stringify([pluginId, connectionId, accountId]);
}
export type SetupCheck = Report['checks'][number];

export function useSetupPanel(_input: Record<string, never>) {
  const [open, setOpen] = useState(false);
  return { open, toggle: () => setOpen(previous => !previous) };
}

export function useLaunchSetup(host: LaunchSetupProps) {
  const operation = useAddonOperation(host);
  const [targets, setTargets] = useState<Targets>({ items: [], hasMore: false });
  const [selection, setSelection] = useState('');
  const [pageId, setPageId] = useState('');
  const [report, setReport] = useState<Report>();
  const [status, setStatus] = useState('Loading launch setup…');
  const generation = useRef(0);
  const run = useRef(operation.run);
  run.current = operation.run;

  useEffect(() => {
    let active = true;
    setReport(undefined);
    setTargets({ items: [], hasMore: false });
    setSelection('');
    setPageId('');
    setStatus('Loading launch setup…');
    void run.current({ name: 'om_campaign_setup_check', input: {}, schema: setupCheckTargetsSchema }).catch(() => /* An unavailable first page cannot establish setup targets. */ undefined).then(result => {
      if (!active) return;
      if (!result?.ok) { setStatus('Could not load launch setup.'); return; }
      setTargets(result.value);
      const first = result.value.items[0];
      setSelection(first ? setupTargetKey(first) : '');
      setStatus(result.value.items.length ? '' : 'No linked ad accounts with setup checks on this page.');
    });
    return () => { active = false; generation.current++; };
  }, [host.api, host.runtime]);

  async function more() {
    const cursor = targets.cursor;
    if (!cursor || operation.waiting) return;
    const started = generation.current;
    const result = await operation.run({ name: 'om_campaign_setup_check', target: JSON.stringify([cursor]),
      input: { cursor }, schema: setupCheckTargetsSchema }).catch(() => /* A failed continuation leaves the target list incomplete. */ undefined);
    if (started !== generation.current) return;
    if (!result?.ok) { setStatus('Could not load launch setup.'); return; }
    const items = [...targets.items, ...result.value.items];
    setTargets({ ...result.value, items });
    if (!selection && items[0]) setSelection(setupTargetKey(items[0]));
    setStatus(items.length ? '' : 'No linked ad accounts with setup checks on this page.');
  }

  async function check() {
    const target = targets.items.find(item => setupTargetKey(item) === selection);
    if (!target || operation.waiting) return;
    const { pluginId, connectionId, accountId } = target;
    setReport(undefined);
    setStatus('');
    const started = generation.current;
    const result = await operation.run({ name: 'om_campaign_setup_check', target: JSON.stringify([selection, pageId.trim()]), input: {
      pluginId, connectionId, accountId, ...(pageId.trim() ? { pageId: pageId.trim() } : {}),
    }, schema: setupCheckOutputSchema }).catch(() => /* A failed check cannot confirm that setup is complete. */ undefined);
    if (started !== generation.current) return;
    if (result?.ok) setReport(result.value);
    else setStatus('Could not check launch setup. Try again.');
  }

  const steps = report?.checks.filter(step => step.status !== 'pass') ?? [];
  return { targets: targets.items, hasMore: !!targets.cursor, more: () => { void more(); }, selection, pageId, waiting: operation.waiting, status,
    steps, ready: report === undefined ? undefined : steps.length === 0,
    select(event: ChangeEvent<HTMLSelectElement>) { setSelection(event.target.value); setPageId(''); setReport(undefined); setStatus(''); },
    editPage({ value }: { value: string }) { if (value.length <= 128) { setPageId(value); setReport(undefined); } },
    submit(event: FormEvent<HTMLFormElement>) { event.preventDefault(); void check(); },
  };
}
