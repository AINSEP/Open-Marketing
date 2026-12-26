import { describe, expect, it } from 'vitest';
import { toolImageOutputSchema } from '@open-marketing/contracts';
import { convertPictureOutcome, fitFederatedImage } from '../src/composition/addon-federation-pictures.js';
import { compactToolPicture } from '../src/composition/tool-picture.js';

const png1x1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const undecodable = Buffer.from('not a picture').toString('base64');

describe('addon federation picture conversion', () => {
  it('converts an external result with image, text, json and extra media to the strict tool picture output', async () => {
    const outcome = {
      ok: true as const,
      value: {
        operationId: 'op-1',
        status: 'succeeded' as const,
        content: [
          { type: 'text', text: 'Caption' },
          { type: 'image', mimeType: 'image/png', data: png1x1 },
          { type: 'json', data: { slide: 1 } },
          { type: 'image', mimeType: 'image/png', data: png1x1 },
          { type: 'audio', mimeType: 'audio/wav', data: 'YXVkaW8=' },
          { type: 'resource', resource: { uri: 'https://fixture.invalid/note', text: 'Attached note' } },
          { type: 'resource', resource: { uri: 'https://fixture.invalid/bin', blob: 'ZmlsZQ==' } },
        ],
      },
    };
    const converted = await convertPictureOutcome({ outcome });
    expect(converted.ok).toBe(true);
    if (!converted.ok) return;
    const parsed = toolImageOutputSchema.parse(converted.value);
    expect(parsed.image.mimeType).toBe('image/jpeg');
    expect(parsed.text).toBe([
      'Caption',
      '{"slide":1}',
      'Another picture was returned and is not shown.',
      'An audio clip was returned and is not shown.',
      'Attached note',
      'A binary file was returned and is not shown.',
    ].join('\n'));
  });

  it('includes status: failed in text when the external call failed', async () => {
    const outcome = {
      ok: true as const,
      value: {
        operationId: 'op-2',
        status: 'failed' as const,
        content: [
          { type: 'image', mimeType: 'image/png', data: png1x1 },
          { type: 'text', text: 'Upstream error' },
        ],
      },
    };
    const converted = await convertPictureOutcome({ outcome });
    expect(converted.ok).toBe(true);
    if (!converted.ok) return;
    const parsed = toolImageOutputSchema.parse(converted.value);
    expect(parsed.text).toContain('status: failed');
    expect(parsed.text).toContain('Upstream error');
  });

  it('returns the exact same reference when a result has no image or has another shape', async () => {
    const noImage = { operationId: 'op-3', status: 'succeeded', content: [{ type: 'text', text: 'Only text' }] };
    const noImageOutcome = { ok: true as const, value: noImage };
    const keptNoImage = await convertPictureOutcome({ outcome: noImageOutcome });
    expect(keptNoImage).toBe(noImageOutcome);
    if (keptNoImage.ok) expect(keptNoImage.value).toBe(noImage);

    const otherShape = { artifactId: 'art-1', kind: 'image' };
    const otherOutcome = { ok: true as const, value: otherShape };
    const keptOther = await convertPictureOutcome({ outcome: otherOutcome });
    expect(keptOther).toBe(otherOutcome);
    if (keptOther.ok) expect(keptOther.value).toBe(otherShape);

    const failedOutcome = { ok: false as const, error: { code: 'unavailable' as const, message: 'Offline', retryable: false } };
    expect(await convertPictureOutcome({ outcome: failedOutcome })).toBe(failedOutcome);
  });

  it('returns the original value unchanged when the picture cannot be decoded or text leaves no room', async () => {
    const badImage = {
      operationId: 'op-4',
      status: 'succeeded',
      content: [{ type: 'image', mimeType: 'image/png', data: undecodable }],
    };
    const badOutcome = { ok: true as const, value: badImage };
    const keptBad = await convertPictureOutcome({ outcome: badOutcome });
    expect(keptBad).toBe(badOutcome);
    if (keptBad.ok) expect(keptBad.value).toBe(badImage);

    const hugeText = {
      operationId: 'op-5',
      status: 'succeeded',
      content: [
        { type: 'image', mimeType: 'image/png', data: png1x1 },
        { type: 'text', text: 'x'.repeat(70000) },
      ],
    };
    const hugeOutcome = { ok: true as const, value: hugeText };
    const keptHuge = await convertPictureOutcome({ outcome: hugeOutcome });
    expect(keptHuge).toBe(hugeOutcome);
    if (keptHuge.ok) expect(keptHuge.value).toBe(hugeText);
  });

  it('supports maxBytes and returns failures instead of throwing on undecodable pictures', async () => {
    const bad = await compactToolPicture({ content: [{ type: 'image', mimeType: 'image/png', data: undecodable }] });
    expect(bad.ok).toBe(false);

    const tight = await compactToolPicture({ content: [{ type: 'image', mimeType: 'image/png', data: png1x1 }] }, { maxBytes: 10 });
    expect(tight.ok).toBe(false);

    const fitted = await fitFederatedImage({ mimeType: 'image/png', data: png1x1, maxBytes: 20000 });
    expect(fitted?.mimeType).toBe('image/jpeg');
    expect(fitted?.data.length).toBeGreaterThan(0);

    expect(await fitFederatedImage({ mimeType: 'image/png', data: undecodable, maxBytes: 20000 })).toBeUndefined();
  });
});
