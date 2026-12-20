/** The one bound on a chat run: long work and waiting for a person both fit, nothing runs forever.
 * Grants, event appends, the agent's own deadline, Studio's receipt timer and tool waits all read this value.
 */
export const runDeadlineMs = 3_600_000;
/** How long a held-open card (such as a secure token card) waits for its answer. */
export const ownerQuestionMs = 1_800_000;
/** Durable capacity includes the reserved terminal event slot. */
export const assistantEventLimit = 8192;
