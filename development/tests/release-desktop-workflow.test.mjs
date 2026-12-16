import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { parse } from 'yaml';

const repo = fileURLToPath(new URL('../..', import.meta.url));
const workflow = parse(readFileSync(join(repo, 'development/ci/release-desktop.yml'), 'utf8'));

it('is a manually started release, not a push or pull-request workflow', () => {
 expect(workflow.on).toHaveProperty('workflow_dispatch');
 expect(workflow.on).not.toHaveProperty('push');
 expect(workflow.on).not.toHaveProperty('pull_request');
});

it('builds the DMG on a macOS runner from the desktop dist', () => {
 expect(workflow.jobs.dmg['runs-on']).toMatch(/^macos-/);
 const runs = workflow.jobs.dmg.steps.flatMap(step => step.run ? [step.run] : []);
 expect(runs.some(command => command.includes('--filter @open-marketing/desktop... build'))).toBe(true);
 expect(runs.some(command => command.includes('pnpm om:package -- --node-dir'))).toBe(true);
});

it('uploads the DMG artifact and runs the install-and-launch smoke test', () => {
 const upload = workflow.jobs.dmg.steps.find(step => step.uses === 'actions/upload-artifact@v4');
 expect(upload.with.path).toBe('apps/desktop/release/*.dmg');
 const runs = workflow.jobs.dmg.steps.flatMap(step => step.run ? [step.run] : []);
 expect(runs.some(command => command.includes('development/scripts/dmg-smoke.mjs --dmg'))).toBe(true);
});

it('needs no repository secrets for the unsigned build', () => {
 expect(JSON.stringify(workflow)).not.toMatch(/secrets\./);
});
