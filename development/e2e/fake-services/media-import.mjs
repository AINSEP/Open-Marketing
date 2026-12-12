import { png } from './sites.mjs';

/** Fake only DNS and the pinned connection. The real client still checks egress policy,
 * and the real importer sniffs, decodes and stores the fixture bytes. */
export function mediaImportHttp({ fault, source }) {
  const { hostname, href } = new URL(source);
  const ip = '93.184.216.34';
  return {
    dns: {
      async resolve({ hostname: actual }) {
        if (actual !== hostname) throw fault({ message: 'Media fixture refused an unexpected hostname' });
        return [ip];
      },
    },
    transport: {
      async requestPinned({ request, peer }) {
        if (request.url !== href || request.method !== 'GET' || peer.ip !== ip ||
          peer.port !== 443 || peer.authority !== hostname || peer.tlsServerName !== hostname) {
          throw fault({ message: 'Media fixture refused an unexpected pinned request' });
        }
        return { status: 200, headers: { 'content-type': 'image/png' }, bodyText: '', bodyBytes: png };
      },
    },
  };
}
