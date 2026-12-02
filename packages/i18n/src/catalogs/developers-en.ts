/** English strings of API keys, outgoing webhooks, the API reference and the domain wizard. */
export const developersEn = {
  'nav.apiDocs': 'API reference',
  'dev.noAccess': 'You do not have access to this page.',
  'dev.done': 'Done',
  'dev.close': 'Close',
  'dev.never': 'Never',
  'dev.stepUp.title': 'Confirm it is you',
  'dev.stepUp.body': 'This action needs your second factor again.',

  'dev.apiKeys.title': 'API keys',
  'dev.apiKeys.intro':
    'API keys authenticate integrations against the REST API with a Bearer header. A key only works within its scopes and the current role of the member who created it; it is stored hashed and shown once.',
  'dev.apiKeys.new': 'New API key',
  'dev.apiKeys.create': 'Create key',
  'dev.apiKeys.listTitle': 'Keys',
  'dev.apiKeys.empty': 'No API keys yet.',
  'dev.apiKeys.name': 'Name',
  'dev.apiKeys.namePlaceholder': 'e.g. Website sync',
  'dev.apiKeys.key': 'Key',
  'dev.apiKeys.scopes': 'Scopes',
  'dev.apiKeys.scopeCount': '{count} permissions',
  'dev.apiKeys.created': 'Created',
  'dev.apiKeys.lastUsed': 'Last used',
  'dev.apiKeys.revoke': 'Revoke',
  'dev.apiKeys.revoked': 'API key revoked',
  'dev.apiKeys.revokedPill': 'Revoked',
  'dev.apiKeys.confirmRevoke': 'Revoke "{name}"? Integrations using it stop working immediately.',
  'dev.apiKeys.preset.read': 'Read only',
  'dev.apiKeys.preset.full': 'Everything my role allows',
  'dev.apiKeys.preset.custom': 'Custom',
  'dev.apiKeys.scopeHint': 'You can only grant permissions you have yourself.',
  'dev.apiKeys.createdTitle': 'Key "{name}" created',
  'dev.apiKeys.createdHint': 'Copy it now: it will not be shown again.',

  'dev.webhooks.title': 'Webhooks',
  'dev.webhooks.intro':
    'Webhooks POST a signed JSON event to your endpoint whenever something happens in the workspace. Failed deliveries are retried with backoff for about a day; an endpoint failing repeatedly is disabled automatically.',
  'dev.webhooks.new': 'Add endpoint',
  'dev.webhooks.create': 'Add endpoint',
  'dev.webhooks.empty': 'No endpoints yet.',
  'dev.webhooks.url': 'Endpoint URL',
  'dev.webhooks.description': 'Description',
  'dev.webhooks.events': 'Events',
  'dev.webhooks.allEvents': 'All events',
  'dev.webhooks.secret': 'Signing secret',
  'dev.webhooks.createdTitle': 'Endpoint added — signing secret',
  'dev.webhooks.newSecret': 'New signing secret',
  'dev.webhooks.secretHint':
    'Store it in your receiver to verify the Amable-Signature header. It will not be shown again.',
  'dev.webhooks.endpoint.active': 'Active',
  'dev.webhooks.endpoint.disabled': 'Disabled',
  'dev.webhooks.autoDisabled':
    'Disabled automatically after {count} failed attempts in a row. Fix the receiver, then enable it again.',
  'dev.webhooks.sendTest': 'Send test',
  'dev.webhooks.testSent': 'Test delivery sent',
  'dev.webhooks.rotate': 'Rotate secret',
  'dev.webhooks.enable': 'Enable',
  'dev.webhooks.disable': 'Disable',
  'dev.webhooks.deleted': 'Endpoint deleted',
  'dev.webhooks.confirmDelete': 'Delete this endpoint and its delivery log?',
  'dev.webhooks.lastSuccess': 'Last success: {at}',
  'dev.webhooks.log': 'Delivery log',
  'dev.webhooks.filterAll': 'All',
  'dev.webhooks.noDeliveries': 'No deliveries yet.',
  'dev.webhooks.when': 'When',
  'dev.webhooks.event': 'Event',
  'dev.webhooks.result': 'Result',
  'dev.webhooks.attemptsCol': 'Attempts',
  'dev.webhooks.attempts': '{count} attempts',
  'dev.webhooks.details': 'Details',
  'dev.webhooks.nextAttempt': 'Next attempt {at}',
  'dev.webhooks.payload': 'Body',
  'dev.webhooks.response': 'Response',
  'dev.webhooks.replay': 'Replay',
  'dev.webhooks.replayed': 'Delivery replayed',
  'dev.webhooks.status.pending': 'Pending',
  'dev.webhooks.status.retrying': 'Retrying',
  'dev.webhooks.status.succeeded': 'Delivered',
  'dev.webhooks.status.failed': 'Failed',
  'dev.webhooks.verifyTitle': 'Verifying signatures',
  'dev.webhooks.verifyBody':
    'Each request carries Amable-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<raw body>">. Reject requests older than 5 minutes, and use Amable-Event-Id to ignore duplicates.',

  'dev.docs.title': 'API reference',
  'dev.docs.open': 'API reference',
  'dev.docs.search': 'Search endpoints',
  'dev.docs.overview': 'Overview',
  'dev.docs.parameters': 'Parameters',
  'dev.docs.body': 'Request body',
  'dev.docs.responses': 'Responses',
  'dev.docs.required': 'required',
  'dev.docs.variant': 'Variant {n}',
  'dev.docs.noResults': 'No endpoints match.',
  'dev.docs.more': 'Pick a section on the left to see the other {count} endpoints.',
  'dev.docs.download': 'OpenAPI 3.1 document:',

  'dev.domains.title': 'Domains',
  'dev.domains.connect': 'Connect a domain',
  'dev.domains.automation.cloudflare':
    'DNS changes are applied on your Cloudflare zone automatically.',
  'dev.domains.automation.fake':
    'Local development: DNS changes go to a simulated zone (no network).',
  'dev.domains.automation.manual':
    'No Cloudflare API token is configured: create the records below on your DNS provider.',
  'dev.domains.edgeHost': 'Edge hostname: {host}.',
  'dev.domains.kind.sending': 'Sending domain',
  'dev.domains.kind.tracking': 'Tracking domain',
  'dev.domains.kind.app': 'Landing & booking site',
  'dev.domains.kindHelp.sending':
    'Required before any marketing email can be sent (SPF, DKIM, DMARC).',
  'dev.domains.kindHelp.tracking':
    'Your own hostname for click/open tracking links and the web tracker.',
  'dev.domains.kind.shortlink': 'Short links',
  'dev.domains.kindHelp.app':
    'Landing pages and booking pages on your hostname, or on some paths of your site.',
  'dev.domains.kindHelp.shortlink':
    'Dedicated hostname for short links (go.example.com/promo) with QR codes and click stats.',
  'dev.domains.hostname': 'Hostname',
  'dev.domains.paths': 'Paths (optional)',
  'dev.domains.pathsHelp':
    'Leave empty to serve the whole hostname. With paths (e.g. /offers) only those paths of your existing site are routed to the edge worker, plus /m/* (media), /b/* (booking) and /health.',
  'dev.domains.add': 'Add',
  'dev.domains.added': 'Domain added',
  'dev.domains.www': 'I also want www',
  'dev.domains.addWww': 'Add www',
  'dev.domains.wwwAdded': 'www added and DNS created: now verify it',
  'dev.domains.wwwAddedManual': 'www added: create the DNS records shown, then verify it',
  'dev.domains.wwwFailed':
    '{host} was not connected: try again with "Add www" on the domain',
  'dev.domains.hostnameTaken':
    'This hostname is already connected for a function that cannot share it, or by another workspace',
  'dev.domains.empty': 'No domains connected yet.',
  'dev.domains.apply': 'Create on Cloudflare',
  'dev.domains.reapply': 'Apply again',
  'dev.domains.dnsChanged.title': 'Update the DNS of this domain',
  'dev.domains.dnsChanged.body':
    'Your email sending moved to new infrastructure, so the DNS records of this domain changed (since {at}). Until you publish them, deliverability can suffer.',
  'dev.domains.dnsChanged.stepAuto':
    '1. Click "{button}": the records below are written on your Cloudflare zone.',
  'dev.domains.dnsChanged.stepManual':
    '1. At your DNS provider, replace the records of this domain with the ones below.',
  'dev.domains.dnsChanged.stepVerify':
    '2. Click "{button}". DNS changes can take a few minutes: if it fails, try again later.',
  'dev.domains.dnsChanged.pill': 'DNS to update',
  'dev.domains.dnsChanged.bannerTitle': 'DNS update needed',
  'dev.domains.dnsChanged.bannerBody':
    '{count} sending domain(s) need new DNS records after a change of the email infrastructure. Follow the steps on each highlighted domain.',
  'dev.domains.dnsApplied': 'DNS changes applied',
  'dev.domains.verify': 'Verify',
  'dev.domains.removed': 'Domain removed',
  'dev.domains.confirmRemove': 'Disconnect {host}?',
  'dev.domains.status.pending': 'Not verified',
  'dev.domains.status.verified': 'Verified',
  'dev.domains.status.failed': 'Verification failed',
  'dev.domains.step.added': 'Added',
  'dev.domains.step.dns': 'DNS on Cloudflare',
  'dev.domains.step.dnsManual': 'DNS records created',
  'dev.domains.step.verified': 'Verified',
  'dev.domains.help.sending':
    'Create these records on the zone, then verify. Sending stays blocked until the domain is verified.',
  'dev.domains.help.tracking':
    'Point the hostname at the edge worker (CNAME, or a Workers custom domain when automated), then verify.',
  'dev.domains.help.app':
    'Point the hostname at the edge worker; published landing pages answer on their path.',
  'dev.domains.help.shortlink':
    'Point the hostname at the edge worker (CNAME, or a Workers custom domain when automated), then verify: every path answers with your short links. Disconnecting it deletes its links.',
  'dev.domains.help.paths':
    'These Workers Routes send the listed paths of your site to the edge worker.',
  'dev.domains.type': 'Type',
  'dev.domains.name': 'Name',
  'dev.domains.value': 'Value',
  'dev.domains.routes': 'Workers Routes',
  'dev.domains.zone': 'Zone: {zone}',
  'dev.domains.checked': 'Last check: {at}',
  'dev.domains.lastError': 'Last error: {error}',

  'dev.sending.blockedTitle': 'Email sending is blocked',
  'dev.sending.blockedBody':
    'Connect and verify a sending domain before broadcasts and automation emails can go out.',
  'dev.sending.overrideTitle': 'No verified sending domain (allowed in local development)',
  'dev.sending.overrideBody':
    'In production, sending stays blocked until a sending domain is verified.',
  'dev.sending.connect': 'Set up a sending domain',
  'dev.sending.updateDns': 'Update the domains DNS',
} as const;

export type DevelopersMessageKey = keyof typeof developersEn;
