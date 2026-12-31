-- One contribution per om_chat_turns.run_id. Keep the same lifetime as saved
-- history. No sweep checkpoint or second unbounded run ledger is needed.
ALTER TABLE om_chat_turns ADD COLUMN duration_ms INTEGER;

-- Model counts already live on the turn (0020). Recover CLI counts from the
-- last saved terminal event even when the engine log has already been retired.
WITH terminal AS MATERIALIZED (
    SELECT t.run_id, (SELECT e.data FROM om_chat_turn_events e
        WHERE e.run_id=t.run_id AND e.event IN ('ended','cancelled','error')
        ORDER BY e.cursor DESC LIMIT 1) AS data
    FROM om_chat_turns t WHERE t.mode='cli' AND t.status<>'running'
), reports AS MATERIALIZED (
    SELECT run_id, CASE WHEN length(data)<=65536 AND json_valid(data)
        THEN data -> '$.payload.usage' END AS usage
    FROM terminal
), valid AS (
    SELECT run_id, usage FROM reports
    WHERE CASE WHEN json_valid(usage) THEN json_type(usage)='object' AND NOT EXISTS (
        SELECT 1 FROM json_each(usage)
        WHERE key IN ('inputTokens','outputTokens','cacheReadTokens','cacheWriteTokens','reasoningTokens')
          AND (type<>'integer' OR value NOT BETWEEN 0 AND 9007199254740991)
    ) END
)
UPDATE om_chat_turns AS t SET input_tokens=json_extract(v.usage,'$.inputTokens'),
    output_tokens=json_extract(v.usage,'$.outputTokens')
FROM valid v WHERE v.run_id=t.run_id;

UPDATE om_chat_turns AS t SET duration_ms=MAX(0,m.ended_at-COALESCE(m.started_at,m.created_at))
FROM ai_chat_messages m WHERE m.id=t.message_id AND m.run_id=t.run_id
    AND m.conversation_id=t.conversation_id AND m.ended_at IS NOT NULL
    AND t.mode IN ('cli','model') AND t.status<>'running';

-- The conversation index bounds a scoped read to its own turns. SUM keeps
-- missing evidence NULL, including when every report omitted the same field.
CREATE VIEW om_chat_usage_totals AS
SELECT owner_id, workspace_id, conversation_id, COUNT(*) AS runs,
    SUM(input_tokens) AS input_tokens, SUM(output_tokens) AS output_tokens,
    SUM(duration_ms) AS duration_ms
FROM om_chat_turns
WHERE status<>'running' AND mode IN ('model','cli')
GROUP BY owner_id, workspace_id, conversation_id;
