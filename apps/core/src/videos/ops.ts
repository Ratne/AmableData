import { videoAutomationOps } from './automation';
import { videoDeliveryOps } from './delivery';
import { videoIngestOps } from './ingest';
import { videoSourceOps } from './sources';
import { videoStatsOps } from './stats';
import { videoCrudOps } from './videos';

/** Operations of the videos module on the TenantDb (merged into `crmOps`). */
export const videosOps = {
  ...videoCrudOps,
  ...videoSourceOps,
  ...videoDeliveryOps,
  ...videoIngestOps,
  ...videoStatsOps,
  ...videoAutomationOps,
} as const;
