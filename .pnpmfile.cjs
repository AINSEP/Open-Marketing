// Keep these three packages on Zod 3 independently of the host's Zod 4.
// Recheck this compatibility pin when changing the host's Jini requirements.
const zod3Packages = new Set(['@jini-ai/ui', '@jini-ai/agentic', '@jini-ai/chat']);

function readPackage({ ...pkg }) {
  if (!zod3Packages.has(pkg.name)) return pkg;
  if (pkg.peerDependencies) delete pkg.peerDependencies.zod;
  if (pkg.peerDependenciesMeta) delete pkg.peerDependenciesMeta.zod;
  pkg.dependencies = { ...pkg.dependencies, zod: '3.25.76' };
  return pkg;
}

module.exports = { hooks: { readPackage } };
