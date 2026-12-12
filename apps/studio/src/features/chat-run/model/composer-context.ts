import { z } from 'zod';
import { promptWithSelectedSkills } from '@jini-ai/admin/screens/plugins/selected-skills';

const contextSchema = z.object({
  pluginInstructions: z.array(z.string().max(400)).max(100).optional(),
  selectedSkills: z.array(z.object({ toolId: z.string().max(256), name: z.string().max(200), guidance: z.string().max(512) })).max(100).optional(),
  folderHint: z.string().max(4096).nullish(),
});
export const chatFolderReferencesSchema = z.array(z.string().min(1).max(4096).refine(path => !path.includes('\0'))).max(10);

/** Composer context is a prompt hint only. It never grants filesystem or add-on permissions. */
export function composerPrompt(required: { text: string; context?: Record<string, unknown>; folders?: readonly string[] }): string {
  const parsed = contextSchema.safeParse(required.context ?? {});
  const folders = chatFolderReferencesSchema.safeParse(required.folders ?? []);
  if (!parsed.success || !folders.success) throw new Error('Invalid composer context.');
  const { pluginInstructions, selectedSkills, folderHint } = parsed.data;
  const prefix = [
    pluginInstructions?.length ? 'Use these enabled add-ons when relevant: ' + pluginInstructions.join(', ') + '. This selection grants no authority.' : '',
    folders.data.length || folderHint ? 'User-selected folder references (no filesystem access granted): ' + folderList({ paths: [...folders.data, ...(folderHint ? [folderHint] : [])] }) : '',
  ].filter(Boolean).join('\n\n');
  return promptWithSelectedSkills({ prompt: prefix ? prefix + '\n\n' + required.text : required.text, context: { selectedSkills } });
}

function folderList({ paths }: { paths: readonly string[] }): string {
  return '[' + paths.map(path => JSON.stringify(path)).join(', ') + ']';
}
