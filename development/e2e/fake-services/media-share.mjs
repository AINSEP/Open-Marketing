import assert from 'node:assert/strict';

const provider = 'google-workspace';
const url = 'https://drive.example.test/file/e2e-video/view';

/** Fixture-only port. Each transition asserts its preceding provider effect. */
export function fakeMediaShare() {
  const uploaded = new Set();
  const published = new Set();
  return {
    oauth: new Map(),
    clients: new Map(),
    providers: [{
      id: provider, label: 'Google Drive', priority: 0, expiry: false,
      async upload({ operationId, filename, contentType, bytes }) {
        assert.equal(filename, 'e2e-video.mp4');
        assert.equal(contentType, 'video/mp4');
        assert(bytes.byteLength > 0);
        assert(!uploaded.has(operationId), 'Fixture uploaded the same operation twice');
        uploaded.add(operationId);
        return operationId;
      },
      async publish({ remoteRef }) {
        assert(uploaded.has(remoteRef), 'Fixture published before upload');
        assert(!published.has(remoteRef), 'Fixture published twice');
        published.add(remoteRef);
        return { url };
      },
      async revoke({ remoteRef, url: recorded }) {
        assert.equal(recorded, url);
        assert(published.delete(remoteRef), 'Fixture revoked a link that was not published');
      },
    }],
    connections: {
      async current() { return 'fixture-drive-account'; },
      async token({ connectionId }) {
        assert.equal(connectionId, 'fixture-drive-account');
        return { ok: true, value: 'fixture' };
      },
    },
  };
}
