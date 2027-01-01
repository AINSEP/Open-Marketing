import { configureAudienceSms } from './audience-sms.mjs';
import { configureVendorCoverage } from './c1-vendors.mjs';
import { configureAdStatusCoverage } from './c1-ad-status.mjs';
import { configureOAuthAdCoverage } from './c1-oauth-ads.mjs';
import { configureHubspotCoverage } from './hubspot-coverage.mjs';

/** A verified local feed, with no image publisher port. */
function imageDestination({ scenario }) {
  const row = scenario === '45-image' ? {
    tool: 'fixture_image_review', connectionId: 'fixture-profile', accountId: 'fixture-location',
    revision: 'fixture-feed-v1', label: 'Fixture photo feed',
  } : null;
  return async () => ({ ok: true, value: row });
}

/** One exact fake sender-domain read. In particular /emails and every mutation still hit the
 * shared guard and fail the scenario even if a provider catches the refusal. */
function mailFixture({ fetch }) {
  const domain = { id: 'db38451e-cb05-4f67-8cb1-a4518bd3db06', name: 'example.test', status: 'verified', records: [] };
  /** @type {typeof globalThis.fetch} */
  const guarded = async (input, init) => {
    const request = new Request(input, init);
    if (request.method === 'GET' && request.headers.get('authorization') === 'Bearer fixture-only-key') {
      if (request.url === 'https://api.resend.com/domains?limit=100') return Response.json({ data: [domain] });
      if (request.url === 'https://api.resend.com/domains/' + domain.id) return Response.json(domain);
    }
    return fetch(input, init);
  };
  return guarded;
}

export function configureItem3({ io, config }) {
  io.agentPlugins.organicImageDestination = imageDestination(config);
  if (config.scenario === '44-connected') io.agentPlugins.fetch = mailFixture(io.agentPlugins);
  configureVendorCoverage({ plugins: io.agentPlugins, scenario: config.scenario });
  if (config.scenario === '92-sms') configureAudienceSms({ plugins: io.agentPlugins });
  configureHubspotCoverage({ plugins: io.agentPlugins, scenario: config.scenario });
  configureAdStatusCoverage({ io, scenario: config.scenario });
  configureOAuthAdCoverage({ io, scenario: config.scenario });
}
