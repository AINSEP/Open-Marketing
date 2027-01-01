import { createHubspotFake } from './hubspot.mjs';

export const hubspotFixtureToken = 'synthetic-hubspot-e2e-token';
const hubspotOrigin = 'https://api.hubapi.com';

/** HubSpot scenarios: the real HubSpot plugin adapter talks to the in-memory CRM fake. Every other
 * host and every other scenario still reaches the shared fail-closed plugin fetch guard. */
export function configureHubspotCoverage({ plugins, scenario }) {
  if (!['85-hubspot', '92-crm'].includes(scenario)) return;
  const fake = createHubspotFake({ token: hubspotFixtureToken });
  const fallback = plugins.fetch;
  /** @type {typeof globalThis.fetch} */
  const guarded = async (input, init) => {
    const request = new Request(input, init);
    if (new URL(request.url).origin !== hubspotOrigin) return fallback(input, init);
    const body = request.method === 'GET' || request.method === 'DELETE' ? undefined : await request.text();
    return fake.fetch(request.url, { method: request.method, headers: Object.fromEntries(request.headers), ...(body ? { body } : {}) });
  };
  plugins.fetch = guarded;
}
