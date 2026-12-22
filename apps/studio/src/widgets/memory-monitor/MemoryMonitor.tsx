import { RemixIcon, useT } from '@jini-ai/ui';
import { ResourceTable } from '@jini-ai/ui/resource-monitor';
import { useNativeDialog } from '@jini-ai/ui-kit/react/native';
import type { StudioApiPort } from '../../shared/api/index.js';
import { useMemoryMonitor } from './memory-monitor.hooks.js';

type Monitor = ReturnType<typeof useMemoryMonitor>;

/** A quiet info row for the settings menu; the full breakdown opens in a dialog. Hidden when the API cannot report memory. */
export function MemoryMonitor(props: { api: StudioApiPort }) {
  const t = useT();
  const monitor = useMemoryMonitor({ api: props.api });
  if (!monitor.enabled) return null;
  return <>
    <button className="memory-chip" type="button" role="menuitem" tabIndex={-1} onClick={monitor.toggle} aria-label={monitor.chip.label} data-warning={monitor.chip.warning ? 'true' : undefined} aria-haspopup="dialog">
      <span>{t('Memory use')}</span><span className="memory-chip-text">{monitor.chip.text}</span>
    </button>
    {monitor.open && <MemoryDialog monitor={monitor} />}
  </>;
}

function MemoryDialog(props: { monitor: Monitor }) {
  const t = useT();
  const { table, close } = props.monitor;
  const modal = useNativeDialog({ open: true, title: t('Memory and CPU'), className: 'memory-dialog', onClose: close });
  return <dialog {...modal.props}>
    <h2 id={modal.titleId}>{t('Memory and CPU')}</h2>
    <div className="memory-dialog-body">
    <p className="memory-dialog-note">{t('Only Open Marketing\'s own processes are counted.')}</p>
    <ResourceTable groups={table.groups} labels={table.labels} format={table.format} onStop={close} classNames={{ visuallyHidden: 'visually-hidden' }} />
    </div>
    <button className="memory-dialog-close" type="button" onClick={close} aria-label={t('Close memory details')} title={t('Close memory details')}><RemixIcon name="close-line" /></button>
  </dialog>;
}
