/** Jini owns refresh coordination; OM supplies sealed storage and the shared credential lease. */
import { createTokenRefresher, OAuthError } from '@jini-ai/oauth';
import type { OAuthTokenSet } from '@jini-ai/oauth';
import type { CallContext, Outcome } from '@open-marketing/contracts';
import type { CredentialLockPort, CredentialRepoPort, SecretSealerPort } from './ports.js';
import type { CredentialRecord, SealedSecret } from './types.js';
import { readStoredTokens } from './jini-oauth-common.js';

/** Broker already holds the connection lock; the separate refresh lease also fences other coordinators.
 * Persist rotation through the repository before Jini releases any access token; broker rechecks it.
 * @complexity Fixed sealed reads/CAS writes and one refresh; no polling or retry in this host.
 */
export async function coordinateCredentialRefresh(required: { context: CallContext; record: CredentialRecord; repo: CredentialRepoPort;
  sealer: SecretSealerPort; leases: CredentialLockPort; now(): number; run(): Promise<Outcome<SealedSecret>> }): Promise<Outcome<SealedSecret>> {
  let rotated: SealedSecret | undefined;
  let leaseId: string | undefined;
  let releaseFailed = false;
  const reference = { ...required.record.reference, version: required.record.reference.version + 1 };
  const coordinator = createTokenRefresher({ clock: { nowMs: required.now }, sleep: async () => { throw refreshFailure(); }, port: {
    async load() { return decode({ sealer: required.sealer, record: required.record }); },
    async refresh() {
      const result = await required.run();
      if (!result.ok) throw new OAuthError({ code: result.error.code === 'unauthenticated' ? 'OAUTH_INVALID_GRANT' : 'OAUTH_PROVIDER_UNREACHABLE', message: 'Credential refresh unavailable', operatorAction: 'Reconnect the provider' });
      rotated = result.value;
      return decode({ sealer: required.sealer, record: { ...required.record, reference, secret: rotated } });
    },
    async persist() {
      if (!rotated) throw refreshFailure();
      const result = await required.repo.store({ context: required.context, reference, secret: rotated, pluginId: required.record.summary.pluginId });
      if (!result.ok) throw refreshFailure();
    },
    async markNeedsReauth() {
      const marked = await required.repo.requireReconnect({ context: required.context, connectionId: reference.connectionId });
      if (!marked.ok) throw refreshFailure();
    },
    async tryAcquireRefreshLease() {
      const lease = await required.leases.acquire({ reference: { ...reference, connectionId: 'refresh.' + reference.connectionId } });
      if (!lease.ok) throw refreshFailure();
      leaseId = lease.value.lockId;
      return true;
    },
    async releaseRefreshLease() {
      if (!leaseId) throw refreshFailure();
      const result = await required.leases.release({ lockId: leaseId });
      if (!result.ok) { releaseFailed = true; throw refreshFailure(); }
    },
  } }, { refreshSkewMs: 3600000 });
  await coordinator.getAccessToken({ key: reference.connectionId });
  if (!rotated || releaseFailed) throw refreshFailure();
  return { ok: true, value: rotated };
}

/** Decode only authenticated ciphertext at the host port; foreign tokens never leave the broker. */
async function decode(required: { sealer: SecretSealerPort; record: CredentialRecord }): Promise<OAuthTokenSet> {
  const opened = await required.sealer.open({ reference: required.record.reference, secret: required.record.secret });
  if (!opened.ok) throw refreshFailure();
  const parsed = readStoredTokens({ plaintext: opened.value });
  if (!parsed.ok || !parsed.value) throw refreshFailure();
  return parsed.value;
}
function refreshFailure(): OAuthError {
  return new OAuthError({ code: 'OAUTH_PROVIDER_UNREACHABLE', message: 'Credential refresh unavailable', operatorAction: 'Reconnect the provider' });
}
