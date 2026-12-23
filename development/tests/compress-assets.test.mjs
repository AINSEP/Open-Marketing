import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { brotliDecompressSync } from 'node:zlib';
import { expect, it } from 'vitest';
import { compressAssets } from '../scripts/compress-assets.mjs';

it('packs large hashed text files and leaves the rest alone', () => {
  const folder = mkdtempSync(join(tmpdir(), 'om-pack-'));
  try {
    const text = 'const label = "Open Marketing";\n'.repeat(200);
    for (const name of ['index-BLUvuZdU.js', 'index-BLUvuZdU.js.map', 'photo-AAAAAAAA.png', 'plain.js']) writeFileSync(join(folder, name), text);
    writeFileSync(join(folder, 'tiny-BBBBBBBB.css'), 'a{}');
    expect(compressAssets({ folder })).toEqual(['index-BLUvuZdU.js']);
    expect(readdirSync(folder).filter(name => name.endsWith('.br'))).toEqual(['index-BLUvuZdU.js.br']);
    expect(brotliDecompressSync(readFileSync(join(folder, 'index-BLUvuZdU.js.br'))).toString()).toBe(text);
  } finally { rmSync(folder, { recursive: true, force: true }); }
});
