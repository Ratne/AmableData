export {
  LEGACY_SALES_PERMISSIONS,
  PERMISSIONS,
  ROLES,
  ROLE_PERMISSIONS,
  roleHasPermission,
} from './permissions';
export type { Permission, Role } from './permissions';
export {
  AUTOMATION_NOTE_MIN_HEIGHT,
  AUTOMATION_NOTE_MIN_WIDTH,
  COLUMN_WIDTH,
  placeMissingAutomationNodes,
  tidyAutomationLayout,
} from './automation-layout';
export {
  AGENT_FORBIDDEN_SCOPES,
  AGENT_PRESETS,
  AGENT_WARNING_SCOPES,
  PERMISSION_GROUPS,
  agentPresetPermissions,
} from './permission-meta';
export type { AgentPreset, PermissionGroup, PermissionKind } from './permission-meta';

export { EVENT_TYPES, CRM_EVENT_TYPES, COMMERCE_EVENT_TYPES } from './events';
export type {
  EventType,
  DomainEvent,
  CrmEventPayloads,
  CrmEventType,
  CrmOutboxEvent,
  CommerceEventPayloads,
  CommerceEventType,
  OutboxEventPayloads,
  OutboxEventType,
  OutboxEvent,
  EventActor,
} from './events';
export { PUBLISHING_EVENT_TYPES } from './publishing-events';
export { CONVERSATION_EVENT_TYPES } from './conversation-events';
export type { ConversationEventPayloads, ConversationEventType } from './conversation-events';
export { ESIGN_OUTBOX_EVENT_TYPES } from './esign-events';
export type { EsignEventPayloads, EsignOutboxEventType } from './esign-events';
export { COURSES_OUTBOX_EVENT_TYPES } from './courses-events';
export type { CoursesEventPayloads, CoursesOutboxEventType } from './courses-events';
export { VIDEOS_OUTBOX_EVENT_TYPES } from './videos-events';
export type { VideosEventPayloads, VideosOutboxEventType } from './videos-events';
export { OAUTH_SCOPES, devOAuthProvider, unavailableOAuthProvider } from './oauth';
export type {
  OAuthProviderId,
  OAuthScope,
  OAuthAccountRef,
  OAuthAccessToken,
  OAuthConnectStart,
  OAuthTokenProvider,
} from './oauth';
export type {
  PublishingEventPayloads,
  PublishingEventType,
  PublicSourceFacts,
  BookingFacts,
} from './publishing-events';

export {
  allowAllQuotaGuard,
  AUTOMATION_EVENT_TYPES,
  TRANSACTIONAL_EMAIL_PURPOSES,
} from './automation';
export type {
  EmailSendRequest,
  EmailSendContent,
  EmailSendSource,
  TransactionalEmailPurpose,
  QuotaGuard,
  QuotaCheck,
  QuotaDecision,
  AutomationEventPayloads,
  AutomationEventType,
  AutomationInboundEvent,
} from './automation';

export type {
  EmailMarketingProvider,
  MarketingEmail,
  SendEmailResult,
  ProviderTenant,
  DomainVerification,
  DomainVerificationStatus,
  DnsRecord,
} from './providers/email-marketing';
export type { SystemEmail, SystemEmailProvider } from './providers/system-email';
export {
  DirectPostShibaAdmin,
  PostShibaEmailMarketingProvider,
  ProviderNotImplementedError,
} from './providers/postshiba';
export type {
  PostShibaConfig,
  PostShibaSenderStore,
  PostShibaWorkspace,
  PostShibaWorkspaceAdmin,
} from './providers/postshiba';
export {
  ensurePostShibaDomain,
  ensurePostShibaTenant,
  ensurePostShibaWebhook,
  findPostShibaDomain,
  postshibaDnsRecords,
  postshibaInjectUrl,
  postshibaVerification,
  PostShibaAccount,
  POSTSHIBA_DEFAULT_INJECT_URL,
  POSTSHIBA_PLANS,
} from './providers/postshiba-api';
export type {
  PostShibaAccountApi,
  PostShibaAccountConfig,
  PostShibaCluster,
  PostShibaIp,
  PostShibaPlan,
  PostShibaSendingDomain,
  PostShibaSmtpCredential,
  PostShibaSmtpLogin,
  PostShibaTeamStatus,
  PostShibaTenant,
  PostShibaWebhookEndpoint,
} from './providers/postshiba-api';
export { NotifySystemEmailProvider } from './providers/notify';
export type { NotifyServiceConfig } from './providers/notify';
export { ConsoleEmailMarketingProvider, ConsoleSystemEmailProvider } from './providers/console';
export {
  EmailProviderError,
  PROVIDER_CAP_CODES,
  providerCapWindow,
} from './providers/email-marketing';
export type { ProviderCapWindow } from './providers/email-marketing';
export { FakeEmailMarketingProvider } from './providers/fake';
export {
  CloudflareSystemEmailProvider,
  UnconfiguredSystemEmailProvider,
} from './providers/cloudflare-email';
export type {
  CloudflareSystemEmailConfig,
  SendEmailBindingLike,
} from './providers/cloudflare-email';
export {
  GOOGLE_REVOKE_URL,
  GOOGLE_TOKEN_URL,
  GoogleOAuthError,
  GoogleOAuthTokenProvider,
} from './providers/google-oauth';
export type {
  GoogleOAuthConfig,
  OAuthFetch,
  OAuthKeyValueStore,
  OAuthSealer,
} from './providers/google-oauth';

export {
  CONTACT_TOKEN_PARAM,
  signEmailToken,
  verifyEmailToken,
  signContactToken,
  verifyContactToken,
} from './email/tokens';
export type {
  EmailTokenKind,
  EmailTokenPayload,
  ClickTokenPayload,
  OpenTokenPayload,
  UnsubscribeTokenPayload,
  ContactTokenPayload,
} from './email/tokens';
export { EMAIL_EVENT_TYPES } from './email/events';
export type { EmailEventPayloads, EmailEventType, EmailOutboxEvent } from './email/events';

export { ANALYTICS_AUTOMATION_EVENTS } from './analytics';
export type {
  AnalyticsAutomationEventPayloads,
  AnalyticsAutomationEventType,
  AnalyticsGoalPayload,
  AnalyticsPageVisitedPayload,
} from './analytics';
