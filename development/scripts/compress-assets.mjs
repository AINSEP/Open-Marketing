import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { brotliCompressSync, constants } from 'node:zlib';

/** Text files whose name carries a content hash, so the packed copy can never belong to another version. */
const packable = /-[\w-]{8}\.(?:js|css|svg|ttf)$/;
/** Below this a packed copy saves less than the extra file is worth. */
const smallestBytes = 1024;

/** Put a Brotli copy (`name.br`) beside each built text file. The server sends it to browsers that accept it,
 * so nothing is compressed while somebody waits. Returns the names it packed.
 * @param {{ folder: string }} required
 * @returns {string[]} */
export function compressAssets({ folder }) {
    return readdirSync(folder).filter(name => packable.test(name)).filter(name => {
        const bytes = readFileSync(join(folder, name));
        if (bytes.length < smallestBytes) return false;
        const packed = brotliCompressSync(bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: 9, [constants.BROTLI_PARAM_SIZE_HINT]: bytes.length } });
        if (packed.length >= bytes.length) return false;
        writeFileSync(join(folder, name + '.br'), packed);
        return true;
    });
}
