import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Download } from 'playwright-core';
import { expect, it, vi } from 'vitest';
import { chromeMissing, launchChrome, saveChromeDownload } from '../src/chrome.js';

const launch = vi.hoisted(() => vi.fn());
vi.mock('playwright-core', () => ({ chromium: { launchPersistentContext: launch } }));

it('launches only the private visible profile and distinguishes missing Chrome from a broken profile', async () => {
  const profileRoot = await mkdtemp(join(tmpdir(), 'profile-'));
  try {
    const error = new Error("Chromium distribution 'chrome' is not found");
    launch.mockRejectedValue(error);
    await expect(launchChrome({ profileRoot })).rejects.toBe(error);
    const profile = join(profileRoot, 'chrome');
    expect(launch).toHaveBeenCalledWith(profile, expect.objectContaining({ chromiumSandbox: true, headless: false, channel: 'chrome' }));
    expect((await stat(profile)).isDirectory()).toBe(true);
    expect(chromeMissing({ error })).toBe(true);
    expect(chromeMissing({ error: new Error('Profile locked') })).toBe(false);
  } finally { await rm(profileRoot, { recursive: true }); }
});

it('stores only a safe leaf name and refuses empty, oversized and changed downloads', async () => {
  const profileRoot = await mkdtemp(join(tmpdir(), 'downloads-'));
  try {
    const saveAs = vi.fn();
    const download = { suggestedFilename: () => 'folder/plan 1.csv', saveAs } as unknown as Download;
    saveAs.mockImplementation(writeFixture);
    const result = await saveChromeDownload({ profileRoot, download });
    const path = saveAs.mock.calls[0]![0];
    expect(dirname(path)).toBe(join(profileRoot, 'downloads'));
    expect(path).toMatch(/-plan_1\.csv$/);
    expect(result).toMatchObject({ name: 'plan 1.csv', bytes: 3, state: 'completed' });
    expect(await result.openBytes({ maxBytes: 2 })).toBeNull();
    expect(await result.openBytes({ maxBytes: 3 })).toEqual(Buffer.from('csv'));
    await writeFile(path, 'changed');
    expect(await result.openBytes({ maxBytes: 10 })).toBeNull();
    saveAs.mockImplementation(writeEmpty);
    const empty = await saveChromeDownload({ profileRoot, download });
    expect(await empty.openBytes({ maxBytes: 10 })).toBeNull();
  } finally { await rm(profileRoot, { recursive: true }); }
});

// Playwright supplies the destination path positionally to Download.saveAs.
const writeFixture: Download['saveAs'] = path => writeFile(path, 'csv');
const writeEmpty: Download['saveAs'] = path => writeFile(path, '');

