# Timing and logs

Open Marketing records how long pages, requests, database queries, outbound calls, jobs and assistant runs take.
The Observability page (speed and errors), under System at `/observability`, shows P50, P90, P95 and P99 for each one, and the slowest examples step by step.
The assistant can answer the same questions with the `om_observability_summary` tool.

A page or request you leave before it finishes is not a failure, and its time stays out of the percentiles, because it
says when you moved on and not how long loading takes. A row where nothing finished shows how long people waited before
leaving. Errors and timeouts count as failures.

## What is recorded

Names, route templates (such as `GET /api/campaigns/:id`), statement kinds and table names, times and outcomes.
Never request bodies, query values, record ids in labels, access tokens, prompts, chat text, email addresses or client data.
Local diagnostics keep masked error messages and stacks. Masking removes keys, passwords, email addresses, phone numbers and home folders. Error exports carry classes and codes.

An outbound call records the other side's host and port and the reply status, never the path or query. This includes
sign-ins and the sites the assistant searches and reads, so their host names are in the log on this computer. An export gets the method, status and time
of an outbound call, never its host.

An assistant run records its provider, model, retries, waiting times and the token counts the provider reported, and each
tool call records the tool's name. A count nobody reported is left out. An export gets these too.

A model's request for a tool that is refused before the tool starts (wrong input, not allowed, a failed check) is
recorded as a failed tool call with its error code. An approval card that is waiting or declined shows as the approval
step only.

A call to a tool name that does not exist is recorded as a failed tool call under that name, masked and cut to 96
characters. A name is recorded once a minute, and at most twenty names a minute.

A run through a command line AI also records, in the local log only, when the tool was started, began waiting for its
model, and first thought, used a tool and wrote text. Each step lasts from the one before, to show where the wait was. A
tool kept running from an earlier message has no start steps. A stopped run records none.

A job a worker claims also records how long it had been due, which attempt it was and how many retries came before it. A job queued while a request or another job was being traced runs under that trace.

## On this computer (on by default)

Records go to `observability.sqlite`, beside the app database in the state folder.
They are kept for up to 30 days, up to 250 MB. Set `OM_TRACE=off` to stop recording. The file can be deleted while the app is stopped.

Records are written in batches off the request path. If a write fails, the batch is dropped and counted in the file's
`trace_counters` table; the request is not affected.
The screen then shows "Problem saving" until a newer record is stored. Reading and sending timings is not itself recorded.
If the file cannot be read, the screen and the tool say that nothing is being recorded, one warning is logged and
the file is left as it is.

A database query gets its own record when it takes 50 ms or longer (at most 20 per request); faster ones are counted on their request.

Start-up is recorded step by step. Inside the add-ons step, each bundled add-on has one record for copying its files and one
for restoring it; add-ons you uploaded are all labeled `uploaded`. A step's time includes the steps inside it, so do not add them up.

## Sending to a log or trace service

Local recording is on by default. To send selected figures to an OTLP HTTP collector, open
**Settings → Diagnostic export**, enter the collector's base address, choose the records to send,
and save. Use HTTPS for a remote address. HTTP is available for a collector on this computer.

For an authenticated collector, store its credential for that address in the write-only credential
form. Use the saved name in the export card. The app reads the sealed credential for each batch.
The export carries structured timings, measurements and error types. Message text and stacks stay
in the local diagnostics file. Collector credentials go in HTTP authentication headers.

The assistant can inspect and change this setting with `om_diagnostic_export_get` and
`om_diagnostic_export_set`. The owner approves changes made through the assistant.

Existing launch configuration still accepts `OTEL_EXPORTER_OTLP_ENDPOINT`,
`OTEL_EXPORTER_OTLP_TRACES_ENDPOINT`, `OTEL_EXPORTER_OTLP_HEADERS`, and `OTEL_SERVICE_NAME`.
The first saved choice in Settings takes over from the launch environment.

## Logs

The server writes one JSON object per line with `time`, `level`, `message`, `traceId`, `spanId`, `operation` and `outcome`.
Lines go to stdout, where a cloud host's log service picks them up and joins them to traces by `traceId`.
The desktop app keeps them on stderr, in its local server log.

## Errors and memory

The local log's `errors` table gets one row for a request that ends in 500 or throws, a failed job, a start-up that fails, a page error from the browser and, in the desktop app, a window or helper process crash. A failed assistant run or tool call gets a row too. A row holds the error class, its failure code, the message and, where there is one, the stack. Keys, passwords, email addresses and phone numbers are hidden before it is saved, and your home folder is written as `~`. A page error carries only its class name, a code and one code position.

The server log line for a failed assistant run or tool call has its error number, step and class, without the message.

The local stack includes the causes of the error. An exported exception carries its class and any safe error code.

`resource_samples` gets the server process's memory every 30 seconds and at assistant run and turn boundaries. The desktop app's own processes are not sampled.

A crash that ends the server process is not kept: the store writes after the current turn of the event loop, which a dying process never reaches, and the port has no way to write at once.

## Explain a failure

From a checkout with dependencies installed, use `pnpm explain-failure observability.sqlite --trace ID`. Supply the path to the trace file and replace `--trace` with `--run` or `--job` to follow an exact run or job ID. The command opens the existing file read-only. It prints up to 500 ordered records and identifies missing evidence and incomplete reads. It respects `OM_TRACE=off`.

A recovered error belongs to a step that finished successfully. A fallback means the operation used an alternative, such as the previous model list. An error with no matching outcome stays unclassified. Timestamps only control display order.
