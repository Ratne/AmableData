# MCP security

The MCP endpoint exposes workspace operations subject to the connected key's
permissions. Use a dedicated key with the minimum permissions for the task.
For an agent key, the operation must also be allowed by the key's risk modes.
Grant outbound access only when the agent needs to send messages or contact an
external service.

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
