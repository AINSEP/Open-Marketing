# Timing and logs

Open Marketing records how long pages, requests, database queries, outbound calls, jobs and assistant runs take.
The Diagnostics page (speed and errors), under System at `/diagnostics`, shows P50, P90, P95 and P99 for each one, and the slowest examples step by step.
The assistant can answer the same questions with the `om_observability_summary` tool.

A page or request you leave before it finishes is not a failure, and its time stays out of the percentiles, because it
says when you moved on and not how long loading takes. A row where nothing finished shows how long people waited before
leaving. Errors and timeouts count as failures.

## What is recorded

Names, route templates (such as `GET /api/campaigns/:id`), statement kinds and table names, times and outcomes.
Never request bodies, query values, record ids in labels, access tokens, prompts, chat text, email addresses or client data.
Error messages and stacks are the one kind of free text kept, masked, and also sent by an export when one is set up (see Errors and memory).
Masking removes keys, passwords, email addresses, phone numbers and home folders. An error that quotes a sentence is kept,
and sent, with that sentence.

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

A job a worker claims also records how long it had been due, which attempt it was and how many retries came before it.
Its `om.trace_id` is the trace id saved with the job when it was queued. The request that queued it records the same
id, so the two can be matched.

## On this computer (on by default)

Records go to `observability.sqlite`, beside the app database in the state folder.
They are kept for 60 days, up to 250 MB. Set `OM_TRACE=off` to stop recording. The file can be deleted while the app is stopped.

Records are written in batches off the request path. If a write fails, the batch is dropped and counted in the file's
`trace_counters` table; the request is not affected.
The screen then shows "Problem saving" until a newer record is stored. Reading and sending timings is not itself recorded.
If the file cannot be read, the screen and the tool say that nothing is being recorded, one warning is logged and
the file is left as it is.

A database query gets its own record when it takes 50 ms or longer (at most 20 per request); faster ones are counted on their request.

Start-up is recorded step by step. Inside the add-ons step, each bundled add-on has one record for copying its files and one
for restoring it; add-ons you uploaded are all labeled `uploaded`. A step's time includes the steps inside it, so do not add them up.

## Sending to a log or trace service

Nothing leaves the computer until you set an endpoint. The standard OpenTelemetry settings are used:

| Setting | Meaning |
| --- | --- |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | Base address of an OTLP collector |
| `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` | Full traces address, if it differs |
| `OTEL_EXPORTER_OTLP_HEADERS` | Headers such as an access key, `name=value,name=value` |
| `OTEL_SERVICE_NAME` | Defaults to `open-marketing` |

An exporter that fails logs one warning and never stops the server or a request.

- **AWS:** run the AWS Distro for OpenTelemetry collector (as a sidecar or agent) and point the endpoint at it, for example `http://127.0.0.1:4318`. It forwards to CloudWatch and X-Ray.
- **Google Cloud:** run the OpenTelemetry collector with the Google Cloud exporter, or use the Ops Agent's OTLP receiver, and point the endpoint at it.
- **Render:** set the variables on the service to the collector or vendor address you use; Render also collects the log lines below.
- **Your own server:** run any OTLP collector (with Jaeger, Grafana Tempo or similar behind it) and point the endpoint at it.

Browser spans (page opens, API calls and web vitals) stay in the local store even when export is on, and so do boot spans,
because the OpenTelemetry port cannot yet send a span with its own start and end time.
A slow database query is exported, but stamped with the time it was recorded; its duration is in `om.duration_ms`.

These settings work with any address that accepts OTLP over HTTP. A service that needs signed or short-lived
credentials is reached through a collector, which signs the requests.

## Logs

The server writes one JSON object per line with `time`, `level`, `message`, `traceId`, `spanId`, `operation` and `outcome`.
Lines go to stdout, where a cloud host's log service picks them up and joins them to traces by `traceId`.
The desktop app keeps them on stderr, in its local server log.

## Errors and memory

The local log's `errors` table gets one row for a request that ends in 500 or throws, a failed job, a start-up that fails, a page error from the browser and, in the desktop app, a window or helper process crash. A failed assistant run or tool call gets a row too. A row holds the error class, its failure code, the message and, where there is one, the stack. Keys, passwords, email addresses and phone numbers are hidden before it is saved, and your home folder is written as `~`. A page error carries only its class name, a code and one code position.

The server log line for a failed assistant run or tool call has its error number, step and class, without the message.

An outside export is given the same: class, code, message and stack, hidden by the same rules. The causes of an error are listed under its stack, and your home folder or any other account's is written as `~`. In the export the text is in the `exception.message` and `exception.stacktrace` attributes of an `error …` span, continued in `.2`, `.3` and so on. Hiding does not recognise names or ordinary sentences, so an error message that quotes something you or a provider wrote is sent as written. Prompts, chat records and contact records are not exported.

`resource_samples` gets the server process's memory every 30 seconds and at assistant run and turn boundaries. The desktop app's own processes are not sampled.

A crash that ends the server process is not kept: the store writes after the current turn of the event loop, which a dying process never reaches, and the port has no way to write at once.
