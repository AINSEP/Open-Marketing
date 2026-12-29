import { useI18n, useT } from '@jini-ai/ui';
import type { AppError } from '@open-marketing/contracts';
import { PluginProblem } from '../../../shared/ui/PluginProblem.js';
import { useCalendarPage } from '../model/calendar.hooks.js';
import type { CalendarPageProps } from '../model/calendar.hooks.js';
import './calendar.css';

/** The Calendar agent plugin's own page, mounted from its trusted fragment. Everything the calendar shows
 * comes from the om_calendar_* tools; the chat dock's calendar writes refresh it in place. */
export function CalendarPage(props: Omit<CalendarPageProps, 'locale'>) {
  const t = useT();
  const { locale } = useI18n();
  const page = useCalendarPage({ ...props, locale });
  return <div className="om-calendar" aria-busy={page.view.kind === 'loading'}>
    {page.view.kind === 'loading' && <p role="status">{t('Opening the calendar…')}</p>}
    {page.view.kind === 'failed' && <PluginProblem className="om-calendar__problem" title={problemTitle({ t, error: page.view.error, off: page.view.off })}
      error={page.view.error} off={page.view.off} onRetry={page.retry} />}
    <div ref={page.container} className="om-calendar__plugin" hidden={page.view.kind === 'failed'} />
  </div>;
}

function problemTitle({ t, error, off }: { t: ReturnType<typeof useT>; error: AppError; off: boolean }) {
  if (error.code === 'expired') return t('The calendar is taking longer than usual.');
  return off ? t('Turn on the Calendar agent plugin to plan posts here.') : t('The calendar could not open.');
}
