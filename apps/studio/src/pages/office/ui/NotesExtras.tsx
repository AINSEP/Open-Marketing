import type { RefObject } from 'react';
import { useT } from '@jini-ai/ui';
import { Button } from '@jini-ai/ui-kit/react';
import { studioAdminKit } from '../../../shared/ui/admin-kit.js';
import { useNotesLeaveGuard, useNotesTrash } from '../model/notes-extras.hooks.js';
import type { OfficePageProps } from '../model/office.hooks.js';

type ExtrasProps = Pick<OfficePageProps, 'api' | 'runtime' | 'session'> & { container: RefObject<Element | null> };

/** What Jini's Notes page lacks: a question before unsaved typing is lost, and the Trash. */
export function NotesExtras(props: ExtrasProps) {
  const t = useT();
  const guard = useNotesLeaveGuard(props);
  const { ConfirmDialog } = studioAdminKit.components;
  return <>
    <ConfirmDialog open={guard.open} title={t('Discard changes?')} confirmLabel={t('Discard changes')} cancelLabel={t('Keep editing')}
      actionAccessibleNames={{ confirm: t('Discard changes'), cancel: t('Keep editing') }} agentMayConfirm={false}
      onConfirm={guard.confirm} onCancel={guard.keep} />
    <NotesTrash {...props} />
  </>;
}

function NotesTrash(props: ExtrasProps) {
  const t = useT();
  const trash = useNotesTrash(props);
  return <section className="om-office__trash">
    <Button variant="secondary" onPress={trash.toggle}>{t('Trash')}</Button>
    {trash.open && trash.notes?.length === 0 && <p>{t('Trash is empty.')}</p>}
    {trash.open && <ul>{trash.notes?.map(note => <li key={note.id}>
      <span>{note.title}</span>
      <Button variant="secondary" onPress={trash.restore.bind(null, { id: note.id })}>{t('Restore')}</Button>
    </li>)}</ul>}
    {trash.error && <p role="alert">{trash.error}</p>}
  </section>;
}
