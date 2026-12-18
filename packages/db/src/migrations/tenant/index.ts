import type { Migration } from '../types';
import { t0001Init } from './0001_init';
import { t0002CrmCore } from './0002_crm_core';
import { t0003CrmSearch } from './0003_crm_search';
import { t0004Commerce } from './0004_commerce';
import { t0005Forms } from './0005_forms';
import { t0006Booking } from './0006_booking';
import { t0007Pages } from './0007_pages';
import { t0008Folders } from './0008_folders';
import { t0009FormSubmissionsContact } from './0009_form_submissions_contact';
import { t0010AddressStreetNumber } from './0010_address_street_number';
import { t0011Apps } from './0011_apps';
import { t0012Conversations } from './0012_conversations';
import { t0013ConversationTemplates } from './0013_conversation_templates';
import { t0014DropMapboxSettings } from './0014_drop_mapbox_settings';
import { t0015SheetsServiceAccount } from './0015_sheets_service_account';
import { t0016Esign } from './0016_esign';
import { t0017Checkout } from './0017_checkout';
import { t0018Archive } from './0018_archive';
import { t0019BookingWeights } from './0019_booking_weights';
import { t0020BookingPolicies } from './0020_booking_policies';
import { t0021BankTransfer } from './0021_bank_transfer';
import { t0022OpenTracking } from './0022_open_tracking';
import { t0023CanvasClipboard } from './0023_canvas_clipboard';
import { t0024Shortlinks } from './0024_shortlinks';
import { t0025CheckoutLeads } from './0025_checkout_leads';
import { t0026WebRegistry } from './0026_web_registry';
import { t0027WebSales } from './0027_web_sales';
import { t0028WebSuppressions } from './0028_web_suppressions';
import { t0029CheckoutConnections } from './0029_checkout_connections';
import { t0030OutboxOrigin } from './0030_outbox_origin';
import { t0031OutboundHoldPeriods } from './0031_outbound_hold_periods';
import { t0032StripeRenewalAttempts } from './0032_stripe_renewal_attempts';
import { t0033PagePreviewAssets } from './0033_page_preview_assets';
import { t0034HoldLegacyRenewals } from './0034_hold_legacy_renewals';
import { t0035FolderCode } from './0035_folder_code';
import { t0036MediaSize } from './0036_media_size';
import { t0037PageTemplates } from './0037_page_templates';
import { t0038MediaFolders } from './0038_media_folders';
import { t0039ConnectionConditions } from './0039_connection_conditions';
import { t0040Courses } from './0040_courses';
import { t0041CoursesPublishedAt } from './0041_courses_published_at';
import { t0042CoursesParentIndexes } from './0042_courses_parent_indexes';
import { t0043CourseVideos } from './0043_course_videos';
import { t0044Portal } from './0044_portal';
import { t0045CourseProgress } from './0045_course_progress';
import { t0046CourseStats } from './0046_course_stats';
import { t0047FolderAddresses } from './0047_folder_addresses';

/**
 * Ordered list of tenant-DO SQLite migrations.
 * Applied automatically on first access of each TenantDb Durable Object.
 */
export const tenantMigrations: readonly Migration[] = [
  t0001Init,
  t0002CrmCore,
  t0003CrmSearch,
  t0004Commerce,
  t0005Forms,
  t0006Booking,
  t0007Pages,
  t0008Folders,
  t0009FormSubmissionsContact,
  t0010AddressStreetNumber,
  t0011Apps,
  t0012Conversations,
  t0013ConversationTemplates,
  t0014DropMapboxSettings,
  t0015SheetsServiceAccount,
  t0016Esign,
  t0017Checkout,
  t0018Archive,
  t0019BookingWeights,
  t0020BookingPolicies,
  t0021BankTransfer,
  t0022OpenTracking,
  t0023CanvasClipboard,
  t0024Shortlinks,
  t0025CheckoutLeads,
  t0026WebRegistry,
  t0027WebSales,
  t0028WebSuppressions,
  t0029CheckoutConnections,
  t0030OutboxOrigin,
  t0031OutboundHoldPeriods,
  t0032StripeRenewalAttempts,
  t0033PagePreviewAssets,
  t0034HoldLegacyRenewals,
  t0035FolderCode,
  t0036MediaSize,
  t0037PageTemplates,
  t0038MediaFolders,
  t0039ConnectionConditions,
  t0040Courses,
  t0041CoursesPublishedAt,
  t0042CoursesParentIndexes,
  t0043CourseVideos,
  t0044Portal,
  t0045CourseProgress,
  t0046CourseStats,
  t0047FolderAddresses,
];
