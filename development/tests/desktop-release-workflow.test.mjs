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
