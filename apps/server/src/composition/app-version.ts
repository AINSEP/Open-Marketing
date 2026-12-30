import { z } from 'zod';

/** The version of the installed app or source manifest; standalone development without either uses `dev`. */
export const appVersionTag = z.string().regex(/^[0-9A-Za-z.+-]{1,32}$/);

export function appVersionFrom({ env }: { env: Readonly<Record<string, string | undefined>> }): string {
    return appVersionTag.safeParse(env.OM_APP_VERSION).data ?? 'dev';
}
