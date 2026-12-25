// Preserve the injected Fetch ABI at the double's boundary.
/** @type {typeof fetch} */
export const publishingFetch = async (url, options) => publicationReply({ url, options });

/** Fixed receipts and routes. This double never dispatches a network request. */
function publicationReply({ url, options }) {
    const uri = new URL(String(url));
    const path = uri.pathname.replace(/^\/v\d+(?:\.\d+)?/, '');
    const routes = {
        'POST graph.facebook.com/456/media': { id: '789' },
        'GET graph.facebook.com/789': { status_code: 'FINISHED' },
        'GET graph.facebook.com/456/content_publishing_limit': {
            data: [{ quota_usage: 1, config: { quota_total: 100, quota_duration: 86400 } }],
        },
        'POST graph.facebook.com/456/media_publish': { id: '890' },
        'POST mybusiness.googleapis.com/accounts/123/locations/456/localPosts': {
            name: 'accounts/123/locations/456/localPosts/789', state: 'LIVE',
        },
    };
    const reply = routes[`${options?.method ?? 'GET'} ${uri.hostname}${path}`];
    return reply ? Response.json(reply) : new Response(null, { status: 404 });
}
