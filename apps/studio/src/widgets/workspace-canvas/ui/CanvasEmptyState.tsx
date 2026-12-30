import { useT } from '@jini-ai/ui';
import type { ReactElement } from "react";
import type { CanvasEmptyStateModel } from "./WorkspaceCanvas.hooks.js";

/** Shared first-use presentation; existing canvas classes supply ui-theme tokens.
 * Opening the assistant uses the shell's callback and does not submit a request.
 */
export function CanvasEmptyState(props: { readonly model: CanvasEmptyStateModel; readonly onOpenChat: () => void }): ReactElement {
  const t = useT();
  return <article className="canvas-card canvas-empty" data-shell-surface="card" aria-label={t('Get started')}>
    <div className="canvas-card-body">
      <p role="status">{t(props.model.message)}</p>
      <p><a href={props.model.href}>{t(props.model.linkLabel)}</a></p>
      <button type="button" className="primary-button" onClick={props.onOpenChat}>{t(props.model.assistantLabel)}</button>
    </div>
  </article>;
}
