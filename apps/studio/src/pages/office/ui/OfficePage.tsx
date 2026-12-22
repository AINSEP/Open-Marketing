import { useI18n, useT } from '@jini-ai/ui';
import { Button } from '@jini-ai/ui-kit/react';
import type { AppError } from '@open-marketing/contracts';
import { useOfficePage } from '../model/office.hooks.js';
import type { OfficePageProps } from '../model/office.hooks.js';
import './office.css';

/** The Office agent plugin's Slides page, mounted from its trusted fragment. */
export function OfficePage(props: Omit<OfficePageProps, 'locale'>) {
  const t = useT();
  const { locale } = useI18n();
  const page = useOfficePage({ ...props, locale });
  return <div className="om-office" aria-busy={page.view.kind === 'loading'}>
    {page.view.kind === 'loading' && <p role="status">{t(props.piece ? 'Opening Office…' : 'Opening your slides…')}</p>}
    {page.view.kind === 'failed' && <OfficeProblem error={page.view.error} off={page.view.off} piece={props.piece} retry={page.retry} />}
    <div ref={page.container} className="om-office__plugin" hidden={page.view.kind === 'failed'} />
  </div>;
}

/** The typed error keeps its own text and code, so an owner can report exactly what failed. */
function OfficeProblem({ error, off, piece, retry }: { error: AppError; off: boolean; piece?: OfficePageProps['piece']; retry(): void }) {
  const t = useT();
  const title = () => {
    if (error.code === 'expired') return t('Office is taking longer than usual.');
    if (piece) return t('Office could not open.');
    return off ? t('Turn on the Office agent plugin to make slide decks here.') : t('Your slides could not open.');
  };
  return <section className="settings-card om-office__problem" role="note">
    <p>{title()}</p>
    <p className="om-office__detail"><code>{error.code}</code> {error.message}</p>
    {off && <a href="#/addons/agent-plugins">{t('Open Agent Plugins')}</a>}
    <Button variant="secondary" onPress={retry}>{t('Try again')}</Button>
  </section>;
}
