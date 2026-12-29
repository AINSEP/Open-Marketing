import { useI18n, useT } from '@jini-ai/ui';
import { PluginProblem } from '../../../shared/ui/PluginProblem.js';
import { useOfficePage } from '../model/office.hooks.js';
import type { OfficePageProps } from '../model/office.hooks.js';
import { officeProblemTitle } from '../model/office.js';
import { NotesExtras } from './NotesExtras.js';
import { officePieceRoute } from '../model/office-piece.js';
import { useOfficeProblem } from '../model/office-problem.hooks.js';
import { OfficeFileBar } from './OfficeFileBar.js';
import { OfficeProblemToast } from './OfficeProblemToast.js';
import './office.css';
import './office-lists.css';

/** The Office agent plugin's Slides page, mounted from its trusted fragment. */
export function OfficePage(props: Omit<OfficePageProps, 'locale'>) {
  const t = useT();
  const { locale } = useI18n();
  const page = useOfficePage({ ...props, locale });
  const route = props.piece ? officePieceRoute({ piece: props.piece, hash: page.address }) : undefined;
  // Notes keeps Jini's own page around an open note: the file tab row is for documents, spreadsheets and PDFs.
  const barPiece = props.piece === 'notes' ? undefined : props.piece;
  const file = barPiece ? route?.params?.ref : undefined;
  const failure = useOfficeProblem({ container: page.container, address: page.address, header: page.header, reopen: page.retry });
  return <div className="om-office" data-view={file ? 'editor' : undefined} aria-busy={page.view.kind === 'loading'}>
    {barPiece && file && <OfficeFileBar piece={barPiece} file={file} header={page.header} />}
    {page.view.kind === 'loading' && <p role="status">{t(props.piece ? 'Opening Office…' : 'Opening your slides…')}</p>}
    {page.view.kind === 'failed' && <PluginProblem className="om-office__problem"
      title={officeProblemTitle({ code: page.view.error.code, off: page.view.off, piece: props.piece, t })}
      error={page.view.error} off={page.view.off} onRetry={page.retry} />}
    <div ref={page.container} className="om-office__plugin" hidden={page.view.kind === 'failed'} />
    {props.piece === 'notes' && page.view.kind !== 'failed' && <NotesExtras {...props} container={page.container} />}
    {failure.problem && <OfficeProblemToast problem={failure.problem} dismiss={failure.dismiss} />}
  </div>;
}
