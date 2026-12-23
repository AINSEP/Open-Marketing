import { useI18n, useT } from '@jini-ai/ui';
import { PluginProblem } from '../../../shared/ui/PluginProblem.js';
import { useOfficePage } from '../model/office.hooks.js';
import type { OfficePageProps } from '../model/office.hooks.js';
import { officeProblemTitle } from '../model/office.js';
import './office.css';

/** The Office agent plugin's Slides page, mounted from its trusted fragment. */
export function OfficePage(props: Omit<OfficePageProps, 'locale'>) {
  const t = useT();
  const { locale } = useI18n();
  const page = useOfficePage({ ...props, locale });
  return <div className="om-office" aria-busy={page.view.kind === 'loading'}>
    {page.view.kind === 'loading' && <p role="status">{t(props.piece ? 'Opening Office…' : 'Opening your slides…')}</p>}
    {page.view.kind === 'failed' && <PluginProblem className="om-office__problem"
      title={officeProblemTitle({ code: page.view.error.code, off: page.view.off, piece: props.piece, t })}
      error={page.view.error} off={page.view.off} onRetry={page.retry} />}
    <div ref={page.container} className="om-office__plugin" hidden={page.view.kind === 'failed'} />
  </div>;
}
