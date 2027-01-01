import type { AppError, Outcome, ToolImageOutput } from '@open-marketing/contracts';
import { toolOutputMaxBytes } from '../om-tool-schema.js';
import { catalogImagePipeline } from './catalog.js';

type PictureBlock = { type: 'image'; mimeType: string; data: string } | { type: 'text'; text: string };
const sourceMaxPixels = 40_000_000;
/** Sharpest first. The last one fits any slide, even a full-bleed photo. */
const pictureSizes = [{ width: 960, quality: 82 }, { width: 960, quality: 60 }, { width: 720, quality: 60 }, { width: 480, quality: 50 }, { width: 320, quality: 40 }];

/** Shrink a tool's picture until it fits in an ordinary tool result, which the agent shows to the model as an image.
 * @example await compactToolPicture({ content: [{ type: 'image', mimeType: 'image/png', data }, { type: 'text', text: 'Slide 1 of 4.' }] })
 * @complexity At most five JPEG encodes of one picture.
 */
export async function compactToolPicture(
    { content }: { content: readonly PictureBlock[] },
    optional?: { maxBytes?: number },
): Promise<Outcome<ToolImageOutput>> {
    const image = content.find(block => block.type === 'image');
    if (!image) return pictureFailure({ message: 'The tool returned no picture.' });
    const text = content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n');
    const bytes = Buffer.from(image.data, 'base64');
    const maxBytes = optional?.maxBytes ?? toolOutputMaxBytes;
    for (const size of pictureSizes) {
        const data = await jpeg({ bytes, ...size });
        if (!data) return pictureFailure({ message: 'The picture could not be decoded.' });
        const output = { image: { mimeType: 'image/jpeg' as const, data }, text };
        if (Buffer.byteLength(JSON.stringify(output)) <= maxBytes) return { ok: true, value: output };
    }
    return pictureFailure({ message: 'The picture and its notes are too large to show.' });
}

async function jpeg({ bytes, width, quality }: { bytes: Uint8Array; width: number; quality: number }): Promise<string | undefined> {
    let pipeline: ReturnType<typeof catalogImagePipeline> | undefined;
    try {
        pipeline = catalogImagePipeline({ bytes, maxPixels: sourceMaxPixels });
        const output = await pipeline.resize({ width, withoutEnlargement: true }).flatten({ background: '#ffffff' }).jpeg({ quality }).toBuffer();
        return output.toString('base64');
    } catch { /* Image previews are optional and must not replace the tool result. */
        return undefined;
    } finally {
        pipeline?.destroy();
    }
}

function pictureFailure({ message }: { message: string }): { ok: false; error: AppError } {
    return { ok: false, error: { code: 'unavailable', message, retryable: false } };
}
