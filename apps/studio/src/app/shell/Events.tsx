import { useT } from '@jini-ai/ui';
import { eventFields, eventTime, useEvents } from './Events.hooks.js';
import type { CaptureEvent } from '@open-marketing/contracts';
import type { StudioApiPort, StudioMetric, StudioRuntime } from '../../shared/api/index.js';

/** Disposable local demo using the shell's existing Settings tokens and accessible controls. */
export function Events(props: { api: StudioApiPort; runtime: StudioRuntime; server?: StudioMetric }) {
  const t = useT();
  const events = useEvents(props);
  return <details className="settings-card" aria-label={t('Developer')}>
    <summary data-agent-element="settings-developer">{t('Developer')}</summary>
    {props.server && <section><h2>{t(props.server.label)}</h2><p>{t(props.server.value)}</p><p>{t(props.server.detail)}</p></section>}
    <h2>{t('Local events')}</h2><p>{t('Local only · latest 100 events · cleared when this demo restarts.')}</p>
    <button type="button" onClick={events.refresh} data-agent-element="events-refresh" data-agent-role="button">{t('Refresh')}</button><p role="status">{events.status}</p>
    <ol aria-label={t('Recent events')}>{events.items.map(renderEvent)}</ol>
  </details>;
}
/** Fixed Array.map callback ABI supplies the disposable snapshot row key. */
const renderEvent = ((event: CaptureEvent, index: number) => {
  const time = eventTime({ event });
  return <li key={index}><strong>{event.kind} · {event.name}</strong> · <time dateTime={time.iso} title={time.iso}>{time.text}</time><p>{eventFields({ event })}</p></li>;
}) satisfies Parameters<CaptureEvent[]['map']>[0];
