import { expect, it } from 'vitest';
import { mediaShareLinkSchema } from '../src/index.js';

it('returns a validation error for an invalid share URL', () => {
    const link = { provider: 'storage', url: 'https://example.test/shared/file' };
    expect(mediaShareLinkSchema.safeParse(link)).toEqual({ success: true, data: link });

    const invalid = mediaShareLinkSchema.safeParse({ ...link, url: 'not a URL' });
    expect(invalid.error?.issues).toContainEqual(expect.objectContaining({ path: ['url'] }));
    expect(mediaShareLinkSchema.safeParse({ ...link, url: 'http://example.test/shared/file' }).success).toBe(false);
});
