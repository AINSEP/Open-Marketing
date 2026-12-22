export function officePageAsset({ assets, module }: { assets: readonly string[]; module: string }) {
    return assets.find(path => path.endsWith('/' + module + '.js') || path.endsWith('/' + module + '.mjs'));
}

export function officeDeclaredPieces({ assets }: { assets: readonly string[] }) {
    return assets.flatMap(path => /\/([a-z-]+)\/page\.(?:js|mjs)$/u.exec(path)?.[1] ?? []);
}
