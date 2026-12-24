# JavaScript automation steps

A sequence can run JavaScript in the installation’s Cloudflare account. Give the step named inputs, return JSON and declare the paths that later actions and decisions can use. The workspace’s published automation version pins the code and the selected package versions. [Guide for workflow authors](https://amabledata.com/docs/marketing/javascript-steps)

## Run a first preview

An owner or administrator enables JavaScript in the workspace. A signed-in owner, admin or marketer can then open a sequence, add a JavaScript step and run a preview. The API example below uses the same preview endpoint as the editor. Requests are relative to `/api/v2/t/{workspace}`; use the normal authenticated, CSRF-protected session. API keys cannot run a preview or create, replace, restore or publish a graph containing a JavaScript step.

`POST /automationRuntime/preview`

```json
{
  "step": {
    "type": "javascript",
    "id": "rome",
    "code": "const { hour, minute } = time.now('Europe/Rome'); return { hour, minute, open: hour >= 9 && hour < 18 };",
    "inputs": {},
    "outputs": [
      { "path": ["hour"], "type": "number" },
      { "path": ["minute"], "type": "number" },
      { "path": ["open"], "type": "boolean" }
    ]
  },
  "inputData": {},
  "now": "2026-03-29T01:00:00Z"
}
```

A successful response has `output` equal to `{"hour":3,"minute":0,"open":false}`, `logs` equal to `[]`, `requests` equal to `0` and an integer `elapsed_ms`. Change the instant to `2026-03-29T00:59:00Z` to see 01:59 before Italy’s daylight-saving change. The helper accepts IANA zones and uses the same instant throughout one execution and its retries.

## Connect a result to the next step

Input sources are `literal`, `contact`, `event`, `clock` and `output`. A contact source selects a built-in field or an available, non-sensitive custom field such as `custom.region`. Event inputs include `type`, `id`, `occurred_at` and the documented fields for that trigger, such as `amountMinor` on a paid order. With `contact_id`, preview resolves selected contact fields using the caller’s CRM access. With sample data, set each input by its alias in `inputData`.

The following decision branch follows a step with ID `rome`. A mixed branch has an empty legacy `filter` and a `when` expression. Combine output tests and contact-filter leaves in nested `and` or `or` groups. The first matching branch wins.

```json
{
  "id": "during_hours",
  "filter": { "type": "group", "op": "and", "conditions": [] },
  "when": { "type": "output", "step_id": "rome", "path": ["open"], "operator": "equals", "value": true }
}
```

A later action can map `{"type":"output","step_id":"rome","path":["hour"]}` to an input named `localHour` and use `{{ inputData.localHour }}` in supported text fields. A **Set contact field** step can bind its scalar value with `value_from`. HTTP response capture uses `capture: "json"` or `"text"` and declares paths such as `["status"]` or `["body","reference"]`.

Declare each output as text, number, boolean, date, object, list or null. Use an empty path for the whole return value. Use `optional: true` for a field that may be absent, then supply `fallback` on its consuming input or guard the path with `is_not_empty`. The engine keeps zero, false and null distinct from a missing property. A later goal, a manual sequence entry or a transfer may skip a producer. Sibling branches have independent execution data. The general graph simulator accepts `step_outputs` with example results keyed by producer ID and only uses them after the producing step is reached.

## HTTP and npm

A script selects administrator-approved destination IDs before using `fetch`. Each destination grants an exact public HTTPS endpoint, methods and query parameter names. The installation adds its configured credential and an idempotency key before sending. The script may provide `Accept` and `Content-Type`; the response exposes `status`, `ok`, `text()`, `json()` and the filtered headers. A preview uses explicit sample responses for its HTTP calls. For example, a GET sample is `{"url":"https://api.example.com/status","method":"GET","status":200,"body":"{\"ready\":true}"}`. The optional `content_type` field populates `response.headers.get("content-type")`. Add the sample to the preview request’s `fixtures` array after approving that destination.

An administrator selects a public npm package and an exact version for this installation. The builder resolves dependencies, verifies registry integrity and advisories, and creates a browser-compatible bundle with install scripts disabled. A successful build makes that version available to a script through `require('package-name')` after the author selects it in `libraries`. Node-only modules or native binaries need a different integration. Ordinary scripts and the Rome example need no npm dependency.

## Runtime API

All paths use the workspace prefix above. An authenticated editor can read the catalog and run previews. Configuration and reconciliation writes require `settings:manage` and a fresh second-factor check. The interactive OpenAPI reference for each installation includes request and response schemas.

| Method and path | Request or result |
| --- | --- |
| `GET /automationRuntime/catalog` | Settings, available destinations and exact library versions. Credential values are write-only. |
| `PATCH /automationRuntime/settings` | Pass `expected_generation` from the catalog and the settings to change, for example `{"expected_generation":1,"enforce_http":true,"enabled":true}`. |
| `PUT /automationRuntime/destinations/{id}` | Create with `expected_revision: 0` or update with the current revision. Configure the exact URL, methods, allowed query names, timeout, rate limit, retry window and optional credential. |
| `POST /automationRuntime/libraries` | For example, `{"name":"decimal.js","version":"10.6.0"}`. Read the catalog until this version is ready or the build reports a failure. |
| `PATCH /automationRuntime/libraries` | Choose an existing name and version and set `enabled` to revoke or re-enable it. |
| `POST /automationRuntime/preview` | Step, sample `inputData`, optional instant, contact and HTTP fixtures. Returns typed output, preview logs, request count and elapsed time. |
| `GET /automationRuntime/inventory` | Paginated HTTP usage across drafts, published versions and active enrollments, with methods and parameter names. |
| `POST /automationRuntime/adopt` | Copy an existing version’s credential header to a matching destination using `destination_id`, `version_id`, `step_id`, `header` and `expected_revision`. |
| `GET /automationRuntime/holds` | Paginated calls awaiting reconciliation, plus the current restore-review tag. |
| `POST /automationRuntime/reconcile` | Supply `execution_key` and `ordinal`. Use `confirmed` with verified `status` and optional `body`, `not_sent` only after checking the receiver, or `cancel_position` to stop that branch. |
| `POST /automationRuntime/restore-review` | Supply the exact `tag` returned by the holds endpoint after checking the installation’s restore. |

List endpoints accept one-based `page` and `limit` (up to 100). A revision or generation conflict means another administrator changed that record. Reload the catalog before submitting changes.

## Upgrade, limits and recovery

JavaScript starts disabled. Before enabling it in an existing installation, inventory HTTP steps, authorize their destinations and configure credentials. Existing published HTTP versions can operate during the transition. Activating HTTP enforcement applies it to those versions as well. Automation settings, queue state and typed outputs stay in the installation. Credentials and private branch data are encrypted. The engine discards branch data when the position ends. Script console output is available in the interactive preview.

Configure a retry window for writes only when the receiving service actually deduplicates on `Idempotency-Key` for at least that long. When a write might have reached the service, the engine holds the position. Verify the operation at the receiver before recording its result. A pre-send marker in the installation’s private R2 bucket survives a restore of the Engine database. The marker follows the triggering event, published version, branch and step across rebuilt enrollments and sequence transfers. Each sibling branch has a separate identity. Supply a stable `event_id` for repeated API goals or an `Idempotency-Key` for repeated manual enrollment requests. A manual enrollment without that key starts a fresh execution. Pre-upgrade positions whose original cause is unavailable require review before a new write after restore. Administrative review and an operation’s own reconciliation are separate steps. Republishing or enabling the runtime does not resend an uncertain write.

The current sandbox allows 64 KiB of source, 128 KiB of input, 64 KiB of JSON output, up to five fetch calls, up to 256 KiB per fetch response and a 15-second overall deadline. Preview console output is limited to 16 KiB. CPU, heap, pending jobs and installation concurrency are bounded. The default workspace allowance is 5,000 script runs per day including previews. A capacity hold is retried automatically.

The installation needs Cloudflare Workers Paid for Dynamic Workers. Package builds use Cloudflare Containers, with immutable artifacts and write markers in private R2. Cloudflare charges the installation owner according to their plan and usage. [Dynamic Workers pricing](https://developers.cloudflare.com/dynamic-workers/pricing/) · [Containers pricing](https://developers.cloudflare.com/containers/pricing/) · [R2 pricing](https://developers.cloudflare.com/r2/pricing/)
