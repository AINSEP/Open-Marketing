import { z } from 'zod';

/** Compatibility IDs are not always the Studio route. References stay with the playbook. */
export const siteGuideRoutes = {
    "workspaces": "workspaces",
    "creative": "creative",
    "media": "media-library",
    "campaigns": "campaigns",
    "measurement": "measure",
    "contacts": "contacts",
    "forms-events": "forms-events",
    "integrations": "addons/integrations",
    "addons": "addons",
    "safety": "safety",
    "settings": "settings",
    "local-access": "local-access",
    "build-agent-plugin": "build-agent-plugin",
    "browser": "browser",
    "marketplace": "marketplace",
    "activity": "activity",
    "conversations": "conversations",
} as const;
export const siteGuideReferenceRoot = 'content/agent-plugins/om-playbook/skills/om-playbook/references';
export type SiteGuideTopic = keyof typeof siteGuideRoutes;
const reference = z.object({ id: z.string(), title: z.string(), summary: z.string(), explanation: z.string(), tools: z.array(z.string()) });

/** Read nothing until the built-in guide is requested. Explanations need exactly one file. */
export async function readSiteGuideReferences({ read, topic }: {
    read(input: { path: string }): Promise<string>; topic?: SiteGuideTopic;
}): Promise<unknown> {
    const topics = topic ? [topic] : Object.keys(siteGuideRoutes) as SiteGuideTopic[];
    try {
        const values = await Promise.all(topics.map(async id => {
            const path = siteGuideReferenceRoot + '/' + siteGuideRoutes[id] + '.json';
            const value = reference.parse(JSON.parse(await read({ path })));
            if (value.id !== id) throw new Error('Mismatched site guide reference');
            return value;
        }));
        return { version: '1.0.0', topics: values };
    } catch { return undefined; }
}
