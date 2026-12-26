/** Eligibility is shared by age cleanup and storage budgets. Every predicate is evaluated inside the deletion transaction. */
const jobs = `
    job_scope AS MATERIALIZED (
        SELECT j.*, (SELECT MAX(a.observed_at) FROM job_attempt a WHERE a.job_id=j.id) AS settled_at,
            CASE WHEN json_valid(j.payload) THEN json_extract(j.payload,'$.payload.pluginId') END AS plugin_id,
            CASE WHEN json_valid(j.payload) THEN json_extract(j.payload,'$.payload.connectionId') END AS connection_id,
            CASE WHEN json_valid(j.payload) THEN json_extract(j.payload,'$.payload.accountId') END AS account_id
        FROM job j WHERE j.tenant_id=$3
    ),
    last_measurement AS MATERIALIZED (
        SELECT j.plugin_id,j.connection_id,j.account_id,MAX(a.observed_at) AS at
        FROM job_scope j JOIN job_attempt a ON a.job_id=j.id AND a.tenant_id=j.tenant_id
        WHERE j.operation='measure.sync_metrics' AND a.event_type='complete' AND a.state='succeeded'
        GROUP BY j.plugin_id,j.connection_id,j.account_id
    ),
    old_jobs AS MATERIALIZED (
        SELECT j.* FROM job_scope j
        LEFT JOIN last_measurement m USING (plugin_id,connection_id,account_id)
        WHERE j.state IN ('succeeded','failed','denied','cancelled')
            AND EXISTS (SELECT 1 FROM job_attempt a WHERE a.job_id=j.id AND a.tenant_id=j.tenant_id
                AND a.state=j.state AND a.event_type IN ('complete','cancel','resolve') AND a.observed_at=j.settled_at)
            -- Preserve the latest successful fetch and every later observation for the same binding.
            AND (j.operation<>'measure.sync_metrics' OR j.settled_at<m.at)
    ),
    retired_jobs AS MATERIALIZED (
        SELECT j.id,j.settled_at,length(CAST(j.payload AS BLOB)) AS bytes FROM old_jobs j
        WHERE NOT EXISTS (SELECT 1 FROM om_form_submission_receipts f WHERE f.job_id=j.id)
          -- Keep any job with independent evidence of a handoff, side effect, or uncertain dispatch.
          AND NOT EXISTS (SELECT 1 FROM job_attempt a WHERE a.job_id=j.id
              AND (a.state='reconcile' OR a.event_type NOT IN ('enqueue','claim','dispatch','complete','cancel','defer')
                   OR a.evidence_id IS NOT NULL))
          AND (j.operation='measure.sync_metrics'
              OR (j.state<>'succeeded' AND NOT EXISTS (SELECT 1 FROM job_attempt a
                  WHERE a.job_id=j.id AND a.state IN ('dispatching','succeeded'))))
    )`;

const runs = `
    open_tool_runs AS MATERIALIZED (
        SELECT COALESCE(json_extract(t.payload,'$.context.runId'),json_extract(t.payload,'$.context.principal.runId')) AS run_id
        FROM server_tool_operations t
        WHERE t.owner_id=$1 AND t.workspace_id=$2 AND json_valid(t.payload)
          AND (t.status IN ('pending','dispatching','unknown')
               OR json_extract(t.payload,'$.state.status')='unknown'
               OR json_extract(t.payload,'$.grantChoice')='always_allow')
    ),
    finished_runs AS MATERIALIZED (
        SELECT r.* FROM om_assistant_runs r JOIN om_chat_turns h ON h.run_id=r.run_id
        WHERE r.owner_id=$1 AND r.workspace_id=$2 AND r.status IN ('completed','cancelled')
          AND h.owner_id=r.owner_id AND h.workspace_id=r.workspace_id AND h.conversation_id=r.conversation_id
          AND h.message_id=r.message_id AND h.status=r.status
          AND r.run_id NOT IN (SELECT run_id FROM open_tool_runs WHERE run_id IS NOT NULL)
          AND NOT EXISTS (SELECT 1 FROM om_chat_turn_events e JOIN safety_confirmations c
              ON c.owner_id=r.owner_id AND c.workspace_id=r.workspace_id
              AND c.card_id=CASE WHEN json_valid(e.data) THEN json_extract(e.data,'$.payload.card.cardId') END
              WHERE e.run_id=r.run_id AND c.expires_at>$5)
          AND NOT EXISTS (SELECT 1 FROM om_chat_turn_events e WHERE e.run_id=r.run_id AND
              CASE WHEN json_valid(e.data) THEN json_extract(e.data,'$.payload.result.status')='unknown' ELSE 1 END)
    ),
    clearable_logs AS MATERIALIZED (
        SELECT r.run_id FROM finished_runs r
        WHERE NOT EXISTS (SELECT 1 FROM jini_event_log_entries e WHERE e.run_id=r.run_id
            AND NOT EXISTS (SELECT 1 FROM om_chat_turn_events h WHERE h.run_id=e.run_id
                AND h.cursor=e.cursor AND h.event=e.event AND h.data=e.data))
    ),
    clearable_runs AS MATERIALIZED (
        SELECT r.run_id FROM finished_runs r JOIN clearable_logs l ON l.run_id=r.run_id
        WHERE NOT EXISTS (SELECT 1 FROM om_model_usage m WHERE m.run_id=r.run_id)
          AND json_valid(r.context_json) AND json_valid(r.settings_json)
          AND json_type(r.context_json,'$.correlationId')='text'
          AND json_extract(r.settings_json,'$.settings.mode') IN ('sandbox','model','cli')
    )`;

const candidateRows = `WITH ${jobs}, ${runs}, candidates AS (
    SELECT 'job' AS kind,id AS key,0 AS cursor,settled_at AS at,1 AS unblocks_attempt,0 AS unblocks_cursor,0 AS unblocks_run,bytes FROM retired_jobs
    UNION ALL
    SELECT 'job_attempt',a.job_id,a.sequence,j.settled_at,0,0,0,64 FROM job_attempt a JOIN old_jobs j ON j.id=a.job_id
        WHERE a.tenant_id=j.tenant_id AND a.event_type IN ('enqueue','claim','defer') AND a.evidence_id IS NULL
          AND a.sequence < (SELECT MAX(last.sequence) FROM job_attempt last WHERE last.job_id=a.job_id)
          AND NOT EXISTS (SELECT 1 FROM retired_jobs r WHERE r.id=j.id)
    UNION ALL
    SELECT 'server_tool_operations',t.operation_id,0,COALESCE(t.settled_at,CAST(json_extract(t.payload,'$.expiresAt') AS INTEGER)),0,0,0,
            length(CAST(t.payload AS BLOB))
        FROM server_tool_operations t
        WHERE t.owner_id=$1 AND t.workspace_id=$2 AND json_valid(t.payload)
          AND json_type(t.payload,'$.expiresAt')='integer'
          AND json_extract(t.payload,'$.executing')=0
          AND coalesce(json_extract(t.payload,'$.grantChoice'),'')<>'always_allow'
          AND ((t.status='replay' AND json_extract(t.payload,'$.state.status') IN ('completed','cancelled','failed','interrupted'))
            OR (t.status IN ('completed','cancelled','failed','interrupted') AND json_extract(t.payload,'$.policy')='read'))
          AND NOT EXISTS (SELECT 1 FROM safety_confirmations c WHERE c.owner_id=t.owner_id
              AND c.workspace_id=t.workspace_id AND c.expires_at>$5
              AND c.card_id IN (t.card_id,json_extract(t.payload,'$.approvalId')))
    UNION ALL
    SELECT 'jini_event_log_entries',e.run_id,e.cursor,MAX(r.expires_at,e.recorded_at),0,
        l.run_id IS NOT NULL AND c.run_id IS NOT NULL,a.run_id IS NOT NULL,length(CAST(e.data AS BLOB))
        FROM jini_event_log_entries e JOIN finished_runs r ON r.run_id=e.run_id
        JOIN om_chat_turn_events h ON h.run_id=e.run_id AND h.cursor=e.cursor AND h.event=e.event AND h.data=e.data
        LEFT JOIN clearable_logs l ON l.run_id=e.run_id
        LEFT JOIN clearable_runs a ON a.run_id=e.run_id
        LEFT JOIN jini_event_log_runs c ON c.run_id=e.run_id
    UNION ALL
    SELECT 'jini_event_log_runs',c.run_id,0,r.expires_at,0,0,a.run_id IS NOT NULL,64
        FROM jini_event_log_runs c JOIN finished_runs r ON r.run_id=c.run_id LEFT JOIN clearable_runs a ON a.run_id=c.run_id
        WHERE NOT EXISTS (SELECT 1 FROM jini_event_log_entries e WHERE e.run_id=c.run_id)
    UNION ALL
    SELECT 'om_assistant_runs',r.run_id,0,r.expires_at,0,0,0,
        length(CAST(r.context_json AS BLOB))+length(CAST(r.settings_json AS BLOB)) FROM finished_runs r
        JOIN clearable_runs a ON a.run_id=r.run_id
        WHERE NOT EXISTS (SELECT 1 FROM jini_event_log_entries e WHERE e.run_id=r.run_id)
          AND NOT EXISTS (SELECT 1 FROM jini_event_log_runs c WHERE c.run_id=r.run_id)
), eligible AS (SELECT * FROM candidates WHERE at<$4 AND at<=$5)`;

export const recordCandidatesSql = `${candidateRows}
SELECT kind,key,cursor,bytes FROM eligible WHERE $6 IS NULL OR EXISTS (
    SELECT 1 FROM json_each($6) WHERE value=kind
        OR (unblocks_attempt AND value='job_attempt')
        OR (unblocks_cursor AND value='jini_event_log_runs')
        OR (unblocks_run AND value='om_assistant_runs')
)
ORDER BY at,kind,key,cursor LIMIT $7`;

export const recordTargetsSql = `${candidateRows}
SELECT kind AS name FROM eligible
UNION SELECT 'job_attempt' FROM eligible WHERE unblocks_attempt
UNION SELECT 'jini_event_log_runs' FROM eligible WHERE unblocks_cursor
UNION SELECT 'om_assistant_runs' FROM eligible WHERE unblocks_run`;
