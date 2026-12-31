import { relative } from 'node:path';

// Remove entries as the owners finish their concurrent edits.
const temporarySilentCatchExceptions = new Set([
  'apps/agent/src/runtime/cli-approvals.ts',
  'apps/agent/src/runtime/cli.ts',
  'apps/agent/src/runtime/model.ts',
  'apps/server/src/composition/diagnostic-retention.ts',
  'apps/server/src/composition/index.ts',
  'apps/server/src/composition/serve.ts',
  'apps/server/src/composition/sqlite-trace.ts',
  'apps/server/src/composition/workers.ts',
  'apps/server/src/observability/export-settings.ts',
  'apps/server/src/observability/reader.ts',
  'apps/studio/src/app/shell/DiagnosticServices.hooks.ts',
  'apps/studio/src/app/shell/Shell.hooks.ts',
  'apps/studio/src/app/shell/dock-open.hooks.ts',
  'apps/studio/src/app/shell/i18n/workspace-language.hooks.ts',
  'apps/studio/src/entities/integrations/account-link.hooks.ts',
  'apps/studio/src/entities/integrations/ad-choices.hooks.ts',
  'apps/studio/src/features/approve/ui/ApprovalCard.hooks.ts',
  'apps/studio/src/features/chart-providers/use-chart-providers.ts',
  'apps/studio/src/features/saved-text/saved-text.hooks.ts',
  'apps/studio/src/pages/addons/model/integrations.hooks.ts',
  'apps/studio/src/pages/addons/model/reviews.hooks.ts',
  'apps/studio/src/pages/ai-agents/model-providers.hooks.ts',
  'apps/studio/src/pages/audience/model/audience-emails.hooks.ts',
  'apps/studio/src/pages/leads/model/inbox-filters.ts',
  'apps/studio/src/pages/measure/model/measure.hooks.ts',
  'apps/studio/src/pages/measure/model/results-overview.hooks.ts',
  'apps/studio/src/pages/measure/model/sync-problems.hooks.ts',
  'apps/studio/src/pages/observability/model/observability.hooks.ts',
  'apps/studio/src/pages/office/model/office-sheet-charts.ts',
  'apps/studio/src/pages/workspace-settings/ad-spend-cap.hooks.ts',
  'apps/studio/src/shared/api/installed-addons.hooks.ts',
  'apps/studio/src/shared/api/plugin-oauth.hooks.ts',
  'apps/studio/src/shared/ui/PageTabs.hooks.ts',
  'apps/studio/src/shared/ui/allowance-owner-handoff.ts',
  'apps/studio/src/shared/ui/appearance-storage.ts',
  'apps/studio/src/shared/ui/appearance.hooks.ts',
  'apps/studio/src/shared/ui/chat-display.ts',
  'apps/studio/src/widgets/om-chat/A2uiSurface.hooks.ts',
  'apps/studio/src/widgets/om-chat/ApiKeysDialog.hooks.ts',
  'apps/studio/src/widgets/om-chat/OMChatPane.hooks.ts',
  'apps/studio/src/widgets/om-chat/dock-draft.hooks.ts',
  'apps/studio/src/widgets/om-chat/dock-transcript.hooks.ts',
  'apps/studio/src/widgets/om-chat/token-paste.hooks.ts',
  'apps/studio/src/widgets/workspace-canvas/ui/CampaignActivation.hooks.ts',
  'apps/studio/src/widgets/workspace-canvas/ui/CampaignDetail.hooks.ts',
  'apps/studio/src/widgets/workspace-canvas/ui/CampaignDetail.rules.ts',
  'apps/studio/src/widgets/workspace-canvas/ui/Overview.hooks.ts',
  'apps/studio/src/widgets/workspace-canvas/ui/PauseAllAds.hooks.ts',
  'apps/studio/src/widgets/workspace-canvas/ui/ad-preview.rules.ts',
  'apps/studio/src/widgets/workspace-canvas/ui/canvas-selection.hooks.ts',
  'apps/studio/src/widgets/workspace-canvas/ui/launch-setup.hooks.ts',
  'content/agent-plugins/browser-playwright/io.github.ainsep.openmarketing/src/actions.ts',
  'content/agent-plugins/browser-playwright/io.github.ainsep.openmarketing/src/driver.ts',
  'content/agent-plugins/browser-playwright/io.github.ainsep.openmarketing/src/profile-sites.ts',
  'content/agent-plugins/browser-playwright/io.github.ainsep.openmarketing/src/snapshot.ts',
  'content/agent-plugins/google-ads/io.github.ainsep.openmarketing/src/conversions.ts',
  'content/agent-plugins/google-ads/io.github.ainsep.openmarketing/src/plugin.ts',
  'content/agent-plugins/meta-ads/io.github.ainsep.openmarketing/src/adapter.ts',
  'content/agent-plugins/meta-ads/io.github.ainsep.openmarketing/src/campaign-deployment.ts',
  'content/agent-plugins/meta-ads/io.github.ainsep.openmarketing/src/capi.ts',
  'content/agent-plugins/meta-ads/io.github.ainsep.openmarketing/src/instagram-fetch.ts',
  'content/agent-plugins/meta-ads/io.github.ainsep.openmarketing/src/instagram-post.ts',
  'features/measure/src/delivery/dispatcher.ts',
  'features/media-library/src/validation.ts',
]);

function documented({ node, sourceCode }) {
  const comments = sourceCode.getCommentsInside(node);
  const statement = node.type === 'FunctionDeclaration' ? node : sourceCode.getAncestors(node).findLast(({ type }) => ['ExpressionStatement', 'VariableDeclaration', 'ReturnStatement'].includes(type));
  const previous = statement && sourceCode.getCommentsBefore(statement).at(-1);
  if (previous && previous.loc.end.line + 1 === node.loc.start.line) comments.push(previous);
  const next = sourceCode.getTokenAfter(node, { includeComments: true, filter: ({ value }) => ![')', ';', ','].includes(value) });
  if (next?.loc.start.line === node.loc.end.line && ['Block', 'Line'].includes(next.type)) comments.push(next);
  return comments.some(({ value }) => /[a-z]{2,}\s+\w+/i.test(value.trim()));
}

// Scope references distinguish a read from a shadowed name or an unused binding.
function usesCause({ node, sourceCode }) {
  for (const variable of sourceCode.getDeclaredVariables(node)) {
    if (!variable.defs.some(({ type }) => ['Parameter', 'CatchClause'].includes(type))) continue;
    for (const ref of variable.references) {
      if (ref.isRead() && !['UnaryExpression', 'ExpressionStatement'].includes(ref.identifier.parent.type)) return true;
    }
  }
  return false;
}

// Recognize explicit boundary outcomes, including nested HTTP responses.
function failureProperty({ key, value }) {
  if (key?.name === 'ok') return (value.expression ?? value).value === false;
  if (key?.name === 'failed') return value.value === true;
  if (key?.name === 'error') return value.value !== null && value.name !== 'undefined';
  if (key?.name === 'status') return value.value >= 400 && value.value <= 599;
  return ['body', 'outcome', 'response'].includes(key?.name) && failureValue({ value });
}

const failureCalls = new Set([
  'fail', 'reject', 'deny', 'denied', 'warn', 'report', 'unavailable', 'failed', 'rejected',
  'setUnavailable', 'setFailedAttempt', 'setReadFailed', 'setFailed', 'failSequence',
]);

function failureValue({ value }) {
  switch (value?.type) {
    case 'ChainExpression':
    case 'TSAsExpression': return failureValue({ value: value.expression });
    case 'ConditionalExpression': return failureValue({ value: value.consequent }) && failureValue({ value: value.alternate });
    case 'ObjectExpression': return value.properties.some(failureProperty);
    case 'CallExpression': {
      const name = value.callee.property?.name ?? value.callee.name;
      if (failureCalls.has(name) || /^invalid(?:[A-Z]\w*)?$|(?:Denied|Failed|[Ff]ailure|[Rr]efusal|[Ee]rror)$/.test(name)) return true;
      if (name === 'setStatus') return /failed|unavailable/.test(value.arguments[0]?.value);
      return ['send', 'respond', 'resolve'].includes(name) && value.arguments.some(({ ...value }) => failureValue({ value }));
    }
    default: return false;
  }
}

function handlesFailure({ body }) {
  switch (body.type) {
    case 'BlockStatement': return body.body.some(({ ...body }) => handlesFailure({ body }));
    case 'IfStatement': return handlesFailure({ body: body.consequent });
    case 'VariableDeclaration': return body.declarations.some(({ init }) => failureValue({ value: init }));
    case 'ThrowStatement': return true;
    case 'ReturnStatement': return failureValue({ value: body.argument });
    case 'ExpressionStatement': return failureValue({ value: body.expression.right ?? body.expression });
    default: return failureValue({ value: body });
  }
}

// Resolve local definitions only. Imported callbacks have no body in this file.
function rejectionHandler({ argument, sourceCode }) {
  if (argument?.type !== 'Identifier') return argument;
  let scope = sourceCode.getScope(argument);
  while (scope && !scope.set.has(argument.name)) scope = scope.upper;
  const definition = scope?.set.get(argument.name)?.defs[0]?.node;
  if (definition?.type === 'FunctionDeclaration') return definition;
  if (definition?.type === 'VariableDeclarator' && definition.parent.kind === 'const') return definition.init;
}

export default {
  meta: { type: 'problem', schema: [] },
  create({ sourceCode, report, filename, cwd }) {
    if (temporarySilentCatchExceptions.has(relative(cwd, filename).replaceAll('\\', '/'))) return {};
    function check({ node }) {
      if (usesCause({ node, sourceCode }) || handlesFailure({ body: node.body }) || documented({ node, sourceCode })) return;
      report({ node, message: 'Report the cause, propagate failure or explain why ignoring it is safe here.' });
    }
    return {
      CatchClause({ parent }) { check({ node: parent.handler }); },
      CallExpression({ callee, arguments: args }) {
        const method = callee.property?.name ?? callee.property?.value;
        if (method !== 'catch' && method !== 'then') return;
        const argument = args[method === 'catch' ? 0 : 1];
        const node = rejectionHandler({ argument, sourceCode });
        if (!['ArrowFunctionExpression', 'FunctionExpression', 'FunctionDeclaration'].includes(node?.type)) return;
        if (node !== argument && documented({ node: argument, sourceCode })) return;
        check({ node });
      },
    };
  },
};
