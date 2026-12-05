import { useSkillInstall } from '@jini-ai/agentic/react/skills/use-skill-install.hooks';
import { prepareSkillUpload } from '@jini-ai/admin/screens/skills/skill-upload';
import { skillFailure } from '@jini-ai/admin/screens/skills/skill-failure';
import { useSkillInstallConfirmation } from '@jini-ai/admin/screens/skills/use-skill-confirmation.hooks';
import type { AssistantDockBinding } from '@jini-ai/admin/shell/components/AssistantDock/AssistantDock.binding';
import type { SkillInstallPayload } from '@jini-ai/core/contracts/site/skill-install';
import { addonSummarySchema, installAddonSchema } from '@open-marketing/contracts';
import { stageAddonArchive, stagePreparedAddon } from '../../shared/api/addon-upload.js';
import { useAddonOperation } from '../../shared/api/addon-operation.hooks.js';
import type { StudioApiPort } from '../../shared/api/index.js';
import { useDockHost, useDockHostProps } from './dock-host.hooks.js';
import '@jini-ai/admin/screens/skills/skills.css';

class DockSkillInstallError extends Error {}

const failureHost = {
  ApiError: DockSkillInstallError,
  describeApiError: ({ fallback }: { fallback: string }) => fallback,
  redactionOptions: {},
};

export const skillInstallConfirmationHost: AssistantDockBinding['pane']['deps']['skillInstallConfirmationHost'] = {
  hooks: { useSkillInstallConfirmation }, failureHost,
  classNames: { dialogBackdrop: 'settings-dialog-backdrop', dialog: 'settings-dialog',
    noticeError: 'jini-chat-pane__error', editorActions: 'editor-actions',
    buttonPrimary: 'jini-btn jini-btn-primary', buttonSecondary: 'jini-btn jini-btn-secondary', buttonDanger: 'jini-btn jini-btn-danger' },
};

/** Feed Jini's held proposal through the same validated owner operation as the Add-ons page. */
export function useDockSkillInstall() {
  const { api, runtime, available, sample } = useDockHostProps();
  const { refreshAddons } = useDockHost();
  const operation = useAddonOperation({ api, runtime });
  return useSkillInstall({
    prepareSkillUpload,
    describeFailure: input => skillFailure({ ...failureHost, ...input }),
    async installSkill(payload) {
      if (!available || sample) throw new DockSkillInstallError();
      const request = await skillInstallRequest({ payload, attachments: api.attachments, signal: runtime.abort().signal });
      const result = await operation.run({ name: 'addons_install', input: request, schema: addonSummarySchema });
      if (!result.ok) throw new DockSkillInstallError();
    },
  }, { onInstalled: refreshAddons });
}

/** This dock accepts local files only. The add-on boundary remains the final format validator. */
export async function skillInstallRequest({ payload, attachments, signal }: {
  payload: SkillInstallPayload; attachments: StudioApiPort['attachments']; signal: AbortSignal;
}) {
  if ('githubUrl' in payload) throw new DockSkillInstallError();
  const upload = 'archiveBase64' in payload ? { kind: 'zip', base64: payload.archiveBase64 }
    : { kind: 'files', files: payload.files.map(({ path, contentBase64 }) => ({ path, base64: contentBase64 })) };
  const request = installAddonSchema.parse({ kind: 'skill', upload });
  const staged = request.upload.kind === 'zip' && attachments
    ? await stageAddonArchive({ kind: 'skill', file: archiveFile({ base64: request.upload.base64 }), attachments, signal })
    : await stagePreparedAddon({ request, attachments, signal });
  if (!staged.ok) throw new DockSkillInstallError();
  return staged.value;
}

function archiveFile({ base64 }: { base64: string }): File {
  const bytes = Uint8Array.from(atob(base64), character => character.charCodeAt(0));
  return new File([bytes], 'skill.zip', { type: 'application/zip' });
}
