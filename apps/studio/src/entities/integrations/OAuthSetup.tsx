import type { credentialPluginStatusSchema } from '@open-marketing/contracts';
import type { z } from 'zod';
import { useT } from '@jini-ai/ui';

const instructions = {
  client_required: 'Save the required app configuration below before signing in.',
  callback_unavailable: 'The server has no OAuth callback URL. Ask the server administrator to finish callback setup.',
  provider_unavailable: 'This server has no OAuth provider for this add-on. Ask the server administrator to enable it.',
};

/** Local setup readiness is not proof that the provider accepts the callback or grants account access. */
export function OAuthSetup({ preflight }: { preflight: z.infer<typeof credentialPluginStatusSchema>['preflight'] }) {
  const t = useT();
  if (!preflight) return null;
  return <div>
    <p>{t(preflight.status === 'ready_to_sign_in' ? 'Ready to sign in' : instructions[preflight.reason])}</p>
    {preflight.callbackUrl && <p><span>{t('Register this exact callback URL in your provider’s app settings.')}</span> <code>{preflight.callbackUrl}</code></p>}
  </div>;
}

/** The clipboard fallback also works in a host that does not allow browser pop-ups. */
export function OAuthHandoff({ url, name, copyLink }: { url: string; name: string; copyLink(): void }) {
  const t = useT();
  return <>
    <a href={url} target="_blank" rel="noopener noreferrer">{t('Continue to {name}', { name })}</a>
    <button type="button" onClick={copyLink}>{t('Copy sign-in link')}</button>
  </>;
}
