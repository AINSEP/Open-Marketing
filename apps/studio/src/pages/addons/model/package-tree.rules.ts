/** Read-only directory structure derived from the bounded server file listing. */
// JINI gap: FileTree only initially expands selected ancestors and has no option to show all package files on open.
export interface PackageFileNode { path: string; name: string; folder: boolean; children: PackageFileNode[] }
/** O(sum of squared path depths) time and O(total path segments) nodes, within the inspection limit. */
export function packageTree(required: { paths: readonly string[] }): PackageFileNode[] {
  const nodes = new Map<string, PackageFileNode>();
  const roots: PackageFileNode[] = [];
  for (const path of required.paths) {
    const parts = path.split('/');
    for (let index = 0; index < parts.length; index++) addNode({ nodes, roots, parts, index });
  }
  return roots;
}
function addNode(required: { nodes: Map<string, PackageFileNode>; roots: PackageFileNode[]; parts: string[]; index: number }): void {
  const path = required.parts.slice(0, required.index + 1).join('/');
  if (required.nodes.has(path)) return;
  const node = { path, name: required.parts[required.index], folder: required.index < required.parts.length - 1, children: [] };
  required.nodes.set(path, node);
  const parent = required.nodes.get(required.parts.slice(0, required.index).join('/'));
  (parent?.children ?? required.roots).push(node);
}

/** Jini discovers plugin skills as named directories containing a SKILL.md file. */
export function bundledSkillPaths({ files }: { files: readonly { relativePath: string }[] }): string[] {
  return files.flatMap(({ relativePath }) => {
    const match = /^skills\/(.+)\/SKILL\.md$/.exec(relativePath);
    return match ? [match[1]] : [];
  });
}

/** One skill's folder out of its plugin, with paths starting at that folder. */
export function skillFiles<File extends { relativePath: string }>({ files, skill }: { files: readonly File[]; skill: string }): File[] {
  const folder = 'skills/' + skill + '/';
  return files.flatMap(file => file.relativePath.startsWith(folder) ? [{ ...file, relativePath: file.relativePath.slice(folder.length) }] : []);
}

/** The file the inspector shows first: a skill's instructions, else the first file. */
export function openingPath({ files }: { files: readonly { relativePath: string }[] }): string {
  return (files.find(({ relativePath }) => relativePath === 'SKILL.md') ?? files[0])?.relativePath ?? '';
}
