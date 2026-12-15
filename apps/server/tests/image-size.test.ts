import { expect, it } from 'vitest';
import { imageSize } from '../src/composition/image-size.js';

const bytes = ({ parts }: { parts: (number[] | string)[] }) => Uint8Array.from(parts.flatMap(part => typeof part === 'string' ? [...part].map(char => char.charCodeAt(0)) : part));

it('reads intrinsic width and height from PNG, GIF, WebP and JPEG headers without decoding', () => {
  expect(imageSize({ bytes: bytes({ parts: [[0x89], 'PNG', [13, 10, 26, 10, 0, 0, 0, 13], 'IHDR', [0, 0, 4, 0, 0, 0, 3, 0]] }) })).toEqual({ width: 1024, height: 768 });
  expect(imageSize({ bytes: bytes({ parts: ['GIF89a', [0x80, 2, 0xe0, 1]] }) })).toEqual({ width: 640, height: 480 });
  expect(imageSize({ bytes: bytes({ parts: ['RIFF', [0, 0, 0, 0], 'WEBPVP8X', [10, 0, 0, 0, 0, 0, 0, 0, 0xff, 3, 0, 0xff, 4, 0]] }) })).toEqual({ width: 1024, height: 1280 });
  expect(imageSize({ bytes: bytes({ parts: ['RIFF', [0, 0, 0, 0], 'WEBPVP8 ', [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x20, 3, 0x58, 2]] }) })).toEqual({ width: 800, height: 600 });
  const jpeg = bytes({ parts: [[0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 11, 8, 0x05, 0xa0, 0x04, 0x38, 3]] });
  expect(imageSize({ bytes: jpeg })).toEqual({ width: 1080, height: 1440 });
  expect(imageSize({ bytes: bytes({ parts: ['not an image at all'] }) })).toBeUndefined();
  expect(imageSize({ bytes: bytes({ parts: [[0x89], 'PNG', [13, 10, 26, 10, 0, 0, 0, 13], 'IHDR', [0, 0, 0, 0, 0, 0, 3, 0]] }) })).toBeUndefined();
});
