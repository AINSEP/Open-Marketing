/** The app version the desktop host passes to the server; a source checkout reports `dev`. */
export function appVersionFrom({ env }: { env: Readonly<Record<string, string | undefined>> }): string {
    return /^[0-9A-Za-z.+-]{1,32}$/.test(env.OM_APP_VERSION ?? '') ? env.OM_APP_VERSION! : 'dev';
}
