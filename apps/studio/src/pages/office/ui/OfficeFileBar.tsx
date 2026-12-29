import { HeaderActionsMenu, Icon, useT, type IconName } from '@jini-ai/ui';
import { TabStrip } from '@jini-ai/ui/tab-strip';
import '@jini-ai/ui/styles/header-actions-menu.css';
import type { OfficeHeader, OfficeHeaderAction } from '../model/office-header.js';
import type { OfficePiece } from '../model/office-piece.js';
import { officeFileKey, useOfficeFileBar, type OpenOfficeFile } from '../model/office-tabs.hooks.js';

const icons: Record<OfficePiece, IconName> = { docs: 'file-text', spreadsheet: 'grid', pdf: 'file' };
const listLabels: Record<OfficePiece, string> = { docs: 'All documents', spreadsheet: 'All spreadsheets', pdf: 'All PDFs' };

/** One thin row above an open file: the list, every open file, and this file's commands. */
export function OfficeFileBar({ piece, file, header }: { piece: OfficePiece; file: string; header: OfficeHeader | null }) {
  const t = useT();
  const bar = useOfficeFileBar({ piece, file, header });
  const listLabel = t(listLabels[piece]);
  return <div className="om-office__bar" ref={bar.barRef} onWheel={bar.scrollTabs}>
    <TabStrip className="om-office__tabs" ariaLabel={listLabel} activeTabId={bar.active} onActivate={bar.onActivate} onClose={bar.onClose}
      onReorder={bar.onReorder} closeIcon={<Icon name="close" size={14} />}
      tabs={[{ id: bar.allFiles, title: listLabel, closable: false, draggable: false, content: <TabLabel icon="folder-outline" text={listLabel} /> },
        ...bar.files.map(fileTab)]} />
    {header?.message && <span className="om-office__message" role="status">{header.message}</span>}
    {header && bar.renaming && <input className="om-office__rename" name="title" aria-label={t('Document title')} defaultValue={header.title}
      maxLength={200} autoFocus onKeyDown={bar.renameKey} onBlur={bar.stopRename} />}
    {header && !bar.renaming && <div className="om-office__actions">
      {header.rename && <BarButton icon="pencil" label={t('Rename')} run={bar.startRename} />}
      {header.icons.map(barButton)}
      <HeaderActionsMenu label={t('More actions')} groups={[header.menu.map(menuAction)]} />
    </div>}
  </div>;
}

function fileTab(item: OpenOfficeFile) {
  return { id: officeFileKey(item), title: item.title, content: <TabLabel icon={icons[item.piece]} text={item.title || '…'} /> };
}

function barButton({ id, icon, label, run, disabled }: OfficeHeaderAction) {
  return <BarButton key={id} icon={icon} label={label} run={run} disabled={disabled} />;
}

function menuAction({ id, label, icon, disabled, run }: OfficeHeaderAction) {
  return { id, label, icon: menuIcon({ icon }), disabled, onClick: run };
}

function menuIcon({ icon }: Pick<OfficeHeaderAction, 'icon'>): IconName {
  return icon === 'undo' ? 'history' : icon;
}

function TabLabel({ icon, text }: { icon: IconName; text: string }) {
  return <><Icon name={icon} size={15} /><span>{text}</span></>;
}

function BarButton({ icon, label, run, disabled }: { icon: OfficeHeaderAction['icon']; label: string; run(): void; disabled?: boolean }) {
  return <button type="button" className="om-office__action" title={label} aria-label={label} disabled={disabled} onClick={run}>{icon === 'undo' ? <UndoGlyph /> : <Icon name={icon} size={16} />}</button>;
}

function UndoGlyph() {
  return <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M9 14 4 9l5-5M4 9h10.5a5.5 5.5 0 0 1 0 11H11" />
  </svg>;
}
