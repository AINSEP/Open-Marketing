import { useT } from '@jini-ai/ui';
import { eventFields, eventTime, useEvents } from './Events.hooks.js';
import type { CaptureEvent } from '@open-marketing/contracts';
import './events.css';
import type { StudioApiPort, StudioMetric, StudioRuntime } from '../../shared/api/index.js';

/** Disposable local demo using the shell's existing Settings tokens and accessible controls. */
export function Events(props: { api: StudioApiPort; runtime: StudioRuntime; server?: StudioMetric }) {
  const t = useT();
  const events = useEvents(props);
  return <section className="settings-card dev-events" aria-label={t('Developer')} data-agent-element="settings-developer">
    {props.server && <div className="dev-events-server"><h2>{t(props.server.label)}</h2><p>{t(props.server.value)}</p><p className="muted">{t(props.server.detail)}</p></div>}
    <header className="dev-events-head">
      <div><h2>{t('Local events')}</h2><p className="muted">{t('Local only · latest 100 events · cleared when this demo restarts.')}</p></div>
      <button type="button" onClick={events.refresh} data-agent-element="events-refresh" data-agent-role="button">{t('Refresh')}</button>
    </header>
    <p role="status" className="muted">{events.status}</p>
    <ol className="dev-events-list" aria-label={t('Recent events')}>{events.items.map(renderEvent)}</ol>
  </section>;
}
/** Fixed Array.map callback ABI supplies the disposable snapshot row key. */
const renderEvent = ((event: CaptureEvent, index: number) => {
  const time = eventTime({ event });
  return <li key={index}><div className="dev-event-line"><strong>{event.name}</strong><span className="dev-event-kind">{event.kind}</span><time dateTime={time.iso}>{time.text}</time></div><p className="muted">{eventFields({ event })}</p></li>;
}) satisfies Parameters<CaptureEvent[]['map']>[0];
