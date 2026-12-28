/**
 * Spawn options for package-manager tool shims (tsrs, vite, pnpm).
 * On Windows these are .cmd shims, which spawnSync can only run through cmd.exe;
 * without a shell it fails with ENOENT. Arguments passed must not contain spaces.
 * @example toolSpawnOptions({ platform: 'win32' }); // { shell: true }
 */
export function toolSpawnOptions({ platform = process.platform } = {}) {
 return { shell: platform === 'win32' };
}

/** Readable reason for a failed spawn: its error when it never started, else its output. */
export function spawnFailure({ result }) {
 return result.error ? result.error.message : `${result.stdout ?? ''}${result.stderr ?? ''}`;
}
