/** One button that links the chosen ad account, then what happened. */
import { accountLinkView, type AccountLinkModel } from './account-link.hooks.js';
import type { Translate } from './ad-choices.hooks.js';

export function AccountLink({ link, translate, agentHandle }: { link: AccountLinkModel; translate: Translate; agentHandle: string }) {
  const view = accountLinkView({ link, translate });
  return <>
    {view.sentence && <p className="measure-help" role={link.status === 'failed' ? 'alert' : 'status'}>{view.sentence}</p>}
    {view.button && <button type="button" className="primary-button" data-agent-element={agentHandle}
      disabled={link.status === 'linking'} onClick={link.link}>{view.button}</button>}
  </>;
}
