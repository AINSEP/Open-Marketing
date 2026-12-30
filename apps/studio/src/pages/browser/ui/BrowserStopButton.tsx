import { useT } from '@jini-ai/ui';
import './browser.css';

/** Separate from the page: the approval dialog offers it on every screen, before the page's code loads. */
export function BrowserStopButton({ stop, disabled }: { stop: () => void; disabled?: boolean }) {
  const t = useT();
  return <button type="button" className="om-browser-big om-browser-stop" data-agent-element="browser-stop-all" onClick={stop} disabled={disabled}>{t('Stop all browser actions')}</button>;
}
