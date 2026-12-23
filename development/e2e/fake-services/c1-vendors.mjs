const graph = 'https://graph.facebook.com';
const twilioAccount = 'AC' + '1'.repeat(32);
const twilioService = 'MG' + '2'.repeat(32);

// The real plugin adapters still issue and decode these requests. Match the synthetic account
// and request shape at the injected fetch boundary. No fixture supplies a tool result directly.
function instagramReads() {
  return {
    [graph + '/me/accounts']: { data: [{ id: '456', name: 'Fixture Page',
      instagram_business_account: { id: '789', username: 'fixture_studio' } }] },
    [graph + '/803']: { status_code: 'FINISHED' },
    [graph + '/789/content_publishing_limit']: { data: [{ quota_usage: 3, config: { quota_total: 25, quota_duration: 86400 } }] },
    [graph + '/804/insights']: { data: [{ name: 'reach', period: 'lifetime', values: [{ value: 42 }] }] },
  };
}

// The only vendor writes any vendor fixture answers. Everything else reaches the refusing guard.
function instagramPublishWrites() {
  return {
    [graph + '/789/media']: { id: '803' },
    [graph + '/789/media_publish']: { id: '804' },
  };
}

function twilioReads() {
  return {
    ['https://api.twilio.com/2010-04-01/Accounts/' + twilioAccount + '.json']: { sid: twilioAccount, status: 'active', type: 'Trial' },
    ['https://messaging.twilio.com/v1/Services/' + twilioService]: { sid: twilioService, account_sid: twilioAccount,
      use_inbound_webhook_on_number: true, smart_encoding: false },
  };
}

function whatsappReads() {
  return {
    [graph + '/902']: { id: '902', name: 'Fixture WhatsApp', account_review_status: 'APPROVED' },
    [graph + '/902/phone_numbers']: { data: [{ id: '903', verified_name: 'Fixture Sender', quality_rating: 'GREEN' }] },
    [graph + '/902/message_templates']: { data: [{ id: '904', name: 'fixture_receipt', language: 'en_US', status: 'APPROVED', category: 'UTILITY' }] },
  };
}

function endpoint({ url }) {
  const { origin, pathname } = new URL(url);
  return origin + (origin === graph ? pathname.replace(/^\/v\d+\.\d+\//, '/') : pathname);
}

/** Other operations fall through to the shared fail-closed fetch guard. */
export function configureVendorCoverage({ plugins, scenario }) {
  const fixtures = { '64-instagram': instagramReads, '65-twilio': twilioReads, '66-whatsapp': whatsappReads, '99-publish': instagramReads };
  const reads = Object.hasOwn(fixtures, scenario) && fixtures[scenario]();
  if (!reads) return;
  const writes = scenario === '99-publish' ? instagramPublishWrites() : {};
  const fallback = plugins.fetch;
  /** @type {typeof globalThis.fetch} */
  const guarded = (input, init) => {
    const request = new Request(input, init);
    const key = endpoint(request);
    if (request.method === 'GET' && Object.hasOwn(reads, key)) return Promise.resolve(Response.json(reads[key]));
    if (request.method === 'POST' && Object.hasOwn(writes, key)) return Promise.resolve(Response.json(writes[key]));
    return fallback(input, init);
  };
  plugins.fetch = guarded;
}
