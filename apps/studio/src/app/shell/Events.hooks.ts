import { useI18n } from '@jini-ai/ui';
import { useEffect, useState } from 'react';
import { recentEventsSchema } from '@open-marketing/contracts';
import type { CaptureEvent } from '@open-marketing/contracts';
import type { StudioApiPort, StudioRuntime } from '../../shared/api/index.js';
import { timeoutReason } from '../../shared/api/index.js';
import { ROUTES } from '../../shared/navigation/index.js';

/** One bounded snapshot and manual Refresh; cleanup ignores late data. No polling or retry. */
export function useEvents(required: { api: StudioApiPort; runtime: StudioRuntime }) {
  const { t, locale } = useI18n();
  const [revision, setRevision] = useState(0);
  const [items, setItems] = useState<CaptureEvent[]>([]);
  const [status, setStatus] = useState('Loading local events…');
  useEffect(() => {
    const controller = required.runtime.abort();
    const handle = required.runtime.timers.schedule({ delayMs: 15000, callback: () => { controller.abort(timeoutReason()); setStatus('Local events unavailable'); } });
    const load = async (): Promise<void> => {
      try {
        const result = await required.api.recentEvents?.({ signal: controller.signal });
        if (controller.signal.aborted) return;
        const parsed = result?.ok ? recentEventsSchema.safeParse(result.value) : undefined;
        setItems(parsed?.success ? [...parsed.data.items].sort((a, b) => b.at - a.at) : []);
        setStatus(parsed?.success ? (parsed.data.items.length ? 'Latest local events · newest first' : 'No local events yet') : 'Local events unavailable');
      } catch { if (!controller.signal.aborted) setStatus('Local events unavailable'); }
      finally { required.runtime.timers.cancel({ handle }); }
    };
    void load();
    return () => { controller.abort(); required.runtime.timers.cancel({ handle }); };
  }, [required.api, required.runtime, revision]);
  return { rows: items.map(event => eventRow({ event, t, locale })), status: t(status),
    refresh: () => { setStatus('Loading local events…'); setRevision(value => value + 1); } };
}
const eventNames: Readonly<Record<CaptureEvent['name'], string>> = {
  'screen.viewed': 'Screen opened', 'approval.shown': 'Approval shown', 'approval.clicked': 'Approval answered',
  'approval.expired': 'Approval expired', 'approval.invalid_card': 'Approval could not be shown',
  'approval.submit_failed': 'Approval answer not saved', 'studio.render_crash': 'Screen stopped working',
  'studio.uncaught_error': 'Unexpected error', 'studio.voice_failed': 'Voice input failed.', 'approval.submit': 'Approval answer sent',
};
type Copy = Pick<ReturnType<typeof useI18n>, 't' | 'locale'>;
/** Plain words for one event. Stored codes and record ids stay off the page; only schema-validated fixed fields show. */
export function eventRow({ event, t, locale }: Copy & { event: CaptureEvent }) {
  const detail = [
    'screen' in event ? t(ROUTES[event.screen].label) : undefined,
    'errorName' in event ? event.errorName : undefined,
    'location' in event ? event.location : undefined,
    'durationMs' in event ? new Intl.NumberFormat(locale, { style: 'unit', unit: 'millisecond' }).format(event.durationMs) : undefined,
  ].filter(Boolean).join(' · ');
  return { name: t(eventNames[event.name]), detail, time: eventTime({ event, locale }) };
}
/** Present validated event milliseconds in the person's language and time zone; keep out-of-range values visible. */
export function eventTime(required: { event: CaptureEvent; locale: string }): { text: string; iso?: string } {
  if (required.event.at <= 8640000000000000) {
    const text = new Intl.DateTimeFormat(required.locale, { dateStyle: 'medium', timeStyle: 'medium' }).format(required.event.at);
    return { text, iso: new Date(required.event.at).toISOString() };
  }
  return { text: String(required.event.at) };
}
