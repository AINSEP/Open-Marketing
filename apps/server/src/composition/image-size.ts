/** Pixel size from an image header (PNG, JPEG, GIF, WebP), without decoding pixels.
 * Vendor-neutral: used to report a saved image's intrinsic width and height to the assistant.
 * @example imageSize({ bytes }) // { width: 1024, height: 1024 } or undefined
 * @complexity O(n) for JPEG segment walk, O(1) otherwise; n <= bytes.length.
 */
export type ImageSize = { readonly width: number; readonly height: number };

const readers: readonly ((bytes: Uint8Array) => ImageSize | undefined)[] = [png, gif, webp, jpeg];

export function imageSize(required: { bytes: Uint8Array }): ImageSize | undefined {
  for (const read of readers) {
    const size = read(required.bytes);
    if (size) return size.width > 0 && size.height > 0 ? size : undefined;
  }
  return undefined;
}

const ascii = ({ bytes, at, text }: { bytes: Uint8Array; at: number; text: string }) => bytes.length >= at + text.length && [...text].every((char, i) => bytes[at + i] === char.charCodeAt(0));
const view = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

function png(bytes: Uint8Array): ImageSize | undefined {
  if (bytes.length < 24 || bytes[0] !== 0x89 || !ascii({ bytes, at: 1, text: 'PNG' }) || !ascii({ bytes, at: 12, text: 'IHDR' })) return undefined;
  return { width: view(bytes).getUint32(16), height: view(bytes).getUint32(20) };
}

function gif(bytes: Uint8Array): ImageSize | undefined {
  if (bytes.length < 10 || !ascii({ bytes, at: 0, text: 'GIF8' })) return undefined;
  return { width: view(bytes).getUint16(6, true), height: view(bytes).getUint16(8, true) };
}

function webp(bytes: Uint8Array): ImageSize | undefined {
  if (bytes.length < 30 || !ascii({ bytes, at: 0, text: 'RIFF' }) || !ascii({ bytes, at: 8, text: 'WEBP' })) return undefined;
  const data = view(bytes);
  if (ascii({ bytes, at: 12, text: 'VP8 ' })) return { width: data.getUint16(26, true) & 0x3fff, height: data.getUint16(28, true) & 0x3fff };
  if (ascii({ bytes, at: 12, text: 'VP8L' })) {
    const bits = data.getUint32(21, true);
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
  }
  if (!ascii({ bytes, at: 12, text: 'VP8X' })) return undefined;
  const uint24 = ({ at }: { at: number }) => data.getUint16(at, true) + (data.getUint8(at + 2) << 16);
  return { width: uint24({ at: 24 }) + 1, height: uint24({ at: 27 }) + 1 };
}

/** Walk JPEG segments to the first start-of-frame marker (C0-CF, except C4, C8 and CC). */
function jpeg(bytes: Uint8Array): ImageSize | undefined {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return undefined;
  const data = view(bytes);
  for (let at = 2; at + 9 <= bytes.length && bytes[at] === 0xff;) {
    const marker = bytes[at + 1]!;
    // A JPEG marker may be preceded by any number of 0xff fill bytes.
    if (marker === 0xff) {
      at++;
      continue;
    }
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { width: data.getUint16(at + 7), height: data.getUint16(at + 5) };
    at += 2 + data.getUint16(at + 2);
  }
  return undefined;
}
