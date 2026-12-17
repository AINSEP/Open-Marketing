import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { parse } from 'yaml';
import { releaseAssets } from '../../apps/desktop/electron-builder.config.mjs';

const repo = fileURLToPath(new URL('../..', import.meta.url));
const workflow = parse(readFileSync(join(repo, '.github/workflows/desktop-release.yml'), 'utf8'));
const { build, publish } = workflow.jobs;
const runs = ({ steps }) => steps.flatMap(({ run }) => run ? [run] : []);

it('runs on desktop-v tags and manual dispatch only', () => {
 expect(Object.keys(workflow.on).sort()).toEqual(['push', 'workflow_dispatch']);
 expect(workflow.on.push).toEqual({ tags: ['desktop-v*'] });
 expect(workflow.on.workflow_dispatch.inputs.tag.required).toBe(true);
});

it('builds the three installers on their own runners, with fixed asset names', () => {
 const { include } = build.strategy.matrix;
 expect(include.map(({ os }) => os)).toEqual(['macos-14', 'macos-15-intel', 'windows-latest']);
 expect(include.map(({ asset }) => asset).sort()).toEqual(Object.values(releaseAssets).sort());
 expect(build.strategy['fail-fast']).toBe(false);
});

it('builds the desktop snapshot the way desktop-build.yml does, then packages and smoke-tests', () => {
 const commands = runs(build);
 expect(commands).toContain('pnpm install --frozen-lockfile');
 expect(commands).toContain('pnpm --filter @open-marketing/server... --filter @open-marketing/studio... --filter @open-marketing/agent... --filter @open-marketing/desktop... build');
 expect(commands).toContain('pnpm om:build-plugins');
 expect(commands.join('\n').includes('pnpm om:package -- --node-dir')).toBe(true);
 const smoke = build.steps.find(({ run }) => run?.includes('desktop-smoke.mjs'));
 expect(smoke['timeout-minutes']).toBeLessThanOrEqual(10);
 expect(smoke.run).toContain('--installer');
});

it('signs only when all five secrets exist, and otherwise disables identity discovery', () => {
 const select = build.steps.find(({ name }) => name === 'Select signing');
 expect(Object.keys(select.env).sort()).toEqual(['APPLE_API_ISSUER', 'APPLE_API_KEY_ID', 'APPLE_API_KEY_P8', 'CSC_KEY_PASSWORD', 'CSC_LINK']);
 for (const secret of Object.keys(select.env)) expect(select.run).toContain(`[ -n "$${secret}" ]`);
 expect(select.run).toContain('APPLE_API_KEY=$RUNNER_TEMP/AuthKey.p8');
 expect(select.run).toContain('CSC_IDENTITY_AUTO_DISCOVERY=false');
 expect(select.run).not.toMatch(/^\s*echo "?\$/m);
});

it('publishes one release from the built installers, marked latest, with write access only there', () => {
 expect(workflow.permissions).toEqual({ contents: 'read' });
 expect(publish.permissions).toEqual({ contents: 'write' });
 expect(publish.needs).toBe('build');
 const release = runs(publish).join('\n');
 expect(release).toContain('gh release create');
 expect(release).toContain('gh release upload');
 expect(release).toContain('--clobber');
 expect(release.match(/--latest/g)).toHaveLength(2);
 for (const asset of Object.values(releaseAssets)) expect(release).toContain(asset);
});

it('never pushes a tag or merges', () => {
 expect(JSON.stringify(workflow)).not.toMatch(/git push|git tag|gh pr merge/);
});

const stage = build.steps.find(({ name }) => name === 'Stage the installer and its update files');
const mergeScript = 'development/scripts/merge-latest-mac.mjs';

it('gives each mac job a per-architecture manifest name, so the second job cannot overwrite the first', () => {
 expect(build.strategy.matrix.include.map(({ name, arch }) => `${name}:${arch}`)).toEqual(['mac-arm64:arm64', 'mac-x64:x64', 'windows-x64:x64']);
 expect(stage.run).toContain('cp latest-mac.yml "upload/latest-mac-$ARCH.yml"');
 expect(stage.run).not.toMatch(/cp latest-mac\.yml upload\/?\s*$/m);
 expect(stage.run).toContain('grep -q "url: $zip" latest-mac.yml');
});

it('uploads, from every build job, the installer plus the update zips, blockmaps and manifests', () => {
 expect(stage.run).toContain('cp "$ASSET" upload/');
 expect(stage.run).toContain('cp "$zip" "$zip.blockmap" upload/');
 expect(stage.run).toContain('cp latest.yml "$ASSET.blockmap" upload/');
 const upload = build.steps.find(({ uses }) => uses?.startsWith('actions/upload-artifact'));
 expect(upload.with.path).toBe('apps/desktop/release/upload/*');
 expect(build.steps.indexOf(stage)).toBeLessThan(build.steps.indexOf(upload));
});

it('merges both mac manifests into one latest-mac.yml before publishing, and refuses to publish without every update asset', () => {
 const release = runs(publish).join('\n');
 expect(release).toContain(`node ${mergeScript} assets/latest-mac.yml assets/latest-mac-arm64.yml assets/latest-mac-x64.yml`);
 expect(release.indexOf('merge-latest-mac.mjs')).toBeLessThan(release.indexOf('gh release create'));
 expect(release).toContain('rm assets/latest-mac-arm64.yml assets/latest-mac-x64.yml');
 expect(release).toContain('grep -q "url: Open-Marketing-mac-arm64.zip" assets/latest-mac.yml');
 expect(release).toContain('grep -q "url: Open-Marketing-mac-x64.zip" assets/latest-mac.yml');
 for (const name of ['Open-Marketing-mac-arm64.zip', 'Open-Marketing-mac-arm64.zip.blockmap', 'Open-Marketing-mac-x64.zip', 'Open-Marketing-mac-x64.zip.blockmap', 'latest-mac.yml', 'latest.yml', 'Open-Marketing-windows-x64.exe.blockmap']) {
  expect(release).toContain(name);
 }
 // gh release upload/create take assets/*, so the merged manifest, zips and blockmaps ride along with the installers.
 expect(release).toContain('gh release upload "$RELEASE_TAG" assets/*');
 expect(release).toContain('gh release create "$RELEASE_TAG" assets/*');
});

it('installs only what the merge needs in the write-access job, without install scripts or stored credentials', () => {
 const commands = runs(publish);
 expect(commands).toContain('pnpm install --frozen-lockfile --ignore-scripts --filter . --filter @open-marketing/studio');
 expect(publish.steps.find(({ uses }) => uses?.startsWith('actions/checkout')).with['persist-credentials']).toBe(false);
});
