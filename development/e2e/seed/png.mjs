import { deflateSync } from 'node:zlib';

const table = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
/** @param {{ bytes: Buffer }} required */
const crc = ({ bytes }) => (bytes.reduce((c, byte) => table[(c ^ byte) & 255] ^ (c >>> 8), 0xffffffff) ^ 0xffffffff) >>> 0;
const u32 = ({ value }) => { const out = Buffer.alloc(4); out.writeUInt32BE(value); return out; };
const chunk = ({ type, data }) => {
  const named = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  return Buffer.concat([u32({ value: data.length }), named, u32({ value: crc({ bytes: named }) })]);
};

/** A two-tone RGB image of any shape; `tone` keeps every file's bytes different. */
export function png({ width, height, tone }) {
  const row = Buffer.alloc(1 + width * 3);
  for (let x = 0; x < width; x++) {
    const light = x % 80 < 40 ? 0 : 60;
    row.set([(tone * 37 + light) & 255, (tone * 91 + light) & 255, (tone * 53 + 120) & 255], 1 + x * 3);
  }
  const header = Buffer.concat([u32({ value: width }), u32({ value: height }), Buffer.from([8, 2, 0, 0, 0])]);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk({ type: 'IHDR', data: header }),
    chunk({ type: 'IDAT', data: deflateSync(Buffer.concat(Array(height).fill(row))) }),
    chunk({ type: 'IEND', data: Buffer.alloc(0) })]);
}
