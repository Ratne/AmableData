import type {
  SalesFollowUpRule,
  SalesFollowUpRulesPage,
  UpdateSalesFollowUpRulesInput,
} from '@amable/api-types';
import type { CrmContext } from './context';
import { CrmError, invalid } from './errors';
import { assertSalesEnabled, getSalesSettings } from './sales-groups';
import { parseJson, toIso } from './util';

type Schedule = SalesFollowUpRulesPage['schedule'];

interface ConfigRow {
  version: number;
  working_days_json: string;
  day_start: string;
  day_end: string;
  holidays_json: string;
}

interface RuleRow {
  pipeline_id: string;
  outcome: SalesFollowUpRule['outcome'];
  enabled: number;
  task_title: string;
  task_type: SalesFollowUpRule['task_type'];
  delay_minutes: number;
  version: number;
}

const DEFAULT_SCHEDULE: Schedule = {
  working_days: [1, 2, 3, 4, 5],
  day_start: '09:00',
  day_end: '18:00',
  holidays: [],
};

const OUTCOMES: SalesFollowUpRule['outcome'][] = [
  'answered',
  'callback',
  'no_answer',
  'voicemail',
  'busy',
  'invalid_number',
];

function configRow(ctx: CrmContext): ConfigRow | undefined {
  return ctx.db.all<ConfigRow>(
    `SELECT version, working_days_json, day_start, day_end, holidays_json
       FROM crm_sales_follow_up_config WHERE id = 'workspace'`,
  )[0];
}

function scheduleFromRow(row: ConfigRow | undefined): Schedule {
  if (row === undefined) return DEFAULT_SCHEDULE;
  return {
    working_days: parseJson<number[]>(row.working_days_json, DEFAULT_SCHEDULE.working_days),
    day_start: row.day_start,
    day_end: row.day_end,
    holidays: parseJson<string[]>(row.holidays_json, []),
  };
}

function assertRuleManager(ctx: CrmContext): void {
  assertSalesEnabled(ctx);
  if (ctx.actor.role !== 'owner' && ctx.actor.role !== 'admin')
    throw new CrmError('forbidden', 'workspace admin permission required');
}

export function listSalesFollowUpRules(ctx: CrmContext): SalesFollowUpRulesPage {
  assertSalesEnabled(ctx);
  const config = configRow(ctx);
  const rows = ctx.db.all<RuleRow>(
    `SELECT r.pipeline_id, r.outcome, r.enabled, r.task_title, r.task_type,
            r.delay_minutes, r.version
       FROM crm_sales_follow_up_rules r
       JOIN crm_pipelines p ON p.id = r.pipeline_id AND p.deleted_at IS NULL
      ORDER BY p.position, p.name, r.outcome`,
  );
  return {
    data: rows.map(ruleFromRow),
    schedule: scheduleFromRow(config),
    version: config?.version ?? 0,
  };
}

export function updateSalesFollowUpRules(
  ctx: CrmContext,
  input: UpdateSalesFollowUpRulesInput,
): SalesFollowUpRulesPage {
  assertRuleManager(ctx);
  const current = configRow(ctx);
  if ((current?.version ?? 0) !== input.version) {
    throw new CrmError('conflict', 'sales follow-up rules changed; reload before saving');
  }
  validateSchedule(input.schedule);
  const ruleKeys = new Set(
    input.rules.map(({ pipeline_id, outcome }) => `${pipeline_id}:${outcome}`),
  );
  if (ruleKeys.size !== input.rules.length) {
    throw invalid('rules', 'only one rule per pipeline and outcome is allowed');
  }
  for (const rule of input.rules) {
    const pipeline = ctx.db.all<{ id: string }>(
      `SELECT id FROM crm_pipelines WHERE id = ? AND deleted_at IS NULL`,
      rule.pipeline_id,
    )[0];
    if (pipeline === undefined) throw invalid('rules.pipeline_id', 'pipeline does not exist');
    if (!OUTCOMES.includes(rule.outcome)) throw invalid('rules.outcome', 'invalid call outcome');
  }

  const now = ctx.now();
  ctx.db.run(
    `INSERT INTO crm_sales_follow_up_config
      (id, version, working_days_json, day_start, day_end, holidays_json, updated_by, updated_at)
     VALUES ('workspace', 1, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       version = crm_sales_follow_up_config.version + 1,
       working_days_json = excluded.working_days_json,
       day_start = excluded.day_start,
       day_end = excluded.day_end,
       holidays_json = excluded.holidays_json,
       updated_by = excluded.updated_by,
       updated_at = excluded.updated_at`,
    JSON.stringify(input.schedule.working_days),
    input.schedule.day_start,
    input.schedule.day_end,
    JSON.stringify([...new Set(input.schedule.holidays)].sort()),
    ctx.actor.id,
    now,
  );
  ctx.db.run(`DELETE FROM crm_sales_follow_up_rules`);
  for (const rule of input.rules) {
    ctx.db.run(
      `INSERT INTO crm_sales_follow_up_rules
        (pipeline_id, outcome, enabled, task_title, task_type, delay_minutes, version, updated_by, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`,
      rule.pipeline_id,
      rule.outcome,
      rule.enabled ? 1 : 0,
      rule.task_title.trim(),
      rule.task_type,
      rule.delay_minutes,
      ctx.actor.id,
      now,
    );
  }
  return listSalesFollowUpRules(ctx);
}

export function suggestedSalesFollowUp(
  ctx: CrmContext,
  pipelineId: string,
  outcome: SalesFollowUpRule['outcome'],
  at = ctx.now(),
): { title: string; type: SalesFollowUpRule['task_type']; due_at: string } | null {
  const row = ctx.db.all<RuleRow>(
    `SELECT pipeline_id, outcome, enabled, task_title, task_type, delay_minutes, version
       FROM crm_sales_follow_up_rules WHERE pipeline_id = ? AND outcome = ?`,
    pipelineId,
    outcome,
  )[0];
  if (row === undefined || row.enabled !== 1) return null;
  const schedule = scheduleFromRow(configRow(ctx));
  const dueAt = addWorkingMinutes(at, row.delay_minutes, getSalesSettings(ctx).time_zone, schedule);
  return {
    title: row.task_title,
    type: row.task_type,
    due_at: toIso(dueAt) ?? new Date(dueAt).toISOString(),
  };
}

export function getSalesFollowUpSuggestion(
  ctx: CrmContext,
  input: { opportunity_id: string; outcome: SalesFollowUpRule['outcome'] },
) {
  assertSalesEnabled(ctx);
  if (ctx.actor.id === null) throw new CrmError('forbidden', 'a signed-in seller is required');
  const opportunity = ctx.db.all<{
    contact_id: string;
    pipeline_id: string;
    owner_id: string | null;
  }>(
    `SELECT contact_id, pipeline_id, owner_id FROM crm_opportunities
      WHERE id = ? AND status = 'open' AND deleted_at IS NULL`,
    input.opportunity_id,
  )[0];
  if (opportunity === undefined || opportunity.owner_id !== ctx.actor.id) {
    throw new CrmError('not_found', 'opportunity not found');
  }
  return {
    suggestion: suggestedSalesFollowUp(ctx, opportunity.pipeline_id, input.outcome),
    time_zone: getSalesSettings(ctx).time_zone,
  };
}

function ruleFromRow(row: RuleRow): SalesFollowUpRule {
  return {
    pipeline_id: row.pipeline_id,
    outcome: row.outcome,
    enabled: row.enabled === 1,
    task_title: row.task_title,
    task_type: row.task_type,
    delay_minutes: row.delay_minutes,
    version: row.version,
  };
}

function validateSchedule(schedule: Schedule): void {
  if (new Set(schedule.working_days).size !== schedule.working_days.length) {
    throw invalid('schedule.working_days', 'working days must be unique');
  }
  const start = minuteOfDay(schedule.day_start);
  const end = minuteOfDay(schedule.day_end);
  if (start >= end) throw invalid('schedule.day_end', 'workday end must follow start');
  if (new Set(schedule.holidays).size !== schedule.holidays.length) {
    throw invalid('schedule.holidays', 'holidays must be unique');
  }
}

interface LocalParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  weekday: number;
}

function localParts(timestamp: number, timeZone: string): LocalParts {
  const fields = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(timestamp);
  const value = (type: Intl.DateTimeFormatPartTypes) =>
    Number(fields.find((part) => part.type === type)?.value ?? 0);
  const weekdayText = fields.find((part) => part.type === 'weekday')?.value;
  const weekdays: Record<string, number> = {
    Mon: 1,
    Tue: 2,
    Wed: 3,
    Thu: 4,
    Fri: 5,
    Sat: 6,
    Sun: 7,
  };
  return {
    year: value('year'),
    month: value('month'),
    day: value('day'),
    hour: value('hour'),
    minute: value('minute'),
    second: value('second'),
    weekday: weekdays[weekdayText ?? 'Mon'] ?? 1,
  };
}

function localDateKey(parts: Pick<LocalParts, 'year' | 'month' | 'day'>): string {
  return `${String(parts.year).padStart(4, '0')}-${String(parts.month).padStart(2, '0')}-${String(parts.day).padStart(2, '0')}`;
}

function nextLocalDate(parts: Pick<LocalParts, 'year' | 'month' | 'day'>) {
  const date = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + 1));
  return { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate() };
}

function localToEpoch(
  date: Pick<LocalParts, 'year' | 'month' | 'day'>,
  minute: number,
  timeZone: string,
): number {
  const hour = Math.floor(minute / 60);
  const minutes = minute % 60;
  const target = Date.UTC(date.year, date.month - 1, date.day, hour, minutes);
  let guess = target;
  for (let index = 0; index < 5; index += 1) {
    const parts = localParts(guess, timeZone);
    const represented = Date.UTC(
      parts.year,
      parts.month - 1,
      parts.day,
      parts.hour,
      parts.minute,
      parts.second,
    );
    const delta = target - represented;
    if (delta === 0) return guess;
    guess += delta;
  }
  return guess;
}

function minuteOfDay(value: string): number {
  const [hours, minutes] = value.split(':').map(Number);
  return (hours ?? 0) * 60 + (minutes ?? 0);
}

function addWorkingMinutes(
  timestamp: number,
  delay: number,
  timeZone: string,
  schedule: Schedule,
): number {
  let cursor = timestamp;
  let remaining = delay;
  const start = minuteOfDay(schedule.day_start);
  const end = minuteOfDay(schedule.day_end);
  const workingDays = new Set(schedule.working_days);
  const holidays = new Set(schedule.holidays);
  for (let guard = 0; guard < 400; guard += 1) {
    const parts = localParts(cursor, timeZone);
    const date = { year: parts.year, month: parts.month, day: parts.day };
    const today = localDateKey(date);
    if (!workingDays.has(parts.weekday) || holidays.has(today)) {
      cursor = localToEpoch(nextLocalDate(date), start, timeZone);
      continue;
    }
    const nowMinute = parts.hour * 60 + parts.minute;
    if (nowMinute < start) {
      cursor = localToEpoch(date, start, timeZone);
      continue;
    }
    if (nowMinute >= end) {
      cursor = localToEpoch(nextLocalDate(date), start, timeZone);
      continue;
    }
    const available = end - nowMinute;
    if (remaining <= available) return cursor + remaining * 60_000;
    remaining -= available;
    cursor = localToEpoch(nextLocalDate(date), start, timeZone);
  }
  throw new CrmError(
    'validation_failed',
    'could not schedule a follow-up within the supported range',
  );
}

export function salesFirstTaskDueAt(ctx: CrmContext): string {
  const schedule = scheduleFromRow(configRow(ctx));
  const dueAt = addWorkingMinutes(ctx.now(), 60, getSalesSettings(ctx).time_zone, schedule);
  return toIso(dueAt);
}
