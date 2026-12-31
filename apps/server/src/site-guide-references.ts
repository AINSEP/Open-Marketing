import { z } from 'zod';

export const siteGuideReferenceRoot = 'content/agent-plugins/om-playbook/skills/om-playbook/references';
export type SiteGuideTopic = string;
const reference = z.object({ id: z.string(), title: z.string(), summary: z.string(), explanation: z.string(), tools: z.array(z.string()) });
/** The playbook owns the topic list: its references/index.json maps each topic ID to a reference file. */
const referenceIndex = z.object({ topics: z.record(z.string(), z.string().regex(/^[a-z0-9-]+(\/[a-z0-9-]+)?$/)) });

type Read = (input: { path: string }) => Promise<string>;
type Topics = z.infer<typeof referenceIndex>['topics'];

async function readIndex({ read }: { read: Read }): Promise<Topics> {
    return referenceIndex.parse(JSON.parse(await read({ path: siteGuideReferenceRoot + '/index.json' }))).topics;
}

async function readReference({ read, id, file }: { read: Read; id: SiteGuideTopic; file: string }) {
    const value = reference.parse(JSON.parse(await read({ path: siteGuideReferenceRoot + '/' + file + '.json' })));
    if (value.id !== id) throw new Error('Mismatched site guide reference');
    return value;
}

/** Read nothing until the built-in guide is requested. A known topic needs the index and one file;
 * an unknown one reads them all, so the guide can answer with the topics that exist.
 * A broken file drops its own topic, never the whole guide, and is reported by topic id. */
export async function readSiteGuideReferences({ read, topic, unreadable }: { read: Read; topic?: SiteGuideTopic; unreadable?: (input: { id: SiteGuideTopic }) => void }): Promise<unknown> {
    const index = await readIndex({ read }).catch(() => /* The caller reports a missing index through the unreadable callback. */ undefined);
    if (!index) { unreadable?.({ id: 'index' }); return undefined; }
    const known = Object.entries(index);
    const asked = known.filter(([id]) => id === topic);
    const topics = asked.length ? asked : known;
    const results = await Promise.allSettled(topics.map(([id, file]) => readReference({ read, id, file })));
    const values = results.flatMap((result, position) => {
        if (result.status === 'fulfilled') return [result.value];
        unreadable?.({ id: topics[position]![0] });
        return [];
    });
    return values.length ? { version: '1.0.0', topics: values } : undefined;
}
