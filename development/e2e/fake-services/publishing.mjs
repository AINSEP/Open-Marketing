/** Serve a bounded publishing sequence through an injected Fetch implementation. */
export function publishingFetch({ accountId, containerId, mediaId }) {
    const routes = new Map([
        ['POST /' + accountId + '/media', { id: containerId }],
        ['GET /' + containerId, { status_code: 'FINISHED' }],
        ['GET /' + accountId + '/content_publishing_limit',
            { data: [{ quota_usage: 0, config: { quota_total: 100, quota_duration: 86400 } }] }],
        ['POST /' + accountId + '/media_publish', { id: mediaId }],
    ]);
    /** @type {typeof globalThis.fetch} */
    const fetch = async (url, init) => {
        const path = new URL(String(url)).pathname.replace(/^\/v\d+\.\d+/, '');
        const reply = routes.get(init?.method + ' ' + path);
        return reply ? Response.json(reply) : new Response(null, { status: 404 });
    };
    return fetch;
}
