// In-memory HubSpot CRM v3 fake for the plugin adapter and e2e. Synthetic data only, no network.
const origin = 'https://api.hubapi.com';
export const fakeHubspotToken = 'synthetic-hubspot-fixture-token';
const failure = { status: 'error' };

function json({ status, body }) { return new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }); }
function view({ row }) { return { id: row.id, properties: { ...row.properties } }; }
function create({ state, table, properties }) {
  const row = { id: String(state.nextId++), properties: { ...properties } };
  table.set(row.id, row);
  return row;
}
function listPage({ rows, url }) {
  const limit = Number(url.searchParams.get('limit') ?? 10);
  const after = Number(url.searchParams.get('after') ?? 0);
  const rest = [...rows.values()].filter(row => Number(row.id) > after);
  const slice = rest.slice(0, limit);
  return json({ status: 200, body: { results: slice.map(row => view({ row })), ...(rest.length > slice.length ? { paging: { next: { after: slice.at(-1).id } } } : {}) } });
}
function search({ state, body }) {
  const query = String(body.query).toLowerCase();
  const hits = [...state.contacts.values()].filter(row => Object.values(row.properties).some(value => String(value).toLowerCase().includes(query)));
  return json({ status: 200, body: { total: hits.length, results: hits.slice(0, body.limit).map(row => view({ row })) } });
}
function createContact({ state, body }) {
  const email = body.properties.email;
  if ([...state.contacts.values()].some(row => row.properties.email === email)) return json({ status: 409, body: { ...failure, category: 'CONFLICT' } });
  return json({ status: 201, body: view({ row: create({ state, table: state.contacts, properties: body.properties }) }) });
}
function upsert({ state, body }) {
  const results = [];
  for (const entry of body.inputs) {
    const row = [...state.contacts.values()].find(candidate => candidate.properties.email === entry.id) ?? create({ state, table: state.contacts, properties: {} });
    Object.assign(row.properties, entry.properties);
    results.push(view({ row }));
  }
  return json({ status: 200, body: { status: 'COMPLETE', results } });
}
function logNote({ state, body }) {
  const note = { id: String(state.nextId++), properties: body.properties, associations: body.associations };
  state.notes.push(note);
  return json({ status: 201, body: { id: note.id, properties: body.properties } });
}
function patch({ table, match, body }) {
  const row = table.get(match[1]);
  if (!row) return json({ status: 404, body: failure });
  Object.assign(row.properties, body.properties);
  return json({ status: 200, body: view({ row }) });
}
function patchContact({ state, match, body }) { return patch({ table: state.contacts, match, body }); }
function patchDeal({ state, match, body }) { return patch({ table: state.deals, match, body }); }
function remove({ state, match }) { return state.contacts.delete(match[1]) ? new Response(null, { status: 204 }) : json({ status: 404, body: failure }); }

const routes = [
  ['GET', /^\/account-info\/v3\/details$/, () => json({ status: 200, body: { portalId: 4242, timeZone: 'UTC' } })],
  ['GET', /^\/crm\/v3\/objects\/contacts$/, ({ state, url }) => listPage({ rows: state.contacts, url })],
  ['GET', /^\/crm\/v3\/objects\/deals$/, ({ state, url }) => listPage({ rows: state.deals, url })],
  ['POST', /^\/crm\/v3\/objects\/contacts\/search$/, search],
  ['POST', /^\/crm\/v3\/objects\/contacts$/, createContact],
  ['POST', /^\/crm\/v3\/objects\/contacts\/batch\/upsert$/, upsert],
  ['POST', /^\/crm\/v3\/objects\/notes$/, logNote],
  ['PATCH', /^\/crm\/v3\/objects\/contacts\/(\d+)$/, patchContact],
  ['PATCH', /^\/crm\/v3\/objects\/deals\/(\d+)$/, patchDeal],
  ['DELETE', /^\/crm\/v3\/objects\/contacts\/(\d+)$/, remove],
];
function route({ state, method, url, body }) {
  for (const [verb, pattern, handler] of routes) {
    const match = verb === method ? pattern.exec(url.pathname) : null;
    if (match) return handler({ state, url, body, match });
  }
  return json({ status: 404, body: { ...failure, message: 'Unknown fixture route' } });
}
function seed({ state }) {
  create({ state, table: state.contacts, properties: { firstname: 'Ada', lastname: 'Lovelace', email: 'ada@example.test', hs_lead_status: 'NEW' } });
  create({ state, table: state.contacts, properties: { firstname: 'Grace', lastname: 'Hopper', email: 'grace@example.test', hs_lead_status: 'OPEN' } });
  create({ state, table: state.deals, properties: { dealname: 'Fixture renewal', amount: '1200', dealstage: 'appointmentscheduled' } });
}
function serve({ state, token, request }) {
  const url = new URL(String(request.input));
  const method = request.init.method ?? 'GET';
  const body = typeof request.init.body === 'string' ? JSON.parse(request.init.body) : undefined;
  const authorization = new Headers(request.init.headers).get('authorization');
  state.calls.push({ method, path: url.pathname + url.search, body, authorized: authorization === 'Bearer ' + token });
  if (url.origin !== origin) return json({ status: 404, body: failure });
  if (authorization !== 'Bearer ' + token) return json({ status: 401, body: { ...failure, category: 'INVALID_AUTHENTICATION' } });
  return route({ state, method, url, body });
}

/** Create a fresh fake. `fetch` matches the platform ABI; `state` exposes rows and the call log for assertions. */
export function createHubspotFake({ token = fakeHubspotToken } = {}) {
  const state = { contacts: new Map(), deals: new Map(), notes: [], calls: [], nextId: 100 };
  seed({ state });
  /** @type {typeof globalThis.fetch} */
  const fetchFake = async (input, init) => serve({ state, token, request: { input, init: init ?? {} } });
  return { state, fetch: fetchFake };
}
