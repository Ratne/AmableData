# Security policy

## Reporting a vulnerability

Please **do not open a public issue**. Email **security@amabledata.com** with a
description, the affected version (`GET /api/health` shows the schema version) and
steps to reproduce. We acknowledge reports within 3 business days and keep you
informed until a fix is released; we are happy to credit you.

## Supported versions

Security fixes land on the latest release. Managed installations are updated
automatically; self-hosted installations should update by redeploying
(`git pull && pnpm self-host:setup --deploy`).

## Scope

The product in this repository (`apps/`, `packages/`) and its default configuration.
Issues in your own Cloudflare account setup, third-party providers or a modified
deployment are out of scope, but tell us if our defaults make them easy to get wrong.

## Form submission privacy in MCP

MCP calls without `contacts:read_sensitive` receive only ordinary submitted
values. This applies to lists, details, archived submissions and reprocessing.
Fields marked sensitive by the form or mapped to a sensitive CRM custom field
are withheld. Delivery request and response text, warnings and error messages
are also withheld because they can quote submitted values. Direct REST reads
keep their existing permission and response behavior. Reprocess replay bodies
created by restricted MCP calls are encrypted at rest so each channel can
receive its own authorized view.
MCP also withholds field copies in contact timeline events because those
snapshots lack the submission's field classification.
Webhook delivery logs expose only delivery metadata to MCP calls without
`contacts:read_sensitive`. The payload, response snippet and free-form error
are withheld. REST delivery logs keep their existing permissions.

New submissions save the field classification in the encrypted payload and
combine it with the current form and CRM settings when read. Older submissions
lack that snapshot. MCP returns a legacy value only when the available form and
custom-field definitions predate the submission with no recorded edits.
Values with ambiguous or missing classification, including archived values,
stay withheld. Authorized users can still consult the original data in the web app.

## Sensitive form values in the CRM

A form field marked sensitive can be mapped only to a contact custom field that
is also marked sensitive, where CRM permissions mask it. Saving or duplicating a
form with any other destination is refused. A mapping saved before this rule does
not block unrelated edits to the form.

Processing and reprocessing apply the same rule with the classification saved at
acceptance and the current one. A value that was sensitive in either is not
written to an ordinary field, used to find a contact, sent to validation apps or
copied to the `form.submitted` event. The submission is kept, existing CRM values
stay as they are, the other fields are saved, and a warning names the field without
its value. Submissions without a saved classification use the current one.

Values written to ordinary CRM fields before this rule are not changed.

## Files uploaded with forms

Files sent through a form's file field are stored privately in R2 under the
submission and are never served by public routes. They download only through
the authenticated submissions API, with the same visibility as the submission
values. The whole submission is validated (rate limits, Turnstile, allowed
domains, fields, sizes, formats) before any file is stored, and each file's first
bytes must match its extension. Notifications, webhooks and automations carry
file names and the link to the submission, never the files. Erasing a submission
deletes its files. File fields cannot be written to the contact.

## Sensitive checkout values in the CRM

Checkout configuration uses the same sensitive mapping rule as forms. New or
changed incompatible mappings are rejected. Unrelated edits remain available
for existing checkouts and incompatible mappings cannot be duplicated.

Checkout processing uses the current field classification. A legacy mapping
to an ordinary CRM field is skipped and reported with the field key only.
The other fields and the payment are processed normally.

## Hardening checklist for self-hosted installations

- Keep `PASSWORD_PEPPER`, `AUTH_ENCRYPTION_KEY`, `EMAIL_TOKEN_SECRET` and
  `EDGE_GATEWAY_SECRET` as Wrangler secrets, unique per installation.
- Never deploy with `ENVIRONMENT=dev` (it enables development-only routes).
- Configure Turnstile and use a dedicated Cloudflare account or a minimally scoped
  API token for DNS automation.
