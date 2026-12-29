import { spawnSync } from 'node:child_process';

/** Run every check even after one fails, then fail if any did: `run-all.mjs "cmd a" "cmd b"`. */
const commands = process.argv.slice(2);
const failed = commands.filter(command => spawnSync(command, { shell: true, stdio: 'inherit' }).status !== 0);
for (const command of failed) console.error(`Failed: ${command}`);
process.exitCode = commands.length === 0 || failed.length > 0 ? 1 : 0;
