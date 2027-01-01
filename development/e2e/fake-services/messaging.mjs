/** An injected Fetch implementation with fixed, bounded provider replies. */
export function messagingFetch({ recipient, accountSid, messageSid }) {
    /** @type {typeof globalThis.fetch} */
    const fetch = async (url, init) => {
        const endpoint = `${init?.method} ${url}`;
        const routes = {
            [`GET https://lookups.twilio.com/v2/PhoneNumbers/${encodeURIComponent(recipient)}`]:
                { valid: true, phone_number: recipient, country_code: 'US' },
            'GET https://pricing.twilio.com/v1/Messaging/Countries/US':
                { price_unit: 'USD', outbound_sms_prices: [{ prices: [{ current_price: '0.005' }] }] },
            [`POST https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Messages.json`]:
                { sid: messageSid, account_sid: accountSid, to: recipient },
        };
        const reply = routes[endpoint];
        return reply ? Response.json(reply) : new Response(null, { status: 404 });
    };
    return fetch;
}

// Preserve the injected Fetch ABI for one synthetic provider acceptance.
/** @type {typeof globalThis.fetch} */
export const mailFetch = async (url, init) => init?.method === 'POST' && String(url) === 'https://api.resend.com/emails'
    ? Response.json({ id: 'fixture-mail-receipt' }) : new Response(null, { status: 404 });

/** Exact template lookup and provider acceptance, through the injected Fetch ABI. */
export function templateMessageFetch({ accountId, phoneNumberId, messageId, recipient, template }) {
    /** @type {typeof globalThis.fetch} */
    const fetch = async (url, init) => {
        const uri = new URL(String(url));
        if (uri.origin !== 'https://graph.facebook.com') return new Response(null, { status: 404 });
        const path = uri.pathname.replace(/^\/v\d+\.\d+/, '');
        const routes = {
            ['GET /' + accountId + '?fields=currency']: { currency: 'USD' },
            ['GET /' + accountId + '/message_templates?name=' + template.name]: {
                data: [{ id: '904', name: template.name, language: template.language, status: 'APPROVED', category: 'MARKETING' }],
            },
            ['POST /' + phoneNumberId + '/messages']: { messaging_product: 'whatsapp',
                contacts: [{ input: recipient.slice(1), wa_id: recipient.slice(1) }], messages: [{ id: messageId }] },
        };
        const field = uri.searchParams.get('fields') === 'currency' ? '?fields=currency' :
            uri.searchParams.has('name') ? '?name=' + uri.searchParams.get('name') : '';
        const reply = routes[init?.method + ' ' + path + field];
        return reply ? Response.json(reply) : new Response(null, { status: 404 });
    };
    return fetch;
}

// Only the configured SES region can accept the fixture alert.
/** @type {typeof globalThis.fetch} */
export const sesFetch = async (url, init) => init?.method === 'POST' &&
    String(url) === 'https://email.eu-west-1.amazonaws.com/v2/email/outbound-emails'
    ? Response.json({ MessageId: 'accepted-alert' }) : new Response(null, { status: 404 });
