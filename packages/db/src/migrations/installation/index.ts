import type { Migration } from '../types';
import { m0001Init } from './0001_init';
import { m0002Indexes } from './0002_indexes';
import { m0003Auth } from './0003_auth';
import { m0004Platform } from './0004_platform';
import { m0005Developers } from './0005_developers';
import { m0006TenantSlugAliases } from './0006_tenant_slug_aliases';
import { m0007Apps } from './0007_apps';
import { m0008TrackingDomains } from './0008_tracking_domains';
import { m0009TrackingDomainKinds } from './0009_tracking_domain_kinds';
import { m0010DomainDnsChanges } from './0010_domain_dns_changes';
import { m0011AppDeployments } from './0011_app_deployments';
import { m0012AppEventsCreatedIndex } from './0012_app_events_created_index';
import { m0013PlatformUsageHourIndex } from './0013_platform_usage_hour_index';
import { m0014AuditLogCreatedIndex } from './0014_audit_log_created_index';
import { m0015D1LimitsIndexes } from './0015_d1_limits_indexes';
import { m0016MfaReset } from './0016_mfa_reset';
import { m0020DomainFunctions } from './0020_domain_functions';
import { m0021AgentKeys } from './0021_agent_keys';
import { m0022McpCalls } from './0022_mcp_calls';
import { m0023McpAccess } from './0023_mcp_access';
import { m0024VideoJobs } from './0024_video_jobs';
import { m0025DomainWww } from './0025_domain_www';
import { m0026VideoJobsKind } from './0026_video_jobs_kind';

/**
 * Ordered list of installation D1 migrations.
 * Append new migrations here — never edit an already shipped one.
 */
export const installationMigrations: readonly Migration[] = [
  m0001Init,
  m0002Indexes,
  m0003Auth,
  m0004Platform,
  m0005Developers,
  m0006TenantSlugAliases,
  m0007Apps,
  m0008TrackingDomains,
  m0009TrackingDomainKinds,
  m0010DomainDnsChanges,
  m0011AppDeployments,
  m0012AppEventsCreatedIndex,
  m0013PlatformUsageHourIndex,
  m0014AuditLogCreatedIndex,
  m0015D1LimitsIndexes,
  m0016MfaReset,
  m0020DomainFunctions,
  m0021AgentKeys,
  m0022McpCalls,
  m0023McpAccess,
  m0024VideoJobs,
  m0025DomainWww,
  m0026VideoJobsKind,
];
