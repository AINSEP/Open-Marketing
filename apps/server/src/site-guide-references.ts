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
    "calendar": "calendar",
    "reports": "reports",
    "audience": "audience",
    "playground": "playground",
    "chat": "chat",
    "ai-agents": "ai-agents",
    "docs": "docs",
    "slides": "slides",
    "spreadsheets": "spreadsheets",
    "pdf": "pdf",
} as const;
export const siteGuideReferenceRoot = 'content/agent-plugins/om-playbook/skills/om-playbook/references';
export type SiteGuideTopic = keyof typeof siteGuideRoutes;
const reference = z.object({ id: z.string(), title: z.string(), summary: z.string(), explanation: z.string(), tools: z.array(z.string()) });

type Read = (input: { path: string }) => Promise<string>;

async function readReference({ read, id }: { read: Read; id: SiteGuideTopic }) {
    const path = siteGuideReferenceRoot + '/' + siteGuideRoutes[id] + '.json';
    const value = reference.parse(JSON.parse(await read({ path })));
    if (value.id !== id) throw new Error('Mismatched site guide reference');
    return value;
}

/** Read nothing until the built-in guide is requested. Explanations need exactly one file.
 * A broken file drops its own topic, never the whole guide, and is reported by topic id. */
export async function readSiteGuideReferences({ read, topic, unreadable }: { read: Read; topic?: SiteGuideTopic; unreadable?: (input: { id: SiteGuideTopic }) => void }): Promise<unknown> {
    const topics = topic ? [topic] : Object.keys(siteGuideRoutes) as SiteGuideTopic[];
    const results = await Promise.allSettled(topics.map(id => readReference({ read, id })));
    const values = results.flatMap((result, index) => {
        if (result.status === 'fulfilled') return [result.value];
        unreadable?.({ id: topics[index]! });
        return [];
    });
    return values.length ? { version: '1.0.0', topics: values } : undefined;
}
