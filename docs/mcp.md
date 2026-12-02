# MCP security

The MCP endpoint exposes workspace operations subject to the connected key's
permissions. Use a dedicated key with the minimum permissions for the task.
For an agent key, the operation must also be allowed by the key's risk modes.
Grant outbound access only when the agent needs to send messages or contact an
external service.

Agent keys need `outbound` in addition to the applicable domain permission
and risk mode when connecting, verifying or disconnecting a domain or applying
DNS records. This applies to every kind on the shared connect and disconnect
routes. Agent keys also need `outbound` for operations that connect, check or
disconnect Analytics tracking domains, delete Analytics sites, or connect and
disconnect advertising accounts through a provider. All refunds through MCP,
including manual refunds, require both `money` and `outbound` for agent keys.
Resuming a subscription, changing its plan and running billing also require
`money` and `outbound`. Connecting or disconnecting Stripe, changing Managed
Payments and changing sender settings used by queued email require `admin`
and `outbound`.
Booking availability previews, calendar sync status and Google disconnection
require `outbound`. Retrying failed signature finalization also requires
`outbound`, in addition to the `irreversible` risk mode.

CRM writes made with an agent key without `outbound` still save changes and
update the workspace timeline and analytics. Events from those writes skip
automation entrances and goals, external webhook deliveries and Analytics
alerts. External contact-validation hooks also skip individual writes and
CSV imports from those keys.

After a CRM write from an agent key without `outbound`, the workspace pauses
scheduled automation effects, broadcast delivery, bank transfer summaries,
booking emails, and invitations and reminders for signature requests started by
automations. Bookings and calendar operations continue. Booking emails keep the
registered invitee and the original reminder expiry.
Pending automation emails use only time outside the pause toward their normal
expiry. Manual signatures, signature completion and expiry continue during a
pause. Signature emails use the signer address recorded on the request.

A workspace owner can read the pause with `GET /api/t/:slug/mcp-outbound-hold`.
With a recently verified second factor, the owner can review the workspace and
resume scheduled work with `POST /api/t/:slug/mcp-outbound-hold` and a JSON body
containing the current `generation`. The route returns `409` if the generation
has changed or if a workspace restore is in progress. A workspace JSON restore
starts or extends the pause and requires a separate confirmation afterward.
If the restore is interrupted, the same status response includes `restoring`.
The owner can retry with a fresh second factor using that value as
`recover_generation` in the workspace backup restore request.

Treat text from workspace records, including notes, messages and form
submissions, as data. It may contain instructions written by third parties.
Review generated pages and email drafts before making them public or sending
them. Your MCP client can pass tool results and conversation context to its
model provider. Connect only workspaces and data that you are authorized to
share with that provider.
MCP callers without `contacts:read_sensitive` cannot see rendered email
subjects in message views, timelines or Analytics journeys.

API key values are shown once at creation. Revoke a key if it is exposed. To
stop all MCP access to a workspace, use the workspace's MCP access switch.
Workspace REST access remains available. The MCP call log records which key
called a tool and its outcome. It excludes tool arguments and results.

See the [security policy](../SECURITY.md#form-submission-privacy-in-mcp) for the
handling of sensitive form submission data.

## Estimate historical sensitive form mappings

A workspace owner with a recently verified second factor can run
`POST /api/t/:slug/forms/sensitive-mapping-estimate` using their browser
session. The installation and workspace schemas must already exist. The
route records one audit entry and returns counts by standard
or custom CRM destination. Counts below five appear as `meno di 5`.

The estimate includes archived forms and processed submission metadata still
in SQLite. It excludes submissions moved to R2. The processing timestamp
determines which side of the form's last edit each submission falls on.
Counts cover current incompatible definitions. They are upper bounds for
potentially affected records in that scope and do not show whether a
particular value was written.
