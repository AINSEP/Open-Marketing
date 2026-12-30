# Observability

Use the Jini `ObservabilityPort` as the instrumentation boundary. In Open Marketing, the server composition root binds the local SQLite recorder and, when configured, an OpenTelemetry exporter. Request and job spans go to the configured sinks. Browser spans and boot timings use the local recorder only. Setting `OM_TRACE=off` disables local recording while leaving configured remote export enabled. See [server composition](../apps/server/src/composition/observability.ts).

## Trace a request and its work

Studio starts spans for its own API calls and sends a W3C `traceparent`. The server validates the header and joins the trace. When a request queues work, persist its active trace parent with the job and recover it at claim time so the worker can continue the trace after the request ends. Keep the instrumented fetch scoped to the app's API and use the original fetch to deliver telemetry. See [Studio fetch](../apps/studio/src/shared/observability/traced-fetch.ts), [server timing](../apps/server/src/observability/timing.ts) and [worker timing](../apps/server/src/observability/jobs.ts).

Record durations and outcomes at boundaries such as boot phases, HTTP handlers, worker claims, outbound calls and slow database queries. Record queue wait separately from execution. Group timings by stable route labels and record database operation and table names without query parameters. Treat aborted requests separately from failures. See [route labels](../apps/server/src/observability/route-label.ts), [database timing](../apps/server/src/observability/database-timing.ts) and [the trace reader](../apps/server/src/observability/reader.ts).

## Bound collection and reads

Studio batches recording during idle time and retains at most 500 queued spans, dropping the oldest under pressure. Delivery is best effort and has no retries. The server validates batches before recording them. Local metadata recording uses a separate SQLite file with a 60-day retention limit and a 250 MiB size limit. The summary reader scans at most 200,000 rows in pages of 5,000, yielding between pages. It returns up to 500 groups, and a trace detail returns up to 500 spans. See [browser delivery](../apps/studio/src/shared/observability/delivery.ts), [batch ingestion](../apps/server/src/inbound/observability.ts), [local recorder](../apps/server/src/composition/sqlite-trace.ts) and [the trace reader](../apps/server/src/observability/reader.ts).

## Redact before storage and export

Use structured fields with bounded values. Before local storage, mask known secrets and sensitive patterns in error messages and stacks. The provider records the error type on the error event. The export adapter also sends the masked message and stack as numbered attributes on a separate error span, with up to 24 parts of 256 characters per field. It strips the remote host from outbound call records. Keep this filtering at the sink boundary so new instrumentation uses it automatically. See [error redaction](../apps/server/src/observability/error-text.ts).

Set `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` or `OTEL_EXPORTER_OTLP_ENDPOINT` to enable remote export. The adapter also reads `OTEL_EXPORTER_OTLP_HEADERS` and `OTEL_SERVICE_NAME`. Without an endpoint, observability stays local. An exporter setup failure leaves the server running, and shutdown closes the reader and disposes both sinks. See [the OpenTelemetry adapter](../apps/server/src/composition/otel-trace.ts).

## Connected services

Settings, Diagnostic export lists the add-ons that say they provide `observability`, `ai-tracing` or `product-analytics`. Each opens Jini's provider settings card, and the key is sealed by the integrations store. A provider is loaded only once a key is saved. Error services get the error's kind, never its text. AI tracing gets names, timing and token counts, never prompts or replies, and needs local tracing on. Product analytics gets usage events while Record anonymous usage is on. Disconnecting stops the service. See [the binding](../apps/server/src/composition/diagnostic-services.ts).

The owner can also connect a collector in Settings, Diagnostic export, under Diagnostic services. The OpenTelemetry add-on saves a sealed connection, and the same Jini provider exports until it is turned off. It runs beside the export form and the launch settings, so two destinations receive the same records when both are set. See [connected services](../apps/server/src/composition/diagnostic-services.ts).

## Saved usage events

Usage events are saved on this computer in `product-usage.sqlite`, beside the trace file, through Jini's local trace store. Each row holds the event name and its time. Rows are removed after 60 days, or oldest first above 50 MiB, on each launch and hourly while the app runs. This limit does not follow the trace file's limits or the diagnostic cleanup setting. The Observability page's Product usage tab reads these counts. Record anonymous usage off stops both saving and sending, and keeps what was already saved until it ages out. `OTEL_*` exporters do not receive these events, and `OM_TRACE=off` saves none. See [the binding](../apps/server/src/composition/product-analytics.ts).
