import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { parse } from 'yaml';
import { createRequire } from 'node:module';
import { mergeLatestMac } from '../scripts/merge-latest-mac.mjs';
import { desktopBuilderConfig, releaseAssets } from '../../apps/desktop/electron-builder.config.mjs';

const repo = fileURLToPath(new URL('../..', import.meta.url));
const workflow = parse(readFileSync(join(repo, '.github/workflows/desktop-release.yml'), 'utf8'));
const { plan, build, gate, publish } = workflow.jobs;
const runs = ({ steps }) => steps.flatMap(({ run }) => run ? [run] : []);

it('runs on desktop-v tags and manual dispatch only', () => {
 expect(Object.keys(workflow.on).sort()).toEqual(['push', 'workflow_dispatch']);
 expect(workflow.on.push).toEqual({ tags: ['desktop-v*'] });
 expect(workflow.on.workflow_dispatch.inputs.tag.required).toBe(true);
});

function planMatrix({ platforms }) {
 const directory = mkdtempSync(join(tmpdir(), 'om-desktop-matrix-'));
 const output = join(directory, 'output');
 try {
  execFileSync('bash', ['-ec', plan.steps[0].run], {
   cwd: repo, env: { ...process.env, PLATFORMS: platforms, GITHUB_OUTPUT: output },
  });
  return JSON.parse(readFileSync(output, 'utf8').trim().slice('matrix='.length));
 } finally {
  rmSync(directory, { recursive: true });
 }
}

it('builds the three installers on their own runners, with fixed asset names', () => {
 const include = planMatrix({ platforms: 'all' });
 expect(build.needs).toBe('plan');
 expect(build.strategy.matrix.include).toBe('${{ fromJSON(needs.plan.outputs.matrix) }}');
 expect(include.map(({ os }) => os)).toEqual(['macos-15', 'macos-15-intel', 'windows-2022']);
 expect(include.map(({ asset }) => asset).sort()).toEqual(Object.values(releaseAssets).sort());
 expect(build.strategy['fail-fast']).toBe(false);
});

it.each([
 ['mac', ['mac-arm64', 'mac-x64']],
 ['windows', ['windows-x64']],
])('builds only the requested %s installers', (platforms, names) => {
 expect(planMatrix({ platforms }).map(({ name }) => name)).toEqual(names);
});

it.each([
 ['-win-test', 'windows', 'false', 0],
 ['-win-test', 'windows', 'true', 1],
 ['-win-test', 'mac', 'false', 1],
 ['-wrong', 'windows', 'false', 1],
 ['', 'all', 'true', 0],
])('checks release tag suffix %j for %s with publish=%s', (suffix, platforms, publishInput, status) => {
 const { version } = JSON.parse(readFileSync(join(repo, 'apps/desktop/package.json'), 'utf8'));
 const step = build.steps.find(({ name }) => name === 'Tag matches the desktop version');
 const result = spawnSync('bash', ['-ec', step.run], {
  cwd: repo, env: { ...process.env, RELEASE_TAG: 'desktop-v' + version + suffix, PLATFORMS: platforms, PUBLISH: publishInput },
 });
 expect(result.status).toBe(status);
});

it('builds the desktop snapshot the way desktop-build.yml does, then packages and smoke-tests', () => {
 const commands = runs(build);
 expect(commands).toContain('pnpm install --frozen-lockfile');
 expect(commands).toContain('pnpm --filter @open-marketing/server... --filter @open-marketing/studio... --filter @open-marketing/agent... --filter @open-marketing/desktop... build');
 expect(commands).toContain('pnpm om:build-charts');
 expect(commands).toContain('pnpm om:build-plugins');
 expect(commands.join('\n').includes('pnpm om:package -- --node-dir')).toBe(true);
 const smoke = build.steps.find(({ run }) => run?.includes('desktop-smoke.mjs'));
 expect(smoke['timeout-minutes']).toBe(20);
 expect(build['timeout-minutes']).toBe("${{ matrix.name == 'mac-x64' && 80 || 60 }}");
 expect(smoke.run).toContain('--installer');
});

it('raises the macOS open-file limit before packaging, so signing does not hit EMFILE', () => {
 const lines = build.steps.find(({ name }) => name === 'Package the installer').run.trim().split('\n');
 expect(lines[0]).toContain('ulimit -n "$(sysctl -n kern.maxfilesperproc)"');
 expect(lines.at(-1)).toContain('pnpm om:package -- --node-dir');
});

it('signs only when all five secrets exist, and otherwise disables identity discovery', () => {
 const select = build.steps.find(({ name }) => name === 'Select signing');
 expect(Object.keys(select.env).sort()).toEqual(['APPLE_API_ISSUER', 'APPLE_API_KEY_ID', 'APPLE_API_KEY_P8', 'CSC_KEY_PASSWORD', 'CSC_LINK']);
 for (const secret of Object.keys(select.env)) expect(select.run).toContain(`[ -n "$${secret}" ]`);
 expect(select.run).toContain('APPLE_API_KEY=$RUNNER_TEMP/AuthKey.p8');
 expect(select.run).toContain('CSC_IDENTITY_AUTO_DISCOVERY=false');
 expect(select.run).not.toMatch(/^\s*echo "?\$/m);
});

it('creates one DRAFT release from the built installers, with write access only in the jobs that need it', () => {
 expect(workflow.permissions).toEqual({ contents: 'read' });
 expect(build.permissions).toBeUndefined();
 expect(publish.permissions).toEqual({ contents: 'write' });
 expect(publish.needs).toEqual(['build', 'gate']);
 const release = runs(publish).join('\n');
 expect(release).toContain('gh release create');
 expect(release).toContain('gh release upload');
 expect(release).toContain('--clobber');
 expect(release).toMatch(/gh release create .* --draft /);
 // Nothing in the job that uploads makes the release public or latest.
 expect(release).not.toMatch(/--latest|--draft=false|--prerelease=false/);
 expect(release).toMatch(/already published; refusing to replace/);
 for (const asset of Object.values(releaseAssets)) expect(release).toContain(asset);
});

it('publishes only after the gate says the tagged commit is green', () => {
 expect(gate.needs).toBe('build');
 expect(gate.if).toBe(publish.if);
 expect(gate['continue-on-error']).toBeUndefined();
 expect(gate.permissions).toEqual({ actions: 'read', contents: 'read' });
 expect(runs(gate)).toEqual(['node development/scripts/release-gate.mjs']);
 // Without a status function GitHub skips these when the gate fails.
 expect(publish.if).not.toMatch(/always\(|cancelled\(|failure\(/);
 expect(workflow.jobs['verify-mac'].needs).toBe('publish');
 expect(workflow.jobs.finalize.needs).toContain('publish');
});

it('never pushes a tag or merges', () => {
 expect(JSON.stringify(workflow)).not.toMatch(/git push|git tag|gh pr merge/);
});

const stage = build.steps.find(({ name }) => name === 'Stage the installer and its update files');
const mergeScript = 'development/scripts/merge-latest-mac.mjs';

it('gives each mac job a per-architecture manifest name, so the second job cannot overwrite the first', () => {
 expect(planMatrix({ platforms: 'all' }).map(({ name, arch }) => `${name}:${arch}`)).toEqual(['mac-arm64:arm64', 'mac-x64:x64', 'windows-x64:x64']);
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

const verifyMac = workflow.jobs['verify-mac'];
const finalize = workflow.jobs.finalize;

it('signs the mac build with entitlements, a signed DMG and the hardened runtime, and stays unsigned-but-working without secrets', () => {
 const select = build.steps.find(({ name }) => name === 'Select signing');
 expect(select.run).toContain('CSC_IDENTITY_AUTO_DISCOVERY=false');
 const signedOnly = build.steps.filter(({ run }) => run?.includes('stapler') || run?.includes('spctl') || run?.includes('notarytool'));
 expect(signedOnly.length).toBeGreaterThanOrEqual(2);
 for (const step of signedOnly) expect(step.if).toBe("runner.os == 'macOS' && env.OM_SIGN == '--sign'");
});

it('notarizes and staples the DMG with retry, then checks .app and DMG with spctl and stapler validate before the smoke test', () => {
 const notarize = build.steps.find(({ name }) => name === 'Notarize and staple the DMG');
 const verify = build.steps.find(({ name }) => name === 'Verify macOS signature, notarization and Gatekeeper');
 expect(notarize.run).toContain('xcrun notarytool submit');
 expect(notarize.run).toContain('= Accepted');
 expect(notarize.run).toContain('apps/desktop/scripts/stapler-retry.sh staple "$dmg"');
 for (const target of ['"$app"', '"$dmg"']) {
  expect(verify.run).toContain(`xcrun stapler validate ${target}`);
  expect(verify.run).toContain('spctl -a -vvv');
 }
 expect(verify.run).toContain('spctl -a -vvv -t exec "$app"');
 expect(verify.run).toContain('spctl -a -vvv -t open --context context:primary-signature "$dmg"');
 expect(verify.run).toContain('apps/desktop/scripts/stapler-retry.sh staple "$app"');
 const smoke = build.steps.findIndex(({ run }) => run?.includes('desktop-smoke.mjs'));
 expect(build.steps.indexOf(notarize)).toBeLessThan(build.steps.indexOf(verify));
 expect(build.steps.indexOf(verify)).toBeLessThan(smoke);
});

it('ships a stapler retry script that retries both actions and fails when every try fails', () => {
 const script = readFileSync(join(repo, 'apps/desktop/scripts/stapler-retry.sh'), 'utf8');
 expect(script).toContain('xcrun stapler "$action" "$file"');
 expect(script).toContain('for attempt in 1 2 3 4 5');
 expect(script).toMatch(/exit 1\s*$/);
});

it('lists every installer and update file in SHA256SUMS.txt and verifies it with shasum -a 256 -c', () => {
 expect(stage.run).toContain('sums $(ls | sort) > ');
 const release = runs(publish).join('\n');
 expect(release).toContain('shasum -a 256 -c "$part"');
 expect(release).toContain('> SHA256SUMS.txt && shasum -a 256 -c SHA256SUMS.txt');
 // The sums are written after the manifest merge so latest-mac.yml is covered, and before the upload.
 expect(release.indexOf('merge-latest-mac.mjs')).toBeLessThan(release.indexOf('> SHA256SUMS.txt'));
 expect(release.indexOf('> SHA256SUMS.txt')).toBeLessThan(release.indexOf('gh release create'));
 const upload = build.steps.find(({ uses }) => uses?.startsWith('actions/upload-artifact'));
 expect(upload.with.path).toBe('apps/desktop/release/upload/*'); // the per-job .part files ride along
 expect(runs(verifyMac).join('\n')).toContain('shasum -a 256 -c SHA256SUMS.txt');
});

it('publishes the draft only after the mac verification passes, and only then', () => {
 expect(verifyMac.needs).toBe('publish');
 expect(verifyMac['runs-on']).toBe('macos-15');
 expect(runs(verifyMac).join('\n')).toContain('gh release download "$RELEASE_TAG"');
 expect(runs(verifyMac).join('\n')).toContain('xcrun stapler validate "$dmg"');
 expect(runs(verifyMac).join('\n')).toContain('spctl -a -vvv -t open --context context:primary-signature "$dmg"');
 expect(finalize.needs).toEqual(['publish', 'verify-mac', 'build']);
 expect(runs(finalize).slice(1)).toEqual(['gh release edit "$RELEASE_TAG" --draft=false --latest']);
 const publishing = Object.entries(workflow.jobs).filter(([, job]) => runs(job).join('\n').includes('--draft=false')).map(([name]) => name);
 expect(publishing).toEqual(['finalize']);
});

// Exercise the shipped provider with an entirely in-memory GitHub feed. The filenames
// come from the builder templates, independently of the workflow's upload lists.
const desktopRequire = createRequire(new URL('../../apps/desktop/package.json', import.meta.url));
const { GitHubProvider } = desktopRequire('electron-updater/out/providers/GitHubProvider');
const version = '1.2.3';
const tag = `desktop-v${version}`;
const releases = '/AINSEP/Open-Marketing/releases';

function updatePayload({ platform, arch }) {
 const config = desktopBuilderConfig({ platform, arch, sign: false });
 const mac = platform === 'darwin';
 const target = mac ? config.mac : config.win;
 if (mac) expect(target.target).toContain('zip');
 else expect(target.target).toContainEqual({ target: 'nsis', arch: [arch] });
 const url = target.artifactName.replace('${arch}', arch).replace('${ext}', mac ? 'zip' : 'exe');
 if (mac) expect(stage.run).toContain('zip="' + url.replace(arch, "$ARCH") + '"');
 else expect(url).toBe(releaseAssets["win32-x64"]);
 const sha512 = Buffer.alloc(64, arch.length).toString('base64');
 const text = JSON.stringify({ version, files: [{ url, sha512, size: 10 }], path: url, sha512, minimumSystemVersion: '22.0.0' });
 return { label: arch, url, text };
}

it.each([
 { platform: 'darwin', manifest: 'latest-mac.yml', arches: ['arm64', 'x64'] },
 { platform: 'win32', manifest: 'latest.yml', arches: ['x64'] },
])('resolves the published $platform manifest, payloads and blockmaps under the exact desktop tag', async ({ platform, manifest, arches }) => {
 const inputs = arches.map(arch => updatePayload({ platform, arch }));
 const yaml = platform === 'darwin' ? mergeLatestMac({ inputs }).text : inputs[0].text;
 const download = `${releases}/download/${tag}/`;
 const responses = new Map([
  [`${releases}.atom`, `<feed><entry><link href="https://github.com${releases}/tag/${tag}"/><title>Desktop</title><content>Notes</content></entry></feed>`],
  [`${releases}/latest`, JSON.stringify({ tag_name: tag })],
  [download + manifest, yaml],
 ]);
 const executor = { request: async ({ hostname, path }) => {
  expect(hostname).toBe('github.com');
  expect(responses.has(path)).toBe(true);
  return responses.get(path);
 } };
 const [feed] = desktopBuilderConfig({ platform, arch: 'x64', sign: false }).publish;
 expect(feed.provider).toBe('github');
 const provider = new GitHubProvider(feed, { allowPrerelease: false }, { platform, executor });
 const info = await provider.getLatestVersion();
 expect(info.version).toBe(version);
 const files = provider.resolveFiles(info);
 expect(files.map(({ url }) => url.pathname).sort()).toEqual(inputs.map(({ url }) => download + url).sort());
 const release = runs(publish).join('\n');
 expect(release).toContain(manifest);
 for (const { url } of files) {
  const [, blockmap] = provider.getBlockMapFiles(url, '1.2.2', version);
  expect(blockmap.pathname).toBe(url.pathname + '.blockmap');
  expect(release).toContain(blockmap.pathname.slice(download.length));
  expect(release.split(/[\s"]/)).toContain(url.pathname.slice(download.length));
 }
});

it.each(['publish', 'finalize'])('checks the build output before %s can modify a release', (name) => {
 const { steps } = workflow.jobs[name];
 const guard = steps[0];
 expect(build.outputs.version_tag).toBe('${{ steps.version.outputs.tag }}');
 expect(build.steps.find(({ id }) => id === 'version').run).toContain('tag=desktop-v$version');
 expect(guard.env.BUILT_TAG).toBe('${{ needs.build.outputs.version_tag }}');
 expect(steps.findIndex(({ run }) => /gh release (create|upload|edit)/.test(run ?? ''))).toBeGreaterThan(0);
 for (const [built, requested, status] of [
  ['desktop-v1.2.3', 'desktop-v1.2.3', 0],
  ['desktop-v1.2.3', 'desktop-v1.2.3-win-test', 1],
  ['desktop-v1.2.3', 'desktop-v1.2.4', 1],
  ['', '', 1],
 ]) {
  const result = spawnSync('bash', ['-ec', guard.run], {
   env: { ...process.env, BUILT_TAG: built, RELEASE_TAG: requested },
  });
  expect(result.status).toBe(status);
 }
 expect(JSON.stringify(workflow)).not.toMatch(/gh release delete/);
});
