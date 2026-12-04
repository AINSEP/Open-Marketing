import { useT } from '@jini-ai/ui';
import { ApprovalCard } from '../../../features/approve/index.js';
import { useShareConnection, type ShareConnectionInput } from './ShareConnection.hooks.js';

export function ShareConnection(input: ShareConnectionInput) {
    const t = useT();
    const flow = useShareConnection(input);
    return <section className="media-share-actions">
        <button type="button" onClick={flow.signIn} disabled={!flow.canSignIn || flow.busy || flow.awaitingOperation}>
            {t('Connect {name}', { name: input.provider.label })}
        </button>
        {flow.challenge && <a href={flow.challenge.authorizationUrl} target="_blank" rel="noopener noreferrer">
            {t('Continue to {name}', { name: input.provider.label })}
        </a>}
        {flow.configured === false && flow.requiresClient && <p>
            {t('Client configuration required')}{' '}
            <a href="#/addons/agent-plugins" onClick={input.close}>{t('Agent Plugins')}</a>
        </p>}
        {flow.notice && <p role="status">{t(flow.notice)}</p>}
        {flow.browserError && <p role="alert">{t('Could not open sign-in')}</p>}
        {flow.error && <p role="alert">{t(flow.error)}</p>}
        {flow.card && <ApprovalCard card={flow.card} api={input.api} runtime={input.runtime} sample={false} onDecision={flow.refresh} />}
    </section>;
}
