import { useMemo, useState } from 'react';
import { useT } from '@jini-ai/ui';
import { useResourceReadings, type ResourceTableFormat, type ResourceTableGroup, type ResourceTableLabels } from '@jini-ai/ui/resource-monitor';
import type { MemoryGroup, MemoryMetrics, MemoryProcess, MemorySnapshot } from '@open-marketing/contracts';
import type { StudioApiPort } from '../../shared/api/index.js';

type Translate = ReturnType<typeof useT>;
type Reading = Pick<MemoryMetrics, 'memoryMetric'>;

/** Decimal units match the 1.5 GB warning threshold; unknown memory is never formatted as zero. O(1).
 * @example memoryText({ bytes: 550_000_000 }) // "~0.6 GB"
 */
export function memoryText({ bytes }: { bytes: number | null }, _options = {}): string {
  if (bytes === null) return '';
  return bytes >= 100_000_000 ? `~${(bytes / 1_000_000_000).toFixed(1)} GB` : `~${Math.round(bytes / 1_000_000)} MB`;
}

/** The sampler's own estimate is not physical footprint on every OS; say so instead of implying precision. */
function isApproximate({ reading }: { reading: Reading }): boolean {
  return reading.memoryMetric !== 'physical-footprint' && reading.memoryMetric !== 'private-working-set';
}

function readingsPorts({ api, active }: MemoryMonitorProps) {
  const memory = api.memory;
  const read = async (input: { panelOpen: boolean }): Promise<MemorySnapshot> => {
    const outcome = await memory!(input);
    if (!outcome.ok) throw new Error(outcome.error.message);
    return outcome.value;
  };
  return {
    getBridge: () => memory && active ? { getResources: read } : undefined,
    document,
    setTimer: ({ run, delay }: { run: () => void; delay: number }) => window.setTimeout(run, delay),
    clearTimer: ({ id }: { id: number }) => window.clearTimeout(id),
  };
}

function groupTitle({ id, t }: { id: MemoryGroup['id']; t: Translate }): string {
  if (id === 'app') return t('Desktop app');
  return id === 'server' ? t('Local server') : t('Assistant runtime');
}

/** `active` is false while the menu holding the readout is closed. */
export interface MemoryMonitorProps { readonly api: StudioApiPort; readonly active: boolean }

/** Reads only while somebody can see it; the last reading stays for the next look. The open dialog asks for the faster cadence. */
export function useMemoryMonitor({ api, active }: MemoryMonitorProps) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const visible = active || open;
  const ports = useMemo(() => readingsPorts({ api, active: visible }), [api, visible]);
  const snapshot = useResourceReadings<MemorySnapshot>({ panelOpen: open, ports });
  const chip = useMemo(() => {
    const bytes = snapshot?.status === 'available' ? snapshot.total.rssBytes : null;
    return { text: bytes === null ? t('Memory unavailable') : memoryText({ bytes }), label: bytes === null ? t('Memory unavailable') : t('Memory: {amount}', { amount: memoryText({ bytes }) }),
      warning: snapshot?.total.memoryWarning === true || snapshot?.total.cpuWarning === true };
  }, [snapshot, t]);
  const table = useMemo(() => ({
    groups: (snapshot?.groups ?? []).map(group => ({ id: group.id, title: groupTitle({ id: group.id, t }), metrics: group, processes: group.processes, stop: null })) satisfies ResourceTableGroup<MemoryGroup, MemoryProcess>[],
    labels: { caption: t('Memory and CPU used by Open Marketing'), process: t('Process'), pid: t('Process ID'), memory: t('Memory use'), cpu: t('CPU load'), actions: t('Process actions'), unavailable: t('Not available') } satisfies ResourceTableLabels,
    format: tableFormat({ t }),
  }), [snapshot, t]);
  return { enabled: snapshot?.status === 'available' || open, open, setOpen, chip, table, close: () => setOpen(false), toggle: () => setOpen(value => !value) };
}

function tableFormat({ t }: { t: Translate }): ResourceTableFormat<MemoryGroup, MemoryProcess> {
  return {
    memory: ({ bytes, reading }) => isApproximate({ reading }) ? t('{amount} approx.', { amount: memoryText({ bytes }) }) : memoryText({ bytes }),
    cpu: ({ percent }) => t('{percent}% of one core', { percent: Math.round(percent) }),
    warning: ({ metrics }) => [metrics?.memoryWarning ? t('High memory use') : '', metrics?.cpuWarning ? t('Sustained high CPU use') : ''].filter(Boolean).join(' · '),
    role: () => '',
  };
}
