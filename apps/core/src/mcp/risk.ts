import type { Permission } from '@amable/core';
import { catalog, missingPermissions, type Catalog, type CatalogOperation } from './catalog';
import type { AgentPolicy } from './policy';

export { agentPolicy } from './policy';

export type RiskClass =
  'read' | 'write' | 'publish' | 'outbound' | 'irreversible' | 'money' | 'admin' | 'secret';

interface RiskRule {
  readonly field: string;
  readonly is:
    'present' | 'absent' | { equals: string | number | boolean | null } | { maxItems: number };
  readonly class: RiskClass;
}

export interface RiskEntry {
  readonly class: RiskClass;
  readonly reason: string;
  readonly when?: readonly RiskRule[];
  readonly secretInput?: readonly string[];
  readonly secretOutput?: readonly string[];
  /** Agent keys also need outbound, either always or when the named string is nonempty. */
  readonly external?: true | { readonly nonEmptyString: string };
}

const READ: RiskEntry = { class: 'read', reason: 'Reads workspace data.' };
const FUNNEL_TRANSPORT = ['nodes.*.config.headers', 'nodes.*.config.url', 'nodes.*.config.body'];
const PROXY_RECIPES = ['proxy.cloudflare', 'proxy.nginx'];

export const RISK_ENTRIES: Readonly<Record<string, RiskEntry>> = {
  // CRM
  'crm.post_contacts': { class: 'write', reason: 'Create a contact.' },
  'crm.delete_contacts_id': { class: 'write', reason: 'Soft-delete a contact.' },
  'crm.patch_contacts_id': { class: 'write', reason: 'Update a contact.' },
  'crm.post_contacts_id_restore': { class: 'write', reason: 'Restore a soft-deleted contact.' },
  'crm.post_contacts_id_merge': { class: 'irreversible', reason: 'Merge contacts into this one.' },
  'crm.post_contacts_id_tags': { class: 'write', reason: 'Apply tags to a contact.' },
  'crm.delete_contacts_id_tags_tag_id': { class: 'write', reason: 'Remove a tag from a contact.' },
  'crm.post_lead_sources': { class: 'admin', reason: 'Create a lead source.' },
  'crm.get_address_suggestions': { class: 'outbound', reason: 'Suggest postal addresses.' },
  'crm.post_companies': { class: 'write', reason: 'Create a company.' },
  'crm.delete_companies_id': { class: 'write', reason: 'Soft-delete a company.' },
  'crm.patch_companies_id': { class: 'write', reason: 'Update a company.' },
  'crm.post_companies_id_restore': { class: 'write', reason: 'Restore a company.' },
  'crm.post_tag_categories': { class: 'admin', reason: 'Create a tag category.' },
  'crm.delete_tag_categories_id': {
    class: 'irreversible',
    reason: 'Delete a tag category (its tags become uncategorized).',
  },
  'crm.patch_tag_categories_id': { class: 'admin', reason: 'Update a tag category.' },
  'crm.post_tags': { class: 'write', reason: 'Create a tag.' },
  'crm.delete_tags_id': {
    class: 'write',
    reason: 'Delete a tag (contacts stop having it; restorable).',
  },
  'crm.patch_tags_id': { class: 'write', reason: 'Update a tag.' },
  'crm.post_tags_id_restore': {
    class: 'write',
    reason: 'Restore a deleted tag (with its contact links).',
  },
  'crm.post_tags_id_apply': {
    class: 'irreversible',
    reason: 'Changes many contact memberships and can trigger automation for each contact.',
    when: [{ field: 'contact_ids', is: { maxItems: 1 }, class: 'write' }],
  },
  'crm.post_tags_id_remove': {
    class: 'irreversible',
    reason: 'Changes many contact memberships and can trigger automation for each contact.',
    when: [{ field: 'contact_ids', is: { maxItems: 1 }, class: 'write' }],
  },
  'crm.post_notes': { class: 'write', reason: 'Add a note.' },
  'crm.delete_notes_id': { class: 'irreversible', reason: 'Delete a note.' },
  'crm.patch_notes_id': { class: 'write', reason: 'Update a note.' },
  'crm.post_custom_fields_entity': { class: 'admin', reason: 'Create a custom field.' },
  'crm.post_custom_fields_entity_tabs': { class: 'admin', reason: 'Create a custom field tab.' },
  'crm.delete_custom_fields_entity_tabs_id': {
    class: 'admin',
    reason: 'Delete a custom field tab (fields become ungrouped).',
  },
  'crm.patch_custom_fields_entity_tabs_id': {
    class: 'admin',
    reason: 'Update a custom field tab.',
  },
  'crm.post_custom_fields_entity_groups': {
    class: 'admin',
    reason: 'Create a custom field group inside a tab.',
  },
  'crm.delete_custom_fields_entity_groups_id': {
    class: 'admin',
    reason: 'Delete a custom field group.',
  },
  'crm.patch_custom_fields_entity_groups_id': {
    class: 'admin',
    reason: 'Update a custom field group.',
  },
  'crm.delete_custom_fields_entity_id': {
    class: 'irreversible',
    reason: 'Delete a custom field and its values.',
  },
  'crm.patch_custom_fields_entity_id': {
    class: 'admin',
    reason: 'Update a custom field (type and key are immutable).',
  },
  'crm.post_tasks': { class: 'write', reason: 'Create a task.' },
  'crm.delete_tasks_id': { class: 'write', reason: 'Delete a task.' },
  'crm.patch_tasks_id': { class: 'write', reason: 'Update a task.' },
  'crm.post_tasks_id_complete': {
    class: 'write',
    reason: 'Complete a task (emits task.completed).',
  },
  'crm.post_tasks_id_reopen': { class: 'write', reason: 'Reopen a completed task.' },
  'crm.post_tasks_id_restore': { class: 'write', reason: 'Restore a deleted task.' },
  'crm.post_appointments': { class: 'write', reason: 'Create an appointment.' },
  'crm.delete_appointments_id': {
    class: 'outbound',
    reason: 'Delete an appointment (a linked booking is cancelled and the invitee notified).',
  },
  'crm.patch_appointments_id': {
    class: 'outbound',
    reason:
      'Update an appointment (status=cancelled emits appointment.cancelled and cancels the linked booking, notifying the invitee).',
  },
  'crm.post_pipelines': { class: 'admin', reason: 'Create a pipeline.' },
  'crm.delete_pipelines_id': { class: 'irreversible', reason: 'Delete an empty pipeline.' },
  'crm.patch_pipelines_id': { class: 'admin', reason: 'Update a pipeline.' },
  'crm.post_pipelines_id_stages': { class: 'admin', reason: 'Add a stage.' },
  'crm.delete_pipelines_id_stages_stage_id': {
    class: 'irreversible',
    reason: 'Delete an unused stage.',
  },
  'crm.patch_pipelines_id_stages_stage_id': { class: 'admin', reason: 'Update a stage.' },
  'crm.post_opportunities': { class: 'write', reason: 'Create an opportunity.' },
  'crm.delete_opportunities_id': { class: 'write', reason: 'Delete an opportunity.' },
  'crm.patch_opportunities_id': { class: 'write', reason: 'Update an opportunity.' },
  'crm.post_opportunities_id_restore': { class: 'write', reason: 'Restore a deleted opportunity.' },
  'crm.post_saved_searches': { class: 'write', reason: 'Save a search (reusable as a segment).' },
  'crm.delete_saved_searches_id': {
    class: 'irreversible',
    reason: 'Deletes a saved search without an undo operation.',
  },
  'crm.patch_saved_searches_id': { class: 'outbound', reason: 'Update a saved search.' },
  'crm.post_imports': {
    class: 'irreversible',
    reason: 'Create a contact import job (column mapping).',
  },
  'crm.put_imports_id_csv': { class: 'irreversible', reason: 'Upload the CSV (streamed).' },

  // Automations
  'crm.post_automations_validate': {
    class: 'read',
    reason: 'Validate an inline graph without running its steps.',
  },
  'crm.post_automations': {
    class: 'write',
    reason: 'Create an automation (draft).',
    secretInput: ['graph.nodes.*.steps.*.headers', 'graph.nodes.*.steps.*.code', 'graph.nodes.*.steps.*.inputs'],
    secretOutput: ['draft_graph.nodes.*.steps.*.headers', 'draft_graph.nodes.*.steps.*.code', 'draft_graph.nodes.*.steps.*.inputs'],
  },
  'crm.get_automations_id': {
    class: 'read',
    reason: 'Reads the draft graph, where connection headers may contain secret values.',
    secretOutput: ['draft_graph.nodes.*.steps.*.headers', 'draft_graph.nodes.*.steps.*.code', 'draft_graph.nodes.*.steps.*.inputs'],
  },
  'crm.delete_automations_id': {
    class: 'irreversible',
    reason: 'Delete an unpublished automation (active enrollments are removed).',
  },
  'crm.patch_automations_id': {
    class: 'write',
    reason: 'Update name, description or settings.',
    secretOutput: ['draft_graph.nodes.*.steps.*.headers', 'draft_graph.nodes.*.steps.*.code', 'draft_graph.nodes.*.steps.*.inputs'],
  },
  'crm.put_automations_id_draft': {
    class: 'write',
    reason: 'Saves a draft that may contain connection headers.',
    secretInput: ['graph.nodes.*.steps.*.headers', 'graph.nodes.*.steps.*.code', 'graph.nodes.*.steps.*.inputs'],
    secretOutput: ['draft_graph.nodes.*.steps.*.headers', 'draft_graph.nodes.*.steps.*.code', 'draft_graph.nodes.*.steps.*.inputs'],
  },
  'crm.post_automations_id_publish': {
    class: 'publish',
    reason: 'Publish the draft as a new immutable version and activate the automation.',
  },
  'crm.post_automations_id_unpublish': {
    class: 'publish',
    reason: 'Stop the automation: no new entries, running positions are suspended.',
  },
  'crm.get_automations_id_versions_version_id': {
    class: 'read',
    reason: 'Reads a saved graph, where connection headers may contain secret values.',
    secretOutput: ['graph.nodes.*.steps.*.headers', 'graph.nodes.*.steps.*.code', 'graph.nodes.*.steps.*.inputs'],
  },
  'crm.post_automations_id_versions_version_id_restore': {
    class: 'write',
    reason: 'Copy a published version into the draft.',
    secretOutput: ['draft_graph.nodes.*.steps.*.headers', 'draft_graph.nodes.*.steps.*.code', 'draft_graph.nodes.*.steps.*.inputs'],
  },
  'crm.post_automations_id_enrollments': {
    class: 'outbound',
    reason: 'Enroll a contact manually (at a goal or a sequence).',
  },
  'crm.delete_automations_id_contacts_contact_id': {
    class: 'irreversible',
    reason: 'Remove a contact from the automation.',
  },
  'crm.get_automations_id_signing_secret': {
    class: 'secret',
    reason: 'The response contains the automation signing credential.',
    secretOutput: ['secret'],
  },
  'crm.post_automations_id_signing_secret_rotate': {
    class: 'admin',
    reason: 'Replaces an automation signing credential and invalidates the previous one.',
    secretOutput: ['secret'],
  },
  'crm.post_automation_goals_call_name_trigger': {
    class: 'outbound',
    reason: 'Fire every published API goal with this call name for a contact.',
  },
  'crm.put_automation_settings': {
    class: 'admin',
    reason: 'Set the tenant time zone used when a contact has none.',
  },
  'crm.post_automation_folders': {
    class: 'write',
    reason: 'Create a folder of automations (root or inside a parent).',
  },
  'crm.post_automation_folders_move_items': {
    class: 'write',
    reason: 'Move automations into a folder (or unfile them with folder_id null).',
  },
  'crm.delete_automation_folders_id': { class: 'irreversible', reason: 'Delete a folder.' },
  'crm.patch_automation_folders_id': {
    class: 'write',
    reason: 'Rename, move (reparent) or reorder a folder.',
  },

  // Commerce and checkout
  'crm.patch_commerce_settings': { class: 'admin', reason: 'Update e-commerce settings.' },
  'crm.post_commerce_bank_accounts': { class: 'admin', reason: 'Add a bank account.' },
  'crm.delete_commerce_bank_accounts_id': {
    class: 'admin',
    reason: 'Delete a bank account (checkouts using it stop offering bank transfer).',
  },
  'crm.patch_commerce_bank_accounts_id': { class: 'admin', reason: 'Update a bank account.' },
  'crm.post_product_categories': { class: 'write', reason: 'Create a product category.' },
  'crm.delete_product_categories_id': {
    class: 'irreversible',
    reason: 'Delete a product category (its products become uncategorized).',
  },
  'crm.patch_product_categories_id': { class: 'write', reason: 'Update a product category.' },
  'crm.post_products': {
    class: 'write',
    reason: 'Create a product (optionally with subscription plans).',
  },
  'crm.delete_products_id': {
    class: 'irreversible',
    reason: 'Delete a product without live subscriptions.',
  },
  'crm.patch_products_id': { class: 'publish', reason: 'Update a product.' },
  'crm.post_products_id_plans': { class: 'write', reason: 'Add a subscription plan to a product.' },
  'crm.delete_plans_id': {
    class: 'irreversible',
    reason: 'Delete a plan without live subscriptions.',
  },
  'crm.patch_plans_id': {
    class: 'publish',
    reason: 'Update a plan (running subscriptions keep their snapshot).',
  },
  'crm.post_promo_codes': {
    class: 'publish',
    reason: 'Create a promo code (percent or fixed, limits and validity window).',
  },
  'crm.delete_promo_codes_id': { class: 'irreversible', reason: 'Delete a promo code.' },
  'crm.patch_promo_codes_id': {
    class: 'publish',
    reason: 'Update a promo code (code and kind are immutable).',
  },
  'crm.post_orders': {
    class: 'irreversible',
    reason: 'Creating a final order issues an invoice and records the sale.',
    when: [{ field: 'status', is: { equals: 'draft' }, class: 'write' }],
  },
  'crm.delete_orders_id': {
    class: 'irreversible',
    reason: 'Delete a draft order (finalized orders are cancelled instead).',
  },
  'crm.patch_orders_id': {
    class: 'write',
    reason:
      'Update an order (drafts: everything; finalized: notes, owner, company, due date, custom fields).',
  },
  'crm.post_orders_id_finalize': {
    class: 'irreversible',
    reason: 'Finalize a draft: issue the invoice and emit order.created.',
  },
  'crm.post_orders_id_cancel': {
    class: 'irreversible',
    reason: 'Cancel an order holding no money (voids the invoice, releases the promo code).',
  },
  'crm.post_orders_id_items': { class: 'write', reason: 'Add a line to a draft order.' },
  'crm.delete_orders_id_items_item_id': {
    class: 'write',
    reason: 'Remove a line from a draft order.',
  },
  'crm.post_orders_id_payments': {
    class: 'irreversible',
    reason: 'Record a payment (manual or API; idempotent by transaction_id).',
  },
  'crm.post_orders_id_refunds': {
    class: 'money',
    reason:
      'Record a full or partial refund (idempotent by transaction_id); `stripe: true` also refunds the card.',
    external: true,
  },
  'crm.post_orders_id_seats': {
    class: 'irreversible',
    reason: 'Give back the seats of an order: someone else can buy them.',
  },
  'crm.post_orders_id_fattureincloud_documents_document_id_retry': {
    class: 'money',
    reason: 'Retry an invoice or credit-note job; the external accounting document may be created.',
    external: true,
  },
  'crm.post_orders_id_fattureincloud_documents_document_id_refresh_sdi': {
    class: 'outbound',
    reason: 'Refresh the document delivery status from Fatture in Cloud without submitting it.',
    external: true,
  },
  'crm.post_subscriptions': { class: 'money', reason: 'Start a subscription on a plan.' },
  'crm.post_subscriptions_id_cancel': {
    class: 'money',
    reason: 'Cancel at period end (default) or immediately.',
  },
  'crm.post_subscriptions_id_pause': { class: 'money', reason: 'Pause billing.' },
  'crm.post_subscriptions_id_resume': {
    class: 'money',
    reason: 'Resume a paused subscription or withdraw a scheduled cancellation.',
    external: true,
  },
  'crm.post_subscriptions_id_change_plan': {
    class: 'money',
    reason: 'Change plan from the next period (no proration; emits upgraded/downgraded).',
    external: true,
  },
  'crm.post_billing_run': {
    class: 'money',
    reason: 'Run the billing job now (it also runs automatically on every due date).',
    external: true,
  },
  'crm.get_commerce_stripe': {
    class: 'read',
    reason: 'Read the integration status and credential presence.',
    secretOutput: ['secret_key_hint', 'webhook_secret_hint', 'test_secret_key_hint'],
  },
  'crm.put_commerce_stripe': {
    class: 'admin',
    reason: 'Configures the payment account for this workspace.',
    external: true,
    secretInput: ['secret_key', 'webhook_secret'],
    secretOutput: ['secret_key_hint', 'webhook_secret_hint', 'test_secret_key_hint'],
  },
  'crm.delete_commerce_stripe': {
    class: 'admin',
    reason: 'Disconnect Stripe (checkouts stop taking payments).',
    external: true,
  },
  'crm.put_commerce_stripe_test_keys': {
    class: 'admin',
    reason: 'Saves the Stripe test keys used by the private test links of checkouts.',
    external: true,
    secretInput: ['secret_key'],
    secretOutput: ['secret_key_hint', 'webhook_secret_hint', 'test_secret_key_hint'],
  },
  'crm.delete_commerce_stripe_test_keys': {
    class: 'admin',
    reason: 'Remove the Stripe test keys (test links stop taking payments).',
    secretOutput: ['secret_key_hint', 'webhook_secret_hint', 'test_secret_key_hint'],
  },
  'crm.patch_commerce_stripe_managed_payments': {
    class: 'admin',
    reason:
      'Turn Stripe Managed Payments on or off (it must also be enabled in the Stripe account).',
    external: true,
  },
  'crm.post_commerce_stripe_check': {
    class: 'read',
    reason: 'Check that the stored secret key is still accepted by Stripe.',
    external: true,
  },
  'crm.post_checkouts': {
    class: 'publish',
    reason: 'A checkout created outside draft can immediately affect the public sales page.',
    when: [
      { field: 'status', is: 'absent', class: 'write' },
      { field: 'status', is: { equals: 'draft' }, class: 'write' },
    ],
  },
  'crm.delete_checkouts_id': {
    class: 'irreversible',
    reason: 'Delete a checkout (its orders and sessions are kept).',
  },
  'crm.patch_checkouts_id': {
    class: 'publish',
    reason: 'Update name, status or definition (`revision` guards concurrent edits).',
  },
  'crm.post_checkouts_id_duplicate': { class: 'write', reason: 'Copy a checkout (as a draft).' },
  'crm.post_checkouts_id_test_link': {
    class: 'secret',
    reason: 'Creates the private test link of a checkout and returns it once.',
    secretOutput: ['url'],
  },
  'crm.delete_checkouts_id_test_link': {
    class: 'write',
    reason: 'Turn off the private test link of a checkout.',
  },
  'crm.get_checkouts_id_connections': {
    class: 'read',
    reason: 'Lists checkout integrations with their sensitive connection metadata.',
    secretOutput: ['data.*.secret_hint'],
  },
  'crm.post_checkouts_id_connections': {
    class: 'admin',
    reason: 'Configures the external destination for checkout conversion events.',
    secretInput: ['secret'],
    secretOutput: ['secret_hint'],
  },
  'crm.delete_checkouts_id_connections_connection_id': {
    class: 'admin',
    reason: 'Delete an integration.',
  },
  'crm.patch_checkouts_id_connections_connection_id': {
    class: 'admin',
    reason: 'Changes the destination or credential for checkout conversion events.',
    secretInput: ['secret'],
    secretOutput: ['secret_hint'],
  },
  'crm.post_checkouts_id_connections_connection_id_test': {
    class: 'outbound',
    reason:
      'Check the token, or send a sample Purchase to the Test Events tool when a test events code is set.',
  },

  // CRM
  'crm.patch_settings_general': {
    class: 'admin',
    reason: 'Changes workspace identity or defaults across the installation.',
    secretInput: ['slug'],
  },
  'crm.put_settings_general_logo': {
    class: 'admin',
    reason: 'Upload the workspace logo (raw body, max 1 MB; PNG, JPEG, GIF, WebP, AVIF).',
  },
  'crm.delete_settings_general_logo': {
    class: 'admin',
    reason: 'Remove the workspace logo (the product logo is shown again).',
  },
  'crm.post_conversations': { class: 'outbound', reason: 'Write first to a contact on a channel.' },
  'crm.patch_conversations_id': {
    class: 'write',
    reason: 'Assign, close or reopen a conversation.',
  },
  'crm.post_conversations_id_messages': {
    class: 'outbound',
    reason: 'Sends a reply unless the operation explicitly creates an internal note.',
    when: [{ field: 'note', is: { equals: true }, class: 'write' }],
  },
  'crm.post_conversations_id_read': { class: 'write', reason: 'Mark a conversation as read.' },

  // Dedicated sales workspace
  'crm.post_sales_transfers_batch': {
    class: 'admin',
    reason: 'Assign several sales contacts and their open opportunities to another seller.',
  },
  'crm.post_sales_contacts_id_transfer': {
    class: 'admin',
    reason: 'Transfer a sales contact and its open opportunities to another seller.',
  },
  'crm.put_sales_follow_up_rules': {
    class: 'admin',
    reason: 'Change the task rules applied to sales outcomes in the pipeline.',
  },
  'crm.post_sales_calls_intents': {
    class: 'write',
    reason: 'Record a seller call intent before opening the phone app.',
  },
  'crm.post_sales_calls_intents_id_cancel': {
    class: 'write',
    reason: 'Cancel a call intent that was not completed.',
  },
  'crm.post_sales_contacts_id_notes': {
    class: 'write',
    reason: 'Add a note to a sales contact.',
  },
  'crm.put_sales_calls_id_recording': {
    class: 'write',
    reason: 'Attach a private call recording to a completed sales call.',
  },
  'crm.delete_sales_recordings_id': {
    class: 'write',
    reason: 'Archive a sales call recording.',
  },
  'crm.post_sales_recordings_id_restore': {
    class: 'write',
    reason: 'Restore an archived sales call recording.',
  },
  'crm.post_sales_calls_intents_id_record': {
    class: 'write',
    reason: 'Record the seller-reported outcome of a call.',
  },
  'crm.put_sales_contacts_id_email_draft': {
    class: 'write',
    reason: 'Save a sales email draft for a contact.',
  },
  'crm.post_sales_bookings_id_outcome': {
    class: 'write',
    reason: 'Record an appointment outcome for the contact owner.',
  },
  'crm.post_sales_pool_id_claim': {
    class: 'write',
    reason: 'Claim an anonymous contact from the sales assignment queue.',
  },
  'crm.post_sales_intakes': {
    class: 'write',
    reason: 'Create a sales intake and assign its contact to the sales workspace.',
  },
  'crm.post_sales_tasks_id_complete': {
    class: 'write',
    reason: 'Complete a sales task and apply its configured next step.',
  },
  'crm.post_sales_groups': {
    class: 'admin',
    reason: 'Create a sales group and configure its assignment members.',
  },
  'crm.patch_sales_groups_id': {
    class: 'admin',
    reason: 'Change sales group membership, assignment mode or status.',
  },
  'crm.patch_sales_opportunities_id_stage': {
    class: 'write',
    reason: 'Move a sales opportunity to a different stage.',
  },
  'crm.patch_sales_settings': {
    class: 'admin',
    reason: 'Change default sales workspace settings.',
  },

  // Email
  'email.post_sales_contacts_id_emails': {
    class: 'outbound',
    reason: 'Queue an individual sales email to a contact.',
    external: true,
  },
  'email.post_email_templates': {
    class: 'write',
    reason: 'Create an email template (Tiptap JSON; the compiled HTML is cached).',
  },
  'email.delete_email_templates_id': { class: 'irreversible', reason: 'Delete an email template.' },
  'email.patch_email_templates_id': {
    class: 'outbound',
    reason: 'Update a template. A guarded edit requires proof of no active or queued use.',
    when: [{ field: 'if_unused', is: { equals: true }, class: 'write' }],
  },
  'email.post_email_template_folders': {
    class: 'write',
    reason: 'Create a folder of email templates (root or inside a parent).',
  },
  'email.post_email_template_folders_move_items': {
    class: 'write',
    reason: 'Move email templates into a folder (or unfile them with folder_id null).',
  },
  'email.delete_email_template_folders_id': { class: 'irreversible', reason: 'Delete a folder.' },
  'email.patch_email_template_folders_id': {
    class: 'write',
    reason: 'Rename, move (reparent) or reorder a folder.',
  },
  'email.post_email_templates_id_test': {
    class: 'outbound',
    reason:
      'Sends a test email to workspace members, or only to the key creator when recipients are omitted.',
    when: [{ field: 'user_ids', is: 'absent', class: 'write' }],
  },
  'email.post_email_snippets': {
    class: 'outbound',
    reason:
      'Create a snippet key that existing email may reference. Guarded creation requires proof of no active or queued use.',
    when: [{ field: 'if_unused', is: { equals: true }, class: 'write' }],
  },
  'email.delete_email_snippets_id': {
    class: 'irreversible',
    reason: 'Delete a snippet. A guarded deletion requires proof of no active or queued use.',
    when: [{ field: 'if_unused', is: { equals: true }, class: 'write' }],
  },
  'email.patch_email_snippets_id': {
    class: 'outbound',
    reason: 'Update a snippet. A guarded edit requires proof of no active or queued use.',
    when: [{ field: 'if_unused', is: { equals: true }, class: 'write' }],
  },
  'email.post_suppressions': { class: 'write', reason: 'Suppress an address.' },
  'email.delete_suppressions_email': {
    class: 'outbound',
    reason: 'Remove a suppression so future or queued emails may reach the address.',
  },
  'email.post_contacts_id_emails': {
    class: 'outbound',
    reason: 'Send one email to a contact (queued; same checks as automations).',
  },
  'email.patch_email_settings': {
    class: 'admin',
    reason: 'Update sender settings used by queued deliveries.',
    external: true,
  },
  'email.post_email_settings_resume': {
    class: 'admin',
    reason: 'Lift the workspace and provider sending suspension.',
    external: true,
  },
  'email.post_broadcasts': { class: 'write', reason: 'Create a draft broadcast.' },
  'email.delete_broadcasts_id': {
    class: 'irreversible',
    reason: 'Delete a draft, sent or cancelled broadcast.',
  },
  'email.patch_broadcasts_id': { class: 'write', reason: 'Update a draft broadcast.' },
  'email.post_broadcasts_id_test': {
    class: 'outbound',
    reason:
      'Sends a test email to workspace members, or only to the key creator when recipients are omitted.',
    when: [{ field: 'user_ids', is: 'absent', class: 'write' }],
  },
  'email.post_broadcasts_id_schedule': {
    class: 'outbound',
    reason: 'Schedule the broadcast: now, at a time, or per contact timezone.',
  },
  'email.post_broadcasts_id_pause': {
    class: 'write',
    reason: 'Pauses the broadcast without sending messages.',
  },
  'email.post_broadcasts_id_resume': { class: 'outbound', reason: 'Resume the broadcast.' },
  'email.post_broadcasts_id_cancel': { class: 'irreversible', reason: 'Cancel the broadcast.' },

  // Analytics
  'analytics.post_analytics_sites': {
    class: 'admin',
    reason: 'Creates a site and issues its tracking credential.',
    secretOutput: ['secret', ...PROXY_RECIPES.map((path) => `snippet.${path}`)],
  },
  'analytics.delete_analytics_sites_site_id': {
    class: 'irreversible',
    reason: 'Delete a site (ingest stops; raw data follows the retention).',
    external: true,
  },
  'analytics.patch_analytics_sites_site_id': { class: 'admin', reason: 'Update a site.' },
  'analytics.patch_analytics_sites_site_id_identity_settings': {
    class: 'admin',
    reason:
      'Turn merge mechanisms on or off (`ip_ua`, `device_ip`, `fp`: probabilistic, off by default).',
  },
  'analytics.post_analytics_sites_site_id_device_signals_unmerge': {
    class: 'irreversible',
    reason: 'Disconnect `device_ip` and `fp` merges (some visitors or all).',
  },
  'analytics.post_analytics_sites_site_id_secret': {
    class: 'admin',
    reason: 'Replaces the credential used to send tracking events.',
    secretOutput: ['secret'],
  },
  'analytics.get_analytics_sites_site_id_snippet': {
    class: 'read',
    reason: 'Reads a tracking snippet that can include a proxy credential.',
    secretOutput: PROXY_RECIPES,
  },
  'analytics.get_analytics_sites_site_id_crawler_snippets': {
    class: 'read',
    reason: 'Reads examples that may contain a server-side tracking credential.',
    secretOutput: ['snippets', 'credential'],
  },
  'analytics.post_analytics_funnels': {
    class: 'write',
    reason: 'Create a funnel (2-8 ordered pageview / goal steps).',
  },
  'analytics.delete_analytics_funnels_id': { class: 'irreversible', reason: 'Delete a funnel.' },
  'analytics.patch_analytics_funnels_id': { class: 'write', reason: 'Update a funnel.' },
  'analytics.post_analytics_conversions': {
    class: 'admin',
    reason:
      'Create a custom conversion (page reached or goal completed; `backfill` converts past data too).',
  },
  'analytics.delete_analytics_conversions_id': {
    class: 'irreversible',
    reason: 'Delete a custom conversion and the conversions it recorded.',
  },
  'analytics.patch_analytics_conversions_id': {
    class: 'admin',
    reason: 'Update a custom conversion.',
  },
  'analytics.post_analytics_segments': { class: 'write', reason: 'Save a segment.' },
  'analytics.delete_analytics_segments_id': { class: 'irreversible', reason: 'Delete a segment.' },
  'analytics.patch_analytics_segments_id': { class: 'write', reason: 'Update a segment.' },
  'analytics.post_analytics_alerts': {
    class: 'admin',
    reason: 'Configures alerts that can notify people or send data to a webhook.',
    secretOutput: ['webhook_secret', 'secret'],
  },
  'analytics.delete_analytics_alerts_id': { class: 'admin', reason: 'Delete a goal alert.' },
  'analytics.patch_analytics_alerts_id': {
    class: 'admin',
    reason: 'Changes where live analytics notifications are sent.',
    secretOutput: ['webhook_secret', 'secret'],
  },
  'analytics.post_analytics_alerts_id_webhook_secret': {
    class: 'admin',
    reason: 'Replaces the signing credential for alert notifications.',
    secretOutput: ['secret', 'webhook_secret'],
  },
  'analytics.post_analytics_alerts_id_test': {
    class: 'outbound',
    reason: 'Queue a test delivery of an alert.',
  },
  'analytics.get_analytics_shares': {
    class: 'read',
    reason: 'Lists dashboard links that carry share credentials.',
    secretOutput: ['data.*.url'],
  },
  'analytics.post_analytics_shares': {
    class: 'publish',
    reason: 'Creates a public link to the dashboard with a share credential.',
    secretOutput: ['url'],
  },
  'analytics.delete_analytics_shares_id': {
    class: 'publish',
    reason: 'Revoke a share link (immediately).',
  },
  'analytics.post_analytics_sites_site_id_keys': {
    class: 'admin',
    reason: 'Issues a separate credential for tracking data.',
    secretOutput: ['secret'],
  },
  'analytics.delete_analytics_sites_site_id_keys_key_id': {
    class: 'irreversible',
    reason: 'Revoke a site API key.',
  },
  'analytics.post_analytics_integrations_provider_connect': {
    class: 'admin',
    reason: 'Starts an external account connection and returns authorization state.',
    secretOutput: ['state', 'authorize_url'],
  },
  'analytics.post_analytics_integrations_provider_callback': {
    class: 'admin',
    reason: 'Completes an external account connection with browser OAuth values.',
    secretInput: ['code', 'state'],
  },
  'analytics.post_analytics_integrations_provider_sync': {
    class: 'outbound',
    reason: 'Sync an integration now.',
  },
  'analytics.delete_analytics_integrations_provider': {
    class: 'admin',
    reason: 'Disconnect an integration (synced numbers are kept).',
  },
  'analytics.post_analytics_prediction_train': {
    class: 'admin',
    reason: 'Retrain the conversion prediction model now.',
  },
  'analytics.post_analytics_funnels_v2': {
    class: 'admin',
    reason: 'Saves a funnel that can send tracking data through a webhook.',
    secretInput: FUNNEL_TRANSPORT,
    secretOutput: FUNNEL_TRANSPORT,
  },
  'analytics.get_analytics_funnels_v2_id': {
    class: 'read',
    reason: 'Reads a funnel graph that can include sensitive integration settings.',
    secretOutput: FUNNEL_TRANSPORT,
  },
  'analytics.put_analytics_funnels_v2_id': {
    class: 'admin',
    reason: 'Saves a funnel that can send tracking data through a webhook.',
    secretInput: FUNNEL_TRANSPORT,
    secretOutput: FUNNEL_TRANSPORT,
  },
  'analytics.post_analytics_funnels_v2_id_archive': {
    class: 'write',
    reason: 'Archive a funnel graph (its links keep working).',
    secretOutput: FUNNEL_TRANSPORT,
  },
  'analytics.post_analytics_funnels_v2_id_restore': {
    class: 'admin',
    reason: 'Restore an archived funnel graph.',
    secretOutput: FUNNEL_TRANSPORT,
  },
  'analytics.post_analytics_funnels_v2_id_duplicate': {
    class: 'admin',
    reason: 'Duplicate a funnel graph (new id, same nodes and edges).',
    secretOutput: FUNNEL_TRANSPORT,
  },
  'analytics.get_analytics_traffic_sources': {
    class: 'read',
    reason:
      'Reads an integration configuration or delivery that may contain sensitive transport values.',
    secretOutput: ['data.*.conversion.postback_url'],
  },
  'analytics.post_analytics_traffic_sources': {
    class: 'admin',
    reason: 'Changes analytics attribution and the destinations that receive conversion data.',
    secretInput: ['conversion.postback_url'],
    secretOutput: ['conversion.postback_url'],
  },
  'analytics.get_analytics_traffic_sources_id': {
    class: 'read',
    reason:
      'Reads an integration configuration or delivery that may contain sensitive transport values.',
    secretOutput: ['conversion.postback_url'],
  },
  'analytics.put_analytics_traffic_sources_id': {
    class: 'admin',
    reason: 'Changes analytics attribution and the destinations that receive conversion data.',
    secretInput: ['conversion.postback_url'],
    secretOutput: ['conversion.postback_url'],
  },
  'analytics.post_analytics_traffic_sources_id_archive': {
    class: 'admin',
    reason: 'Archive a traffic source (fields keep being captured).',
    secretOutput: ['conversion.postback_url'],
  },
  'analytics.post_analytics_traffic_sources_id_restore': {
    class: 'admin',
    reason: 'Restore an archived traffic source.',
    secretOutput: ['conversion.postback_url'],
  },
  'analytics.get_analytics_outbound': {
    class: 'read',
    reason:
      'Reads an integration configuration or delivery that may contain sensitive transport values.',
    secretOutput: ['data.*.payload.url'],
  },
  'analytics.post_analytics_outbound_resend': {
    class: 'outbound',
    reason: 'Resend failed jobs: the listed ids, or every failed job matching the filter.',
  },
  'analytics.get_analytics_outbound_id': {
    class: 'read',
    reason:
      'Reads an integration configuration or delivery that may contain sensitive transport values.',
    secretOutput: ['payload.url'],
  },
  'analytics.post_analytics_outbound_id_resend': {
    class: 'outbound',
    reason: 'Resend one failed job (other statuses are left alone: `requeued` is 0).',
  },
  'analytics.post_analytics_suppressions': {
    class: 'irreversible',
    reason: 'May erase tracked activity when recording the opt-out.',
    when: [{ field: 'purge', is: { equals: false }, class: 'write' }],
  },
  'analytics.post_analytics_tracking_domains': {
    class: 'admin',
    reason: 'Connect a custom tracking hostname to a site.',
    external: true,
  },
  'analytics.delete_analytics_tracking_domains_id': {
    class: 'irreversible',
    reason: 'Disconnect a tracking domain.',
    external: true,
  },
  'analytics.post_analytics_tracking_domains_id_check': {
    class: 'admin',
    reason: 'Refresh the DNS / certificate status of a tracking domain.',
    external: true,
  },
  'analytics.post_analytics_ads_connections_platform_connect': {
    class: 'admin',
    reason: 'Starts an external account connection and returns authorization state.',
    secretOutput: ['state', 'authorize_url'],
    external: true,
  },
  'analytics.post_analytics_ads_connections_platform_callback': {
    class: 'admin',
    reason: 'Completes an external account connection with browser OAuth values.',
    secretInput: ['code', 'state'],
  },
  'analytics.post_analytics_ads_connections_platform_accounts': {
    class: 'admin',
    reason:
      'Connect the ad accounts picked from a pending authorization, then run their first sync.',
    external: true,
  },
  'analytics.post_analytics_ads_connections_platform_cancel': {
    class: 'admin',
    reason: 'Drop a pending authorization without connecting any ad account.',
    external: true,
  },
  'analytics.delete_analytics_ads_connections_id': {
    class: 'admin',
    reason: 'Disconnect an ad account (synced spend and entities are kept).',
    external: true,
  },
  'analytics.patch_analytics_ads_connections_id': {
    class: 'admin',
    reason:
      'Set where the server-side conversions of a Meta/TikTok account go (dataset or pixel ID, test code).',
  },
  'analytics.post_analytics_ads_connections_id_backfill': {
    class: 'outbound',
    reason: 'Re-pull the spend of a day range (at most 90 days, overwrites it).',
  },

  // Publishing
  'publishing.post_forms': {
    class: 'publish',
    reason: 'A form is published unless it is explicitly created inactive.',
    when: [{ field: 'status', is: { equals: 'inactive' }, class: 'write' }],
  },
  'publishing.delete_forms_form_id': {
    class: 'irreversible',
    reason: 'Delete a form (and its connections); submissions are kept.',
  },
  'publishing.patch_forms_form_id': {
    class: 'publish',
    reason: 'Update name, status or definition.',
    when: [
      { field: 'status', is: { equals: 'active' }, class: 'publish' },
      { field: 'if_status', is: { equals: 'inactive' }, class: 'write' },
    ],
  },
  'publishing.post_forms_form_id_duplicate': {
    class: 'write',
    reason: 'Copy a form (inactive, without connections).',
  },
  'publishing.post_forms_form_id_archive': {
    class: 'write',
    reason: 'Archive a form (stops accepting submissions).',
  },
  'publishing.post_forms_form_id_restore': {
    class: 'publish',
    reason: 'Restore an archived form.',
  },
  'publishing.delete_forms_form_id_submissions_submission_id': {
    class: 'irreversible',
    reason: 'Erase a submission (encrypted values are wiped; the CRM contact is kept).',
  },
  'publishing.post_forms_form_id_submissions_submission_id_reprocess': {
    class: 'outbound',
    reason:
      'Process again: apply to the CRM if it failed, retry deliveries that did not succeed. conditions "ignore" also sends to connections whose conditions do not hold.',
  },
  'publishing.get_forms_form_id_connections': {
    class: 'read',
    reason: 'Lists form integrations and whether they have a credential.',
    secretOutput: ['data.*.secret_hint', 'data.*.config.headers'],
  },
  'publishing.post_forms_form_id_connections': {
    class: 'admin',
    external: true,
    reason: 'Configures an integration that can send submission data outside the workspace.',
    secretInput: ['secret', 'config.headers'],
    secretOutput: ['signing_secret', 'secret_hint', 'config.headers'],
  },
  'publishing.delete_forms_form_id_connections_connection_id': {
    class: 'admin',
    reason: 'Delete a connection.',
  },
  'publishing.patch_forms_form_id_connections_connection_id': {
    class: 'admin',
    external: true,
    reason: 'Changes how submission data is delivered to an integration.',
    secretInput: ['secret', 'config.headers'],
    secretOutput: ['secret_hint', 'config.headers'],
  },
  'publishing.post_forms_form_id_connections_connection_id_rotate_secret': {
    class: 'admin',
    reason: 'Replaces the form connector signing credential.',
    secretOutput: ['signing_secret', 'secret_hint', 'config.headers'],
  },
  'publishing.post_forms_form_id_connections_connection_id_test': {
    class: 'outbound',
    reason: 'Deliver a sample submission through the connection.',
  },
  'publishing.post_booking_calendars': {
    class: 'write',
    reason: 'Create a host calendar (default hours Monday-Friday 09:00-17:00).',
  },
  'publishing.delete_booking_calendars_calendar_id': {
    class: 'irreversible',
    reason: 'Delete a calendar (refused while an event type uses it).',
  },
  'publishing.patch_booking_calendars_calendar_id': {
    class: 'admin',
    reason: 'Update name, host, time zone, hours or the Google calendar read for busy time.',
  },
  'publishing.put_booking_calendars_calendar_id_availability': {
    class: 'publish',
    reason: 'Replace weekly hours and date overrides (open widgets refresh live).',
  },
  'publishing.post_booking_calendars_calendar_id_google_connect': {
    class: 'admin',
    reason: 'Starts an external account connection and returns authorization state.',
    secretOutput: ['state', 'authorize_url'],
  },
  'publishing.post_booking_calendars_calendar_id_google_finish': {
    class: 'admin',
    reason: 'Completes an external account connection with browser OAuth values.',
    secretInput: ['code', 'state'],
  },
  'publishing.delete_booking_calendars_calendar_id_google': {
    class: 'admin',
    reason:
      'Disconnect the Google account (busy time is no longer read, bookings no longer written).',
    external: true,
  },
  'publishing.get_booking_calendars_calendar_id_sync': {
    class: 'read',
    reason: 'Read the sync status and refresh external calendar credentials when needed.',
    external: true,
  },
  'publishing.post_booking_calendars_calendar_id_sync': {
    class: 'outbound',
    reason: 'Refresh the external busy time now (dev stub tokens report `stub`).',
  },
  'publishing.post_booking_event_types': {
    class: 'publish',
    reason:
      'The event type can immediately take bookings unless disabled explicitly. A redirect also requires outbound.',
    when: [{ field: 'active', is: { equals: false }, class: 'write' }],
    external: { nonEmptyString: 'redirect_url' },
  },
  'publishing.delete_booking_event_types_event_type_id': {
    class: 'irreversible',
    reason: 'Delete an event type (its bookings are kept).',
  },
  'publishing.patch_booking_event_types_event_type_id': {
    class: 'publish',
    reason: 'Updating an event type refreshes open widgets even for drafts and requires outbound.',
    external: true,
    when: [
      { field: 'active', is: { equals: true }, class: 'publish' },
      { field: 'if_active', is: { equals: false }, class: 'write' },
    ],
  },
  'publishing.get_booking_event_types_event_type_id_availability': {
    class: 'read',
    reason: 'Preview availability, refreshing external calendar busy times when needed.',
    external: true,
  },
  'publishing.post_bookings': {
    class: 'outbound',
    reason:
      'Book on behalf of a contact (same availability checks; confirmation email unless notify=false).',
  },
  'publishing.post_bookings_booking_id_cancel': {
    class: 'outbound',
    reason:
      'Cancel a booking (its CRM appointment is cancelled; the invitee is notified unless notify=false).',
  },
  'publishing.post_bookings_booking_id_reschedule': {
    class: 'outbound',
    reason: 'Move a booking to another available time (the invitee gets a fresh manage link).',
  },
  'publishing.post_page_folders': {
    class: 'write',
    reason: 'Create a folder of landing pages (root or inside a parent).',
  },
  'publishing.post_page_folders_move_items': {
    class: 'write',
    reason:
      'Move landing pages into a folder (or unfile them with folder_id null). Confirming new addresses changes live pages at once. Giving live pages the CSS and scripts of other folders needs pages:publish.',
    when: [{ field: 'confirm_address_change', is: 'present', class: 'publish' }],
  },
  'publishing.delete_page_folders_id': {
    class: 'irreversible',
    reason:
      'Delete a folder. Live pages that had its CSS and scripts lose them: that needs pages:publish.',
  },
  'publishing.patch_page_folders_id': {
    class: 'write',
    reason:
      'Rename, move (reparent) or reorder a folder. Confirming new addresses changes live pages at once. Giving live pages the CSS and scripts of other folders needs pages:publish.',
    when: [{ field: 'confirm_address_change', is: 'present', class: 'publish' }],
  },
  'publishing.patch_page_folders_id_address': {
    class: 'publish',
    reason:
      'Set the domain of a folder or the path of a subfolder: the live pages inside change address at once (old links keep working).',
  },
  'publishing.post_media_folders': {
    class: 'write',
    reason: 'Create a folder of the Files section (root or inside a parent).',
  },
  'publishing.post_media_folders_move_items': {
    class: 'write',
    reason:
      'Move files into a folder (or unfile them with folder_id null). Their URLs do not change.',
  },
  'publishing.delete_media_folders_id': {
    class: 'irreversible',
    reason: 'Delete a folder of files.',
  },
  'publishing.patch_media_folders_id': {
    class: 'write',
    reason: 'Rename, move (reparent) or reorder a folder of files.',
  },
  'publishing.patch_page_folders_id_code': {
    class: 'publish',
    reason:
      'Change the CSS and scripts of a folder: live pages of the folder and its subfolders change at once. Author scripts also require outbound.',
    external: true,
  },
  'publishing.post_pages': {
    class: 'write',
    reason: 'Create a draft page (without a document: one empty container).',
  },
  'publishing.post_page_templates': {
    class: 'write',
    reason:
      'Create a synced template (a block pages show by reference); pages show it once it is published.',
  },
  'publishing.post_pages_id_update_pages': {
    class: 'publish',
    reason: 'Renew the published pages that show a synced template.',
  },
  'publishing.delete_pages_id': {
    class: 'publish',
    reason: 'Soft-delete a page (it stops being served; restorable).',
  },
  'publishing.patch_pages_id': {
    class: 'write',
    reason: 'A new path or host changes where an already published page is served.',
    when: [
      { field: 'path', is: 'present', class: 'publish' },
      { field: 'host', is: 'present', class: 'publish' },
    ],
  },
  'publishing.post_pages_id_restore': {
    class: 'write',
    reason: 'Restore a soft-deleted page as a draft.',
  },
  'publishing.post_pages_id_duplicate': {
    class: 'write',
    reason: 'Copy a page (draft, SEO, settings) into a new draft; path defaults to `<path>-copy`.',
  },
  'publishing.post_pages_import': {
    class: 'write',
    reason:
      'Create a draft from a page export (.zip): images join the library, forms/bookings/checkouts/videos must be relinked.',
  },
  'publishing.put_pages_id_draft': {
    class: 'write',
    reason: 'Save the draft at the expected revision, subject to the edit lock.',
  },
  'publishing.post_pages_id_draft_ops': {
    class: 'write',
    reason: 'Edit selected canvas nodes in the draft at the expected revision.',
  },
  'publishing.post_pages_id_publish': {
    class: 'publish',
    reason:
      'Publish the current draft. Publishing a synced template changes every published page that uses it. External browser resources and native Form, Booking and Checkout widgets also require outbound.',
  },
  'publishing.post_pages_id_unpublish': {
    class: 'publish',
    reason: 'Take the page offline (versions are kept).',
  },
  'publishing.post_pages_id_versions_version_id_restore': {
    class: 'write',
    reason: 'Replace the draft with a published version (publish again to go live).',
  },
  'publishing.post_saved_sections': {
    class: 'write',
    reason: 'Save an element subtree for reuse.',
  },
  'publishing.delete_saved_sections_id': {
    class: 'irreversible',
    reason: 'Delete a saved section.',
  },
  'publishing.patch_saved_sections_id': {
    class: 'write',
    reason: 'Rename, recategorize or replace a saved section.',
  },
  'publishing.get_builder_clipboard': {
    class: 'secret',
    reason: "The caller's builder clipboard (last 24 hours, newest first).",
  },
  'publishing.post_builder_clipboard': {
    class: 'secret',
    reason: 'Copy blocks to the caller clipboard.',
  },
  'publishing.delete_builder_clipboard': { class: 'secret', reason: 'Empty the caller clipboard.' },
  'publishing.delete_builder_clipboard_id': {
    class: 'secret',
    reason: 'Remove one clipboard entry.',
  },
  'publishing.put_media': {
    class: 'write',
    reason:
      'Upload an image (raw body, max 10 MB; PNG, JPEG, GIF, WebP, AVIF, SVG without scripts or outside references) or a video (max 50 MB; MP4, WebM, streamed to storage, Content-Length required); the type is detected from the content.',
  },
  'publishing.post_media_import': {
    class: 'outbound',
    reason: 'Fetch a public image address and copy it into the media library.',
  },
  'publishing.delete_media_id': {
    class: 'irreversible',
    reason:
      'Move a media file to the trash: its link stops working at once. Restorable for 30 days, then deleted for good.',
  },
  'publishing.patch_media_id': { class: 'write', reason: 'Rename a media file.' },
  'publishing.post_media_id_restore': {
    class: 'write',
    reason: 'Restore a media file from the trash.',
  },
  'publishing.post_media_uploads': {
    class: 'write',
    reason: 'Start the upload of a file up to 500 MB.',
  },
  'publishing.put_media_uploads_file_parts_part': {
    class: 'write',
    reason: 'Send one part of a file upload.',
  },
  'publishing.post_media_uploads_file_complete': {
    class: 'write',
    reason: 'Complete a file upload: the file joins the media library with a public link.',
  },
  'publishing.delete_media_uploads_file': {
    class: 'write',
    reason: 'Cancel a file upload in progress.',
  },
  'publishing.post_esign_templates': {
    class: 'write',
    reason: 'Create a template (then upload its PDF and place the fields).',
  },
  'publishing.delete_esign_templates_template_id': {
    class: 'irreversible',
    reason: 'Delete a template (requests already sent are kept).',
  },
  'publishing.patch_esign_templates_template_id': {
    class: 'publish',
    reason:
      'Update name, parties, signing order, fields, settings or status (`active` needs the document and a field per party).',
  },
  'publishing.put_esign_templates_template_id_document': {
    class: 'irreversible',
    reason:
      'Upload the PDF (raw body, max 20 MB, 50 pages, not encrypted); page images must be uploaded again.',
  },
  'publishing.put_esign_templates_template_id_pages_page_image': {
    class: 'publish',
    reason: 'Upload the rendered image of one page (WebP, PNG or JPEG, max 4 MB) shown to signers.',
  },
  'publishing.post_esign_requests': {
    class: 'outbound',
    reason:
      'Send an active template for signature: one signer per party (contact or email); invitations are queued and go out moments later from the workspace timer, not inside this call.',
  },
  'publishing.post_esign_requests_request_id_void': {
    class: 'irreversible',
    reason: 'Cancel a request still being signed (links stop working).',
  },
  'publishing.post_esign_requests_request_id_remind': {
    class: 'outbound',
    reason: 'Email a reminder now to the signers whose turn it is (or one of them).',
  },
  'publishing.post_esign_requests_request_id_finalize': {
    class: 'irreversible',
    reason: 'Retry sealing the signed PDF after the automatic attempts failed.',
    external: true,
  },
  'publishing.post_esign_requests_request_id_signers_signer_id_link': {
    class: 'secret',
    reason: 'Issues a credential that can be used to sign a document.',
    secretOutput: ['url', 'link'],
  },
  'publishing.post_shortlinks_folders': { class: 'write', reason: 'Create a short link folder.' },
  'publishing.delete_shortlinks_folders_id': {
    class: 'irreversible',
    reason: 'Delete a folder (its links stay, without folder).',
  },
  'publishing.patch_shortlinks_folders_id': {
    class: 'publish',
    reason: 'Rename a folder or change its domains.',
  },
  'publishing.post_shortlinks': { class: 'publish', reason: 'Create a short link.' },
  'publishing.post_shortlinks_import': {
    class: 'publish',
    reason: 'Create many short links at once.',
  },
  'publishing.delete_shortlinks_id': {
    class: 'irreversible',
    reason: 'Delete a short link and its statistics.',
  },
  'publishing.patch_shortlinks_id': { class: 'publish', reason: 'Update a short link.' },

  // Courses
  'publishing.post_course_events': {
    class: 'write',
    reason: 'Create a course event (it shows only published courses).',
  },
  'publishing.put_course_events_order': { class: 'write', reason: 'Reorder the course events.' },
  'publishing.patch_course_events_id': {
    class: 'publish',
    reason:
      'Update a course event. Changes what students see when the content is published (texts, access rules).',
  },
  'publishing.delete_course_events_id': {
    class: 'publish',
    reason:
      'Move a course event and its courses to the trash: students stop seeing them (restorable).',
  },
  'publishing.post_course_events_id_restore': {
    class: 'publish',
    reason: 'Restore a course event with its content: published courses become visible again.',
  },
  'publishing.put_course_events_id_courses_order': {
    class: 'write',
    reason: 'Reorder the courses of an event.',
  },
  'publishing.post_courses': { class: 'write', reason: 'Create a draft course.' },
  'publishing.put_courses_order': {
    class: 'write',
    reason: 'Reorder the courses outside any event.',
  },
  'publishing.patch_courses_id': {
    class: 'publish',
    reason:
      'Update a course. Changes what students see when the content is published (texts, access rules).',
  },
  'publishing.delete_courses_id': {
    class: 'publish',
    reason: 'Move a course to the trash: students stop seeing it (restorable).',
  },
  'publishing.post_courses_id_restore': {
    class: 'publish',
    reason: 'Restore a course: if published it becomes visible again.',
  },
  'publishing.post_courses_id_duplicate': {
    class: 'write',
    reason: 'Copy a course in draft (no attachments, no videos).',
  },
  'publishing.post_courses_id_publish': {
    class: 'publish',
    reason:
      'Publish a course: its published lessons become visible to the students who have access.',
  },
  'publishing.post_courses_id_unpublish': {
    class: 'publish',
    reason: 'Take a course back to draft: students stop seeing it.',
  },
  'publishing.put_courses_id_modules_order': {
    class: 'write',
    reason: 'Reorder the modules of a course.',
  },
  'publishing.post_course_modules': {
    class: 'write',
    reason: 'Create a module (visible only with published lessons).',
  },
  'publishing.patch_course_modules_id': {
    class: 'publish',
    reason:
      'Update a module. Changes what students see when the content is published (texts, access rules).',
  },
  'publishing.delete_course_modules_id': {
    class: 'publish',
    reason: 'Move a module and its lessons to the trash: students stop seeing them (restorable).',
  },
  'publishing.post_course_modules_id_restore': {
    class: 'publish',
    reason: 'Restore a module: its published lessons become visible again.',
  },
  'publishing.put_course_modules_id_lessons_order': {
    class: 'write',
    reason: 'Reorder the lessons of a module.',
  },
  'publishing.post_course_lessons': { class: 'write', reason: 'Create a draft lesson.' },
  'publishing.patch_course_lessons_id': {
    class: 'publish',
    reason:
      'Update a lesson or move it within its course. Changes what students see when the content is published (texts, access rules).',
  },
  'publishing.delete_course_lessons_id': {
    class: 'publish',
    reason: 'Move a lesson to the trash: students stop seeing it (restorable).',
  },
  'publishing.post_course_lessons_id_restore': {
    class: 'publish',
    reason: 'Restore a lesson: if published it becomes visible again.',
  },
  'publishing.post_course_lessons_id_publish': {
    class: 'publish',
    reason:
      'Publish a lesson: visible to the students who have access once its course is published.',
  },
  'publishing.post_course_lessons_id_unpublish': {
    class: 'publish',
    reason: 'Take a lesson back to draft: students stop seeing it.',
  },
  'publishing.put_course_translations_entity_kind_entity_id_locale': {
    class: 'publish',
    reason:
      'Set the translation of a course text in one language. Changes what students see when the content is published (texts, access rules).',
  },
  'publishing.delete_course_translations_entity_kind_entity_id_locale': {
    class: 'publish',
    reason: 'Remove a translation: students see the base text.',
  },
  'publishing.post_courses_id_preview_as': {
    class: 'read',
    reason: 'Read only: what a contact would see of the courses.',
  },
  'publishing.post_course_lessons_id_files_uploads': {
    class: 'write',
    reason: 'Start the upload of a lesson file up to 500 MB.',
  },
  'publishing.put_course_lessons_id_files_uploads_upload_parts_part': {
    class: 'write',
    reason: 'Send one part of a lesson file upload.',
  },
  'publishing.post_course_lessons_id_files_uploads_upload_complete': {
    class: 'publish',
    reason:
      'Complete a lesson file upload: students of a published lesson see the file at once. A chapter or subtitle track replaces the one of the same language.',
  },
  'publishing.delete_course_lessons_id_files_uploads_upload': {
    class: 'write',
    reason: 'Cancel a lesson file upload in progress.',
  },
  'publishing.patch_course_lesson_files_id': {
    class: 'publish',
    reason:
      'Rename a lesson file or change its role, language or position. Changes what students see.',
  },
  'publishing.delete_course_lesson_files_id': {
    class: 'publish',
    reason: 'Move a lesson file to the trash: students stop seeing it (restorable).',
  },
  'publishing.post_course_lesson_files_id_restore': {
    class: 'publish',
    reason: 'Restore a lesson file: students of a published lesson see it again.',
  },
  'publishing.post_course_lessons_id_video_uploads': {
    class: 'write',
    reason:
      'Start the upload of a lesson video up to 10 GiB. A video of the same language still uploading or processing goes to the trash.',
  },
  'publishing.put_course_videos_id_uploads_parts_part': {
    class: 'write',
    reason: 'Send one part of a lesson video upload.',
  },
  'publishing.post_course_videos_id_uploads_complete': {
    class: 'publish',
    reason:
      'Complete a lesson video upload: once processed, students of a published lesson see it, replacing the previous video of the same language.',
  },
  'publishing.delete_course_videos_id_uploads': {
    class: 'write',
    reason: 'Cancel a lesson video upload in progress.',
  },
  'publishing.delete_course_videos_id': {
    class: 'publish',
    reason: 'Move a lesson video to the trash: students stop seeing it.',
  },
  'publishing.post_course_videos_id_retry': {
    class: 'publish',
    reason: 'Process a failed lesson video again: once ready, students see it.',
  },
  'publishing.post_course_videos_id_retranscode': {
    class: 'publish',
    reason:
      'Process a ready lesson video again: the new version replaces what students see once ready.',
  },
  'publishing.post_course_lessons_id_video_import': {
    class: 'publish',
    reason:
      'The server downloads a lesson video from a URL: once processed, students of a published lesson see it, replacing the previous video of the same language.',
    external: true,
  },
  'publishing.post_course_lessons_id_files_import': {
    class: 'publish',
    reason:
      'The server downloads a lesson file from a URL and adds it: students of a published lesson see it at once. A chapter or subtitle track replaces the one of the same language.',
    external: true,
  },
  'publishing.post_course_lessons_id_video_upload_url': {
    class: 'publish',
    reason:
      'Signed links (24 hours) to upload and complete a lesson video without the API key: once processed, students of a published lesson see it.',
  },
  'publishing.post_course_lessons_id_files_upload_url': {
    class: 'publish',
    reason:
      'Signed links (24 hours) to upload and complete a lesson file without the API key: students of a published lesson see it at once.',
  },
  'publishing.post_course_lessons_id_files_inline': {
    class: 'publish',
    reason:
      'Add a small lesson file sent in the request: students of a published lesson see it at once. A chapter or subtitle track replaces the one of the same language.',
  },
  'publishing.put_portal_settings': {
    class: 'admin',
    reason:
      'Change the student portal settings: turn it on or off, password sign-in, bot verification, branding.',
  },
  'publishing.post_contacts_id_portal_revoke_sessions': {
    class: 'write',
    reason: 'Sign a contact out of the student portal on every device.',
  },
  'publishing.post_contacts_id_portal_reset_identity': {
    class: 'irreversible',
    reason:
      'Unlink the student portal account of a contact: sessions end, the password and pending sign-in links are deleted.',
  },

  // Videos
  'publishing.patch_video_settings': {
    class: 'admin',
    reason:
      'Change the default player template of new videos, or trust the email in the page address: automations then start from an address anyone can type.',
  },
  'publishing.post_video_folders': { class: 'write', reason: 'Create a video folder.' },
  'publishing.patch_video_folders_id': { class: 'write', reason: 'Rename a video folder.' },
  'publishing.delete_video_folders_id': {
    class: 'irreversible',
    reason: 'Delete a video folder (its videos stay, without folder).',
  },
  'publishing.post_video_templates': { class: 'write', reason: 'Create a player template.' },
  'publishing.patch_video_templates_id': {
    class: 'write',
    reason: 'Change a player template (the videos that used it keep their settings).',
  },
  'publishing.delete_video_templates_id': {
    class: 'irreversible',
    reason: 'Delete a player template (the videos keep their settings).',
  },
  'publishing.post_video_galleries': {
    class: 'write',
    reason: 'Create a video gallery (on no page until its code is pasted).',
  },
  'publishing.patch_video_galleries_id': {
    class: 'publish',
    reason: 'Change a video gallery: the pages that show it change too.',
  },
  'publishing.delete_video_galleries_id': {
    class: 'irreversible',
    reason: 'Delete a video gallery: the pages that show it lose it (the videos stay).',
  },
  'publishing.post_videos': {
    class: 'write',
    reason: 'Create a video without its file (on no page until its code is pasted).',
  },
  'publishing.patch_videos_id': {
    class: 'publish',
    reason:
      'Change a video or its settings (calls to action, chapters, expiry, domains): the pages that show it change within a minute.',
  },
  'publishing.post_videos_id_apply_template': {
    class: 'publish',
    reason: 'Overwrite the player settings of a video with a template: the pages that show it change.',
  },
  'publishing.delete_videos_id': {
    class: 'publish',
    reason: 'Move a video to the trash: pages stop showing it (restorable for 30 days).',
  },
  'publishing.post_videos_id_restore': {
    class: 'publish',
    reason: 'Take a video out of the trash: its embed code works again.',
  },
  'publishing.put_videos_id_captions_locale': {
    class: 'publish',
    reason: 'Add or replace the captions of a language: visitors see them.',
  },
  'publishing.delete_videos_id_captions_locale': {
    class: 'publish',
    reason: 'Remove the captions of a language: visitors stop seeing them.',
  },
  'publishing.post_videos_id_uploads': {
    class: 'write',
    reason:
      'Start the upload of a video file up to 10 GiB. Another version still uploading or processing is dropped; the one online stays.',
  },
  'publishing.put_videos_id_uploads_parts_part': {
    class: 'write',
    reason: 'Send one part of a video upload.',
  },
  'publishing.post_videos_id_uploads_complete': {
    class: 'publish',
    reason:
      'Complete a video upload: once processed, the pages with its embed code show it, replacing the version online.',
  },
  'publishing.delete_videos_id_uploads': {
    class: 'irreversible',
    reason:
      'Drop the version of a video that is not online yet (upload, import, processing, failed): its file must be sent again.',
  },
  'publishing.post_videos_id_import': {
    class: 'publish',
    reason:
      'The server downloads a video file from a URL: once processed, the pages with its embed code show it, replacing the version online.',
    external: true,
  },
  'publishing.post_videos_id_upload_url': {
    class: 'publish',
    reason:
      'Signed links (24 hours) to upload and complete a video file without the API key: once processed, the pages with its embed code show it.',
  },
  'publishing.post_videos_id_retry': {
    class: 'publish',
    reason: 'Process a failed video file again: once ready, the pages with its embed code show it.',
  },

  // Reports
  'reports.post_custom_reports': { class: 'write', reason: 'Save a custom report.' },
  'reports.delete_custom_reports_id': { class: 'irreversible', reason: 'Delete a custom report.' },
  'reports.patch_custom_reports_id': {
    class: 'write',
    reason: 'Update a custom report (owner, or owner/admin roles).',
  },
  'reports.post_dashboards': {
    class: 'write',
    reason:
      'Create a dashboard (private by default; only owner/admin can make it the tenant default).',
  },
  'reports.delete_dashboards_id': { class: 'irreversible', reason: 'Delete a dashboard.' },
  'reports.patch_dashboards_id': {
    class: 'write',
    reason: 'Update a dashboard: name, sharing, default flag, widgets and their layout.',
  },

  // Webhooks
  'webhooks.get_webhooks': {
    class: 'read',
    reason: 'Lists webhook endpoints and whether they have a credential.',
    secretOutput: ['data.*.secret_hint'],
  },
  'webhooks.get_webhooks_id': {
    class: 'read',
    reason: 'Reads webhook settings and whether it has a credential.',
    secretOutput: ['secret_hint'],
  },
  'webhooks.post_webhooks': {
    class: 'admin',
    reason: 'Configures a destination for workspace events and issues its signing credential.',
    secretOutput: ['secret', 'endpoint.secret_hint'],
  },
  'webhooks.delete_webhooks_id': {
    class: 'admin',
    reason: 'Delete a webhook endpoint and its delivery log.',
  },
  'webhooks.patch_webhooks_id': {
    class: 'admin',
    reason: 'Update a webhook endpoint.',
    secretOutput: ['secret_hint'],
  },
  'webhooks.post_webhooks_id_rotate_secret': {
    class: 'admin',
    reason: 'Replaces the credential used by a destination to verify workspace events.',
    secretOutput: ['secret'],
  },
  'webhooks.post_webhooks_id_test': { class: 'outbound', reason: 'Send a test delivery now.' },
  'webhooks.post_webhooks_deliveries_delivery_id_replay': {
    class: 'outbound',
    reason: 'Replay a delivery.',
  },

  // Domains
  'domains.post_domains': {
    class: 'admin',
    reason: 'Connects a domain and may register it with the email provider.',
    external: true,
  },
  'domains.post_domains_id_apply_dns': {
    class: 'admin',
    reason: 'Create the DNS records on the Cloudflare zone.',
    external: true,
  },
  'domains.post_domains_id_verify': {
    class: 'admin',
    reason: 'Verifies the workspace domain through an external service.',
    external: true,
  },
  'domains.delete_domains_id': {
    class: 'irreversible',
    reason: 'Disconnects a domain and may remove it from the email provider.',
    external: true,
  },
};

/** Unclassified mutations and unknown operations have no class and cannot be exposed. */
export function riskOf(operationId: string, registry: Catalog = catalog()): RiskEntry | undefined {
  const operation = registry.byId.get(operationId);
  if (operation === undefined) return undefined;
  if (Object.hasOwn(RISK_ENTRIES, operationId)) return RISK_ENTRIES[operationId];
  return operation.readOnly && operation.stepUp === false ? READ : undefined;
}

export function riskClassFor(entry: RiskEntry, body: unknown): RiskClass {
  const fields = body === undefined ? {} : body;
  if (fields === null || typeof fields !== 'object' || Array.isArray(fields)) return entry.class;
  const object = fields as Record<string, unknown>;
  const rule = entry.when?.find(({ field, is }) => {
    const present = Object.hasOwn(object, field);
    if (is === 'present') return present;
    if (is === 'absent') return !present;
    if (!present) return false;
    const value = object[field];
    if ('equals' in is) return value === is.equals;
    return Array.isArray(value) && value.length <= is.maxItems;
  });
  return rule?.class ?? entry.class;
}

function possibleRiskClasses(entry: RiskEntry): readonly RiskClass[] {
  return [entry.class, ...(entry.when ?? []).map((rule) => rule.class)];
}

type RiskDenial = {
  readonly error:
    | 'operation_unavailable'
    | 'forbidden'
    | 'secret_operation_not_allowed'
    | 'risk_class_disabled'
    | 'confirmation_required';
  readonly hint: string;
  readonly class?: RiskClass;
  readonly missing?: readonly Permission[];
};

export function classDenial(
  riskClass: RiskClass,
  policy: AgentPolicy,
  execution: boolean,
): RiskDenial | null {
  if (riskClass === 'secret')
    return {
      error: 'secret_operation_not_allowed',
      class: riskClass,
      hint: 'Use the web app for this operation. MCP cannot access secrets.',
    };
  if (policy === null || riskClass === 'read' || riskClass === 'write') return null;
  const mode = policy[riskClass];
  if (mode === 'allow' || (mode === 'confirm' && !execution)) return null;
  if (mode === 'confirm')
    return {
      error: 'confirmation_required',
      class: riskClass,
      hint: `The ${riskClass} class requires confirmation before execution.`,
    };
  return {
    error: 'risk_class_disabled',
    class: riskClass,
    hint: `The ${riskClass} class is disabled. A workspace admin can enable it in Settings → API keys.`,
  };
}

function requiresOutbound(external: RiskEntry['external'], body: unknown): boolean {
  if (external === true) return true;
  if (external === undefined || body === null || typeof body !== 'object' || Array.isArray(body))
    return false;
  const field = external.nonEmptyString;
  if (!Object.hasOwn(body, field)) return false;
  const value = (body as Record<string, unknown>)[field];
  return typeof value === 'string' && value !== '';
}

export function operationDenial(
  op: CatalogOperation,
  entry: RiskEntry | undefined,
  granted: ReadonlySet<Permission> | undefined,
  policy: AgentPolicy,
  selected?: RiskClass,
  body?: unknown,
): RiskDenial | null {
  if (entry === undefined)
    return { error: 'operation_unavailable', hint: 'Operation has no risk classification.' };
  const missing = granted === undefined ? [] : missingPermissions(op, granted);
  if (missing.length > 0) {
    return {
      error: 'forbidden',
      missing,
      hint: `The API key lacks the permission${missing.length > 1 ? 's' : ''} ${missing.join(', ')}. A workspace admin can create a key with these scopes (Settings → API keys); the key can never exceed its creator's role.`,
    };
  }
  const classes = selected === undefined ? possibleRiskClasses(entry) : [selected];
  const denials = classes.map((value) => classDenial(value, policy, selected !== undefined));
  if (denials.every((denial) => denial !== null)) return denials[0]!;
  if (policy !== null && requiresOutbound(entry.external, body))
    return classDenial('outbound', policy, selected !== undefined);
  return null;
}

/** Use conservative hints when arguments can select a more consequential class. */
export function riskAnnotations(
  entry: RiskEntry | undefined,
  operation: Pick<CatalogOperation, 'readOnly' | 'idempotent' | 'destructive'>,
) {
  const classes = entry === undefined ? ['admin'] : possibleRiskClasses(entry);
  const secretMutation = !operation.readOnly && classes.includes('secret');
  const readOnly =
    !secretMutation && classes.every((value) => value === 'read' || value === 'secret');
  return {
    readOnlyHint: readOnly,
    destructiveHint:
      operation.destructive ||
      secretMutation ||
      classes.some(
        (value) =>
          value === 'publish' || value === 'irreversible' || value === 'money' || value === 'admin',
      ),
    idempotentHint: readOnly || (!secretMutation && !operation.readOnly && operation.idempotent),
    openWorldHint:
      entry?.external !== undefined ||
      classes.some((value) => value !== 'read' && value !== 'secret' && value !== 'write'),
  };
}
