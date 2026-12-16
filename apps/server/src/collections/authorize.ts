import type { CallContext, Principal } from '@open-marketing/contracts';
import type { AuthorizeFn } from '@jini-ai/cms/content-types';

/** The closed permission set Jini's Collections tools declare. */
const collectionPermissions: ReadonlySet<string> = new Set(['admin.collections.read', 'admin.collections.manage']);

/** Stable Jini principal id for the authenticated OM caller. */
export function activePrincipalId(principal: Principal): string {
    switch (principal.kind) {
        case 'owner': return principal.ownerId;
        case 'agent': return principal.runId;
        case 'service': return principal.serviceId;
    }
}

/** Workspace-scoped authorization for Jini's Collections handlers.
 * The caller's principal is authenticated by the OM dispatcher before any tool runs; this port
 * refuses a foreign workspace, an absent active principal and a permission outside the closed
 * Collections set. It never consults another workspace's grants.
 * @example const authorize = workspaceCollectionsAuthorize({ workspaceId: context.scope.workspaceId });
 * @complexity O(1) set membership; no I/O.
 */
export function workspaceCollectionsAuthorize(required: { workspaceId: string }): AuthorizeFn {
    return async input => {
        if (input.workspaceId !== required.workspaceId) return { allowed: false, reason: 'workspace_scope_mismatch' };
        if (!input.principalId) return { allowed: false, reason: 'active_principal_required' };
        if (!collectionPermissions.has(input.permission)) return { allowed: false, reason: 'unsupported_permission' };
        return { allowed: true, reason: 'workspace_principal' };
    };
}

/** True when the call context names the workspace this host was bound to. */
export function sameWorkspace(required: { context: CallContext; workspaceId: string }): boolean {
    return required.context.scope.workspaceId === required.workspaceId;
}
