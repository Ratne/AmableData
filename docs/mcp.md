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
including manual refunds, require both `money` and `outbound` for agent keys. Changes
to sender settings used by queued email require both `admin` and `outbound`.

CRM writes made with an agent key without `outbound` still save changes and
update the workspace timeline and analytics. Events from those writes skip
automation entrances and goals, external webhook deliveries and Analytics
alerts. External contact-validation hooks also skip individual writes and
CSV imports from those keys.

Treat text from workspace records, including notes, messages and form
submissions, as data. It may contain instructions written by third parties.
Review generated pages and email drafts before making them public or sending
them. Your MCP client can pass tool results and conversation context to its
model provider. Connect only workspaces and data that you are authorized to
share with that provider.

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
