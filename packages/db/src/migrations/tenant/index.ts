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
import { t0048SalesGroups } from './0048_sales_groups';
import { t0049SalesIntakes } from './0049_sales_intakes';
import { t0050SalesQueueTasks } from './0050_sales_queue_tasks';
import { t0051SalesCalls } from './0051_sales_calls';
import { t0052SalesFollowUp } from './0052_sales_follow_up';
import { t0053SalesTransfers } from './0053_sales_transfers';
import { t0054SalesStageHistory } from './0054_sales_stage_history';
import { t0055SalesCustomers } from './0055_sales_customers';
import { t0056SalesBookingTasks } from './0056_sales_booking_tasks';
import { t0057SalesEmailReplies } from './0057_sales_email_replies';
import { t0058SalesEmailDrafts } from './0058_sales_email_drafts';
import { t0059SalesBookingOutcomes } from './0059_sales_booking_outcomes';
import { t0060SalesRecordings } from './0060_sales_recordings';
import { t0061SalesAnalyticsIndexes } from './0061_sales_analytics_indexes';
import { t0062SalesLatencyIndex } from './0062_sales_latency_index';
import { t0063SalesFirstPaymentBackfill } from './0063_sales_first_payment_backfill';
import { t0064SalesStageGroup } from './0064_sales_stage_group';
import { t0065SalesRecordingAttempts } from './0065_sales_recording_attempts';
import { t0066FattureInCloud } from './0066_fattureincloud';
import { t0067FattureInCloudRefundReconciliation } from './0067_fattureincloud_refund_reconciliation';
import { t0068FattureInCloudRemoteCorrection } from './0068_fattureincloud_remote_correction';
import { t0069FattureInCloudPdfErasure } from './0069_fattureincloud_pdf_erasure';
import { t0070FattureInCloudPdfUploadReservation } from './0070_fattureincloud_pdf_upload_reservation';
import { t0071FattureInCloudPdfErasureGeneration } from './0071_fattureincloud_pdf_erasure_generation';
import { t0072CheckoutSeats } from './0072_checkout_seats';
import { t0073Videos } from './0073_videos';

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
  t0048SalesGroups,
  t0049SalesIntakes,
  t0050SalesQueueTasks,
  t0051SalesCalls,
  t0052SalesFollowUp,
  t0053SalesTransfers,
  t0054SalesStageHistory,
  t0055SalesCustomers,
  t0056SalesBookingTasks,
  t0057SalesEmailReplies,
  t0058SalesEmailDrafts,
  t0059SalesBookingOutcomes,
  t0060SalesRecordings,
  t0061SalesAnalyticsIndexes,
  t0062SalesLatencyIndex,
  t0063SalesFirstPaymentBackfill,
  t0064SalesStageGroup,
  t0065SalesRecordingAttempts,
  t0066FattureInCloud,
  t0067FattureInCloudRefundReconciliation,
  t0068FattureInCloudRemoteCorrection,
  t0069FattureInCloudPdfErasure,
  t0070FattureInCloudPdfUploadReservation,
  t0071FattureInCloudPdfErasureGeneration,
  t0072CheckoutSeats,
  t0073Videos,
];
