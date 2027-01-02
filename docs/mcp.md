# Connect an AI agent with MCP

The Model Context Protocol (MCP) connects a compatible AI client to an amable
workspace. Agents can read records and prepare forms, pages, emails and
automations. Publishing and external actions depend on the permissions and
risk settings of the connected key.

## Create and connect a key

1. Open **AI Agents (MCP)** in the workspace. Create a key and verify the
   action with your second factor. Choose a preset such as **Read only** or
   **Prepare drafts**, then review the permissions and expiry.
2. Use **Copy JSON** to copy the configuration after creation. For Claude
   Code, save it in a private `.mcp.json` in your project. For MCP Inspector,
   save it to a private JSON file and select it with `--config` and
   `--server amabledata`. Keep that file out of version control. The full
   key value appears only at creation.
3. Use **Test connection** in the workspace, then ask the connected client
   to call `whoami`. Check the workspace, key and permissions before asking it
   to make changes.

The endpoint is `https://<installation>/api/mcp/t/<workspace>`. Configure the
client with an `Authorization: Bearer <AGENT_KEY>` header.

```json
{
  "mcpServers": {
    "amabledata": {
      "type": "http",
      "url": "https://<installation>/api/mcp/t/<workspace>",
      "headers": {
        "Authorization": "Bearer <AGENT_KEY>"
      }
    }
  }
}
```

The server is stateless. It uses POST for Streamable HTTP and does not issue
session IDs. A client reading `tools/list` follows each `nextCursor` by passing
it as `params.cursor` in the next request. The final page has no cursor.
`search_operations` and `describe_operation` help find workspace operations
outside the named tool list. `call_operation` applies the same permission
checks as named tools.
The `?tools=` query does not narrow the list in this version. Set the key's
scopes to reduce what a client can discover.

Claude Code 2.1.334 negotiates MCP 2026-07-28. MCP Inspector 2.5.0 negotiates
2025-06-18 with the HTTP configuration above. Both were tested on a local
workspace with synthetic data. Cursor's remote command requires an active
desktop session. Cursor compatibility has yet to be verified in that session.

## Permissions and limits

A key's scopes are limited by the creator's current role. Agent keys also have
per-class modes for publish, outbound, irreversible, money and admin.
A request can require more than one class. For example, publishing a page
with external resources or a native Form, Booking or Checkout widget needs
both publish and outbound. The Prepare drafts preset can create and edit drafts
and leaves these classes disabled. Operations in confirm mode stay blocked
until interactive confirmations are available.

JavaScript automation steps have a read-only MCP reference at
`amable://reference/automations/steps/javascript`. Use a signed-in workspace session
to create, edit, restore or publish a JavaScript graph and to preview its code.
Owners and admins approve HTTP destinations, credentials and exact npm versions in
the CRM. [JavaScript automation guide and API examples](automation-javascript.md)


Each tool-list page is capped at 110,000 bytes. Large tool results may omit
details or ask for fewer rows. Use the requested cursor or field selection to
continue. Legacy JSON-RPC batches support up to 20 messages, and request JSON
supports up to 128 nested containers.

| Result                                    | What to check                                                                                                       |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| HTTP 401                                  | Verify the workspace address and key. Check expiry, revocation and the creator's membership.                        |
| HTTP 403 `mcp_disabled`                   | Ask a workspace admin to check the MCP access switch.                                                               |
| HTTP 403 `agent_key_mcp_only`             | Agent keys work only on the MCP endpoint, not on the REST API.                                                       |
| HTTP 429                                  | Wait for the interval in `Retry-After` before retrying.                                                             |
| Tool `forbidden` or `risk_class_disabled` | Check the named scope or risk class. Use an authorized key only if the action is intended.                          |
| Tool 409 on an edit                       | Read the current revision, then reapply the changes to that revision.                                               |
| Tool 423 on an edit                       | Stop and contact the person holding the edit lock.                                                                  |

## Named tools

The client only sees the tools permitted for its key. The registry includes
contacts and tasks, CRM search and Analytics, automations, templates and
broadcasts, pages, forms, booking, courses, signatures and checkout operations.
Videos have no named tools: agents find their operations with `search_operations`
(English words: "create video", "video embed code", "video statistics") and run them
with `call_operation`. The `amable://reference/videos` resource has the operation ids,
the rules and ready examples; see [Videos](videos.md#mcp).
The table is generated from the server registry. Run
`MCP_UPDATE_TOOL_DOCS=1 pnpm vitest run apps/core/test/mcp/docs.test.ts`
after changing the registry.

<!-- mcp:tools:start -->

<!-- prettier-ignore -->
| Tool | Purpose |
| --- | --- |
| `whoami` | Workspace and permissions of this key |
| `search_operations` | Search the amabledata API |
| `describe_operation` | Describe an API operation |
| `call_operation` | Call an API operation |
| `describe_page_builder` | Landing page document reference |
| `search_contacts` | Search contacts |
| `get_contact` | Get a contact |
| `create_contact` | Create a contact |
| `update_contact` | Update a contact |
| `get_contact_timeline` | Contact activity timeline |
| `tag_contact` | Apply tags to a contact |
| `untag_contact` | Remove a tag from a contact |
| `list_tags` | List tags |
| `search_companies` | Search companies |
| `global_search` | Search contacts, companies and notes |
| `add_note` | Add a note |
| `list_tasks` | List tasks |
| `create_task` | Create a task |
| `complete_task` | Complete a task |
| `list_pipelines` | List pipelines and stages |
| `list_opportunities` | List opportunities (deals) |
| `create_opportunity` | Create an opportunity (deal) |
| `update_opportunity` | Update an opportunity (move stage, value, status) |
| `list_orders` | List orders |
| `get_order` | Get an order |
| `create_order` | Create an order |
| `record_payment` | Record a payment on an order |
| `refund_order` | Refund an order (full or partial) |
| `list_products` | List products and plans |
| `list_subscriptions` | List subscriptions |
| `cancel_subscription` | Cancel a subscription |
| `get_checkout` | Get a checkout with its sales stats |
| `send_email` | Send one email to a contact |
| `list_broadcasts` | List email broadcasts |
| `get_broadcast_stats` | Broadcast delivery and engagement stats |
| `list_automations` | List automations |
| `trigger_automation_goal` | Fire an API goal of the automations for a contact |
| `enroll_in_automation` | Enroll a contact in an automation |
| `list_forms` | List forms |
| `list_form_submissions` | List form submissions |
| `list_bookings` | List bookings |
| `check_availability` | Bookable slots of an event type |
| `create_booking` | Book on behalf of a contact |
| `list_conversations` | List inbox conversations |
| `reply_conversation` | Reply in a conversation (or add an internal note) |
| `send_esign_request` | Send a document for e-signature |
| `list_esign_requests` | List e-signature requests |
| `list_analytics_sites` | List tracked websites |
| `analytics_overview` | Website KPIs over a range |
| `analytics_timeseries` | Website metrics per interval |
| `analytics_breakdown` | Top pages, sources, campaigns, countries… |
| `list_reports` | List reports |
| `run_report` | Run a report |
| `list_pages` | List landing pages |
| `validate_page` | Validate a page document or saved draft |
| `create_page` | Create a landing page (draft) |
| `get_page` | Get a landing page with its draft |
| `update_page` | Update title, path, domain, SEO or settings of a page |
| `save_page_draft` | Replace the draft document of a page |
| `preview_page` | Rendered HTML of the draft |
| `update_page_draft` | Edit nodes in a canvas page draft |
| `publish_page` | Publish the draft of a page |
| `unpublish_page` | Take a landing page offline |
| `list_page_versions` | List the published versions of a page |
| `restore_page_version` | Restore a page draft from a published version |
| `duplicate_page` | Copy a page into a new draft |
| `list_media` | List library files |
| `upload_media` | Upload an image for the pages |
| `list_course_events` | List course events |
| `create_course_event` | Create a course event |
| `list_courses` | List courses |
| `create_course` | Create a course (draft) |
| `update_course` | Update a course or its access rules |
| `get_course_outline` | Modules and lessons of a course |
| `publish_course` | Publish a course |
| `preview_course_as_contact` | What a contact sees of the courses |
| `create_course_module` | Add a module to a course |
| `update_course_module` | Update a module or its access rules |
| `create_course_lesson` | Add a lesson to a module (draft) |
| `get_course_lesson` | Get a lesson with its content |
| `update_course_lesson` | Update a lesson, its content or access rules |
| `publish_course_lesson` | Publish a lesson |
| `add_lesson_file` | Attach a small file to a lesson |
| `import_lesson_file` | Attach a file to a lesson from a URL |
| `import_lesson_video` | Add a lesson video from a URL |
| `start_lesson_video_upload` | Upload a local video to a lesson (signed links for curl) |
| `get_lesson_video` | Status of a lesson video |
| `list_course_students` | Students of a course with their progress |
| `get_contact_courses` | Course progress of a contact |
| `list_members` | List workspace members |
| `preview_email` | Preview an email |
| `list_email_templates` | List email templates |
| `get_email_template` | Get an email template |
| `create_email_template` | Create an email template |
| `update_email_template` | Update an email template |
| `get_broadcast` | Get an email broadcast |
| `create_broadcast` | Create a draft broadcast |
| `update_broadcast` | Update a draft broadcast |
| `validate_broadcast` | Validate a draft broadcast |
| `schedule_broadcast` | Schedule a broadcast |
| `pause_broadcast` | Pause a broadcast |
| `cancel_broadcast` | Cancel a broadcast permanently |
| `describe_search` | CRM search reference |
| `validate_automation` | Validate an automation |
| `describe_email_builder` | Email builder reference |
| `describe_form_builder` | Form builder reference |
| `validate_form` | Validate a form and simulate a submission |
| `send_test_email` | Send a test email |
| `create_form` | Create a form |
| `update_form` | Update a form |
| `get_form` | Get a form definition |
| `get_form_embed` | Get the form embed and hosted URL |
| `list_booking_event_types` | List booking event types |
| `create_booking_event_type` | Create a booking event type |
| `update_booking_event_type` | Update a booking event type |
| `reschedule_booking` | Reschedule a booking |
| `cancel_booking` | Cancel a booking |
| `list_esign_templates` | List signature templates and readiness |
| `list_automation_enrollments` | List automation enrollments |
| `get_automation_stats` | Read automation statistics |
| `describe_automation_builder` | Automation builder reference |
| `get_automation` | Get an automation draft |
| `create_automation` | Create an automation draft |
| `update_automation` | Update an automation |
| `save_automation_draft` | Save an automation draft |
| `publish_automation` | Publish an automation |
| `unpublish_automation` | Stop an automation |
| `simulate_automation` | Simulate an automation |

<!-- mcp:tools:end -->

## Schedule a sequence step

The `delay` step can resume at a specific local time after its minimum duration.

```json
{
  "id": "prelaunch-wait",
  "type": "delay",
  "duration": { "amount": 1, "unit": "days" },
  "resume_at": { "time": "18:00", "time_zone": "Europe/Rome" }
}
```

In this example the timer waits at least 24 hours, then resumes at the first
eligible 18:00 in Rome. Omit `time_zone` to use the contact's time zone with the
automation or workspace fallback. Use either `resume_at` or `window` on a step.

## Security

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
Importing a lesson video or file, or the file of a video, from a URL (the
server downloads it) also requires `outbound`.

CRM writes made with an agent key without `outbound` still save changes and
update the workspace timeline and analytics. Events from those writes skip
automation entrances and goals, external webhook deliveries and Analytics
alerts. External contact-validation hooks also skip individual writes and
CSV imports from those keys.

Uploading a file, saving a section and working on a page draft do not pause
anything. After any other CRM write from an agent key without
`outbound`, including a new address for a live page, the workspace pauses
scheduled automation effects, broadcast delivery, bank transfer summaries,
booking emails, and invitations and reminders for signature requests started by
automations. Bookings and calendar operations continue. Booking emails keep the
registered invitee and the original reminder expiry.
Pending automation emails use only time outside the pause toward their normal
expiry. Manual signatures, signature completion and expiry continue during a
pause. Signature emails use the signer address recorded on the request.

Workspace owners see a notice in the app while the pause is on, with a button to
resume. The same state is available at `GET /api/t/:slug/mcp-outbound-hold`.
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
