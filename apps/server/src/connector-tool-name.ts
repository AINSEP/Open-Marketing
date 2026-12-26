import { createHash } from 'node:crypto';

/** Keep the prefix stable so older operation records still identify their connection. */
export function federatedToolPrefix({ connectionId }: { connectionId: string }): string {
    return 'mcp_' + createHash('sha256').update(JSON.stringify(connectionId)).digest('hex').slice(0, 16) + '_';
}

export function hostedConnectionId({ serverId }: { serverId: string }): string {
    return 'connector:' + serverId;
}
