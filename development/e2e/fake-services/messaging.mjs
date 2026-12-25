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
