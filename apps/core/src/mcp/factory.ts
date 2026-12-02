import { McpServer } from '@modelcontextprotocol/server';

const SERVER_INFO = { name: 'amabledata', title: 'amabledata', version: '1.0.0' } as const;

const INSTRUCTIONS = [
  'amabledata CRM workspace (contacts, companies, deals, tasks, commerce, checkouts, email, automations, forms, bookings, landing pages, e-sign, web analytics, reports, webhooks, domains).',
  'Start with whoami to see the workspace and the permissions of this API key; tools the key cannot use are not listed.',
  'The dedicated tools cover the everyday flows. For anything else: search_operations → describe_operation → call_operation, which reaches every operation of the REST API.',
  'Landing pages: call describe_page_builder before writing a page document; a page is built from widgets or written as one raw HTML document, and embeds the CRM forms, bookings and checkouts with the snippets it gives.',
  'Lists are cursor-paginated (limit, cursor). Money amounts are integer minor units (cents) with a currency.',
  'Ask the user before destructive actions (deleting, refunding, sending broadcasts, cancelling).',
].join(' ');

export function buildServer(): McpServer {
  return new McpServer(SERVER_INFO, {
    capabilities: { tools: { listChanged: false } },
    instructions: INSTRUCTIONS,
  });
}
