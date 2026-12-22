/** Exact server operation. Arguments are canonical JSON and digests use SHA-256. */
export type ExternalToolCall = {
  readonly operationId: string;
  readonly connectionId: string;
  readonly toolName: string;
  readonly arguments: Readonly<Record<string, unknown>>;
  readonly argumentsDigest: string;
  readonly pluginDigest: string;
  readonly schemaFingerprint: string;
};
/** Agent-safe envelope; raw MCP metadata, credentials and configuration are excluded. */
export type ExternalToolResult = {
  readonly operationId: string;
  readonly status: "succeeded" | "failed" | "unknown";
  readonly content: readonly unknown[];
};
