import { z } from 'zod';
import { epochSchema, idSchema } from '../values/index.js';

export const connectorGrantsPath = '/api/connectors/grants';
export const connectorGrantRequestSchema = z.strictObject({ operationId: idSchema.describe('Operation ID of the retained approval from the connector grants list.') });
export const connectorGrantListSchema = z.array(z.strictObject({
    operationId: idSchema,
    connector: z.string(),
    tool: z.string(),
    choice: z.enum(['always_allow', 'allow_chat']),
    expiresAt: epochSchema,
})).max(256);
export const connectorGrantRevokedSchema = z.strictObject({ revoked: z.literal(true) });
export type ConnectorGrant = z.infer<typeof connectorGrantListSchema>[number];
