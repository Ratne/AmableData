import type { VideoStats } from '@amable/api-types';
import { describe, expect, it } from 'vitest';
import { statsCsv, type StatsCsvLabels } from '../../src/features/videos/lib/stats';

const labels: StatsCsvLabels = {
  total: 'Totals',
  value: 'Value',
  totals: {
    loads: 'Players',
    previews: 'Silent',
    plays: 'Plays',
    completes: 'Completed',
    watched_s: 'Watched (s)',
    muted_s: 'Muted (s)',
    avg_watch_s: 'Average (s)',
    play_rate: 'Play rate',
    unmute_rate: 'Unmute rate',
    completion_rate: 'Completion',
    viewers: 'Viewers',
    returning: 'Returning',
  },
  day: 'Day',
  second: 'Point',
  withSound: 'With sound',
  silent: 'In silence',
  cta: 'CTA',
  views: 'Views',
  clicks: 'Clicks',
  clickRate: 'Click rate',
  avgClick: 'Average click',
  moment: 'Moment',
  times: 'Times',
  website: 'Website',
  device: 'Device',
  deviceName: (value) => (value === 'mobile' ? 'Phone' : 'Unknown'),
  unknown: 'Unknown',
};

const stats: VideoStats = {
  days: 7,
  from: '2026-12-27',
  to: '2027-01-02',
  totals: {
    loads: 10,
    previews: 0,
    plays: 3,
    completes: 1,
    watched_s: 120,
    muted_s: 0,
    avg_watch_s: 40,
    play_rate: 0.33333333,
    unmute_rate: null,
    completion_rate: 0.5,
    viewers: 9,
    returning: 1,
    viewers_capped: false,
  },
  series: [
    {
      day: '2027-01-02',
      loads: 10,
      previews: 0,
      plays: 3,
      completes: 1,
      watched_s: 120,
      viewers: 9,
    },
  ],
  retention: { duration_s: 90, step_s: 2, points: [{ at_s: 62, viewers: 3, muted: 0 }] },
  ctas: [
    {
      id: 'a',
      label: '=HYPERLINK("x")',
      start_s: 40,
      views: 2,
      clicks: 1,
      click_rate: 0.5,
      avg_click_s: 47,
      removed: false,
    },
  ],
  moments: [{ id: 'm', name: 'Price, final', at_s: 50, count: 2, removed: false }],
  domains: [{ value: '', plays: 3 }],
  devices: [{ value: 'mobile', plays: 3 }],
  replaced_at: [],
  updated_at: null,
};

describe('statistics as a CSV file', () => {
  const lines = statsCsv(stats, labels).replace('\ufeff', '').split(/\r?\n/);

  it('has every block, with empty cells where there is no value', () => {
    expect(lines).toContain('Play rate,0.3333');
    expect(lines).toContain('Unmute rate,');
    expect(lines).toContain('2027-01-02,10,0,3,1,120,9');
    expect(lines).toContain('1:02,3,0');
    expect(lines).toContain('Unknown,3');
    expect(lines).toContain('Phone,3');
  });

  it('quotes names and never leaves one that a spreadsheet would run', () => {
    expect(lines.some((line) => line.startsWith('"Price, final"'))).toBe(true);
    expect(lines.some((line) => /^"?=/.test(line))).toBe(false);
  });
});
