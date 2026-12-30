/** End to end: the built Studio in Chromium, real key events, Chromium's fake microphone playing a WAV through
 * Jini's real capture, and the real local server. Only the speech recognizer is stubbed. */
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { TranscriptionPort } from '@jini-ai/voice';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createFixture } from './boot-fixture.js';

const binary = process.env.OM_E2E_CHROMIUM ?? chromium.executablePath();
const studioRoot = fileURLToPath(new URL('../../studio/dist', import.meta.url));
// CI always has both; a missing one there must fail rather than skip.
const runnable = Boolean(process.env.CI) || (existsSync(binary) && existsSync(join(studioRoot, 'index.html')));

const rate = 48_000;
const toneHz = 1234;
const transcript = 'pause the summer campaign';

/** Three seconds of one tone, as 16-bit mono WAV. Chromium loops it as the microphone signal. */
function toneClip(): Buffer {
    const samples = rate * 3;
    const wav = Buffer.alloc(44 + samples * 2);
    wav.write('RIFF', 0); wav.writeUInt32LE(36 + samples * 2, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16);
    wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(rate, 24); wav.writeUInt32LE(rate * 2, 28);
    wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(samples * 2, 40);
    for (let index = 0; index < samples; index++) wav.writeInt16LE(Math.round(Math.sin(2 * Math.PI * toneHz * index / rate) * 16_000), 44 + index * 2);
    return wav;
}

/** Audible tenth-second windows of a recording, each with the share of its energy at one frequency
 * (Goertzel; 1 for a pure tone there). Silence before the device starts is left out. */
function audibleShares({ wavBuffer, hz }: { wavBuffer: Uint8Array; hz: number }): number[] {
    const wav = Buffer.from(wavBuffer);
    const sampleRate = wav.readUInt32LE(24);
    const window = Math.round(sampleRate / 10);
    const coefficient = 2 * Math.cos(2 * Math.PI * hz / sampleRate);
    const shares: number[] = [];
    for (let start = 44; start + window * 2 <= wav.length; start += window * 2) {
        let previous = 0, before = 0, energy = 0;
        for (let index = 0; index < window; index++) {
            const sample = wav.readInt16LE(start + index * 2);
            energy += sample * sample;
            [previous, before] = [sample + coefficient * previous - before, previous];
        }
        const power = previous * previous + before * before - coefficient * previous * before;
        if (Math.sqrt(energy / window) > 500) shares.push(2 * power / (window * energy));
    }
    return shares;
}

describe.runIf(runnable)('hold Space to dictate', () => {
    const recordings: Uint8Array[] = [];
    let fixture: Awaited<ReturnType<typeof createFixture>>;
    let browser: Browser;
    let folder: string;
    let studioUrl: string;
    let page: Page;

    beforeAll(async () => {
        const port: TranscriptionPort = { isAvailable: async () => ({ available: true }),
            transcribe: async ({ wavBuffer }) => { recordings.push(wavBuffer); return { text: transcript, elapsedMs: 1 }; } };
        fixture = await createFixture({});
        const started = await fixture.start({ io: { studioRoot, voicePorts: () => port } });
        if (!started.ok) throw new Error(started.error.message);
        studioUrl = started.value.studioUrl;
        folder = await mkdtemp(join(tmpdir(), 'om-voice-e2e-'));
        const clip = join(folder, 'clip.wav');
        await writeFile(clip, toneClip());
        browser = await chromium.launch({ executablePath: binary, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream',
            '--use-file-for-fake-audio-capture=' + clip] });
    }, 120_000);
    afterAll(async () => {
        await browser?.close();
        await fixture?.close();
        if (folder) await rm(folder, { recursive: true, force: true });
    });
    beforeEach(async () => {
        recordings.length = 0;
        await page?.context().close();
        const context = await browser.newContext();
        page = await context.newPage();
        await page.goto(studioUrl);
    });

    async function composerOn({ path }: { path: string }) {
        await page.goto(new URL(path, studioUrl).href);
        if (path !== '/chat') await page.getByRole('button', { name: /assistant/i }).first().click();
        const box = page.locator('textarea.jini-composer-input:visible');
        // The mic button shows once availability is known; hold-Space is bound with it.
        await page.getByRole('button', { name: 'Hold to talk' }).waitFor();
        await box.click();
        return box;
    }

    /** A held key as a keyboard sends it: keydown, repeated keydowns, then keyup. */
    async function holdSpace({ milliseconds }: { milliseconds: number }) {
        await page.keyboard.down('Space');
        for (let elapsed = 0; elapsed < milliseconds; elapsed += 50) {
            await page.waitForTimeout(50);
            await page.keyboard.down('Space');
        }
        await page.keyboard.up('Space');
    }

    it.each(['/chat', '/campaigns'])('puts the spoken words in the empty box on %s without sending them', async path => {
        const box = await composerOn({ path });
        await holdSpace({ milliseconds: 2000 });
        await expect.poll(() => box.inputValue()).toBe(transcript);
        expect(recordings).toHaveLength(1);
        // The clip reached the recognizer through getUserMedia and Jini's capture, not Chromium's default beep.
        const shares = audibleShares({ wavBuffer: recordings[0]!, hz: toneHz }).sort((left, right) => left - right);
        expect(shares.length).toBeGreaterThan(8);
        expect(shares[Math.floor(shares.length / 2)]).toBeGreaterThan(0.8);
    }, 60_000);

    it('does not record when the box already has text', async () => {
        const box = await composerOn({ path: '/chat' });
        await page.keyboard.type('hello');
        await holdSpace({ milliseconds: 1200 });
        await expect.poll(() => box.inputValue()).toMatch(/^hello +$/);
        await expect(page.getByRole('button', { name: 'Hold to talk' }).getAttribute('aria-pressed')).resolves.not.toBe('true');
        expect(recordings).toHaveLength(0);
    }, 60_000);

    it('types a space for a quick tap', async () => {
        const box = await composerOn({ path: '/chat' });
        await page.keyboard.down('Space');
        await page.keyboard.up('Space');
        await page.waitForTimeout(1000);
        expect(await box.inputValue()).toBe(' ');
        expect(recordings).toHaveLength(0);
    }, 60_000);
});
