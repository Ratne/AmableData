import { sha256HexSync } from '@amable/app-edge/analytics';
import { SCRIPT_ERRORS } from './javascript-runtime/contract';
import { stepOutputFields } from './data-validation';
import {
  AutomationDataError,
  declaredOutput,
  eventValues,
  hasExecutionData,
  matchAutomationCondition,
  readData,
  resolveInputs,
  sealData,
  selectedContactInputs,
  stepSources,
  type DataRecord,
} from './execution-data';
import { AutomationPolicyHold } from './javascript-policy/errors';
import { validateRuntimePolicy } from './javascript-policy/policy';
import type {
  Automation,
  AutomationDetail,
  AutomationEffect,
  AutomationGraph,
  AutomationSettings,
  AutomationStats,
  AutomationVersion,
  AutomationVersionSummary,
  Contact,
  ContactEnrollment,
  CreateAutomationInput,
  DraftValidationResult,
  EngineSettings,
  Enrollment,
  EnrollmentDetail,
  EnrollContactInput,
  GoalNode,
  ListAutomationsQuery,
  ListContactEnrollmentsQuery,
  ListEnrollmentsQuery,
  NodeStats,
  Page,
  PublishAutomationInput,
  PublishResult,
  SaveDraftInput,
  SearchQuery,
  Step,
  TriggerApiGoalInput,
  TriggerApiGoalResult,
  UpdateAutomationInput,
  ValidateAutomationGraphInput,
  ValidationIssue,
  ValidationResult,
} from '@amable/api-types';
import { EMPTY_GRAPH, LOG_KINDS } from '@amable/api-types';
import type { AutomationInboundEvent } from '@amable/core';
import { mapLimited } from '../concurrency';
import { isMaskedCredentialValue } from '../mcp/result';
import { chunks, first, placeholders, type SqlDb } from '../crm/db/sql';
import { CrmError, invalidMany, notFound } from '../crm/errors';
import { decodeCursor, encodeCursor, parseJson, toIso } from '../crm/util';
import { snippetMatcher } from '../email/usage';
import { createFolderStore, type FolderStore } from '../folders/store';
import { countContactEnrollments, listContactEnrollments } from './contact-enrollments';
import { automationEffects, requirePublishEffects, type PublishPolicy } from './effects';
import {
  compileGraph,
  decisionFilterChecks,
  edgesFrom,
  isDecision,
  isSequence,
  type CompiledGraph,
} from './graph';
import { eventContactId, triggerMatches, type EngineEvent } from './goals';
import { CrmCallError, ScheduledOutboundHold, crmCall, type EnginePorts } from './ports';
import {
  StepFailure,
  TIMER_STEPS,
  executeStep,
  type StepContext,
  type StepHost,
  type StepOutcome,
  type StepState,
} from './steps';
import {
  LIVE_SQL,
  activeEnrollment,
  bumpStat,
  deleteJob,
  deleteTokenJobs,
  earliestJob,
  getAutomationRow,
  getEnrollmentRow,
  getMeta,
  getTokenRow,
  getVersionRow,
  parseGraph,
  parseSettings,
  scheduleNoLaterThan,
  setJob,
  setMeta,
  type AutomationRow,
  type EnrollmentRow,
  type JobRow,
  type TokenRow,
  type TokenStatus,
} from './store';
import { automationTimeZone, isValidTimeZone, usesContactTimeZone } from './time';
import { validateGraph, type AppActionCatalog, type EsignTemplateCatalog } from './validate';
import {
  ANNIVERSARY_LOOKUP_CONCURRENCY,
  CONCURRENCY,
  JOBS_PER_ROUND,
  LEASE_MS,
  LESSON_AUDIENCE_PAGE,
  LESSON_AUDIENCE_PAGES_PER_RUN,
  LESSON_AUDIENCE_PAUSE_MS,
  MAX_ATTEMPTS,
  OUTBOX_BATCH,
  POLL_INTERVAL_MS,
  STEPS_PER_RUN,
  backoffMs,
  describe,
  dueAnniversaryGoals,
  isPermanent,
  pruneEngineTables,
} from './scheduler';
import {
  automationView,
  enrollmentViews,
  toLogEntry,
  versionSummaryView,
  type LogRow,
  type VersionSummaryRow,
} from './serialize';
import { randomHex } from '@amable/auth';

const OUTBOUND_HOLD_RECHECK_MS = 60_000;

/** `engine_meta` key prefix of a `lesson_audience` job's state (the job ref follows). */
const AUDIENCE_META = 'lesson_audience:';

/** A lesson publication being fanned out, and the last contact id handed out. */
interface AudienceState {
  courseId: string;
  moduleId: string;
  lessonId: string;
  publishedAt: string;
  after: string;
}

function audienceState(value: unknown): AudienceState | null {
  if (value === null || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  const state = {
    courseId: v['courseId'],
    moduleId: v['moduleId'],
    lessonId: v['lessonId'],
    publishedAt: v['publishedAt'],
    after: v['after'] ?? '',
  };
  return Object.values(state).every((s) => typeof s === 'string') && state.lessonId !== ''
    ? (state as AudienceState)
    : null;
}

/** Local timers and cleanup may advance without re-reading CRM data or generating new work. */
function needsOutboundGeneration(step: Step, state: StepState): boolean {
  if (step.type === 'end' || step.type === 'remove_from_sequence') return false;
  if (!TIMER_STEPS.has(step.type)) return true;
  if (state.until !== undefined) return false;
  if (step.type === 'delay') {
    return (
      step.window !== undefined ||
      (step.resume_at !== undefined && usesContactTimeZone(step.resume_at.time_zone))
    );
  }
  if (step.type === 'wait_until') return usesContactTimeZone(step.time_zone);
  return true;
}

/** Who performs an engine API operation (user id from the verified context). */
/** Catalogs of other modules used by publish validation (fetched by the API worker). */
export interface CatalogInput {
  apps?: AppActionCatalog;
  esignTemplates?: EsignTemplateCatalog;
  additionalIssues?: ValidationIssue[];
  expected_revision?: number;
}

export type PublishCommand = {
  id: string;
  publishPolicy?: PublishPolicy;
  expectedPublication?: PublicationState;
} & CatalogInput &
  PublishAutomationInput;

interface PublicationState {
  status: AutomationRow['status'];
  publishedVersionId: string | null;
  restartingVersionIds: string[];
}

export interface EngineActor {
  readonly userId: string | null;
  readonly interactive?: boolean;
}

type LogKind = (typeof LOG_KINDS)[number];

/** SecretBox ciphertext format (`v1.<iv>.<ciphertext>`); plaintext secrets are hex. */
const SEALED_PREFIX = 'v1.';

// Internal ULIDs address rows. An external write instead follows the same causal path after a restore.
function effectIdentity(...parts: string[]): string {
  return sha256HexSync(JSON.stringify(['automation-effect-v1', ...parts]));
}

function assertScriptAuthor(actor: EngineActor | undefined, graph: AutomationGraph): void {
  if (
    actor?.interactive !== true &&
    graph.nodes.some((n) => n.type === 'sequence' && n.steps.some((s) => s.type === 'javascript'))
  )
    throw new CrmError('forbidden', 'An interactive workspace session is required for JavaScript.');
}
function assertUnmaskedGraph(graph: AutomationGraph): void {
  for (const [i, node] of graph.nodes.entries()) {
    if (node.type !== 'sequence') continue;
    for (const [j, step] of node.steps.entries()) {
      if (step.type !== 'http_request' || !Object.values(step.headers ?? {}).some(isMaskedCredentialValue))
        continue;
      const message = 'A request header contains a masked value. Update credentials in the web app.';
      throw new CrmError('masked_value', message, [{ path: `nodes[${i}].steps[${j}].headers`, message }]);
    }
  }
}

interface VersionInfo {
  id: string;
  compiled: CompiledGraph;
  eventInputs: boolean;
  settings: AutomationSettings;
}

/**
 * The automation engine of one tenant. Pure domain logic over the Engine DO
 * SQLite (via the `SqlDb` port) and the outside world (via `EnginePorts`):
 * the DO class only wires storage, RPC, alarm and bindings.
 *
 * Concurrency: the DO may interleave requests while an async step is in
 * flight, so every read-modify-write is one synchronous transaction and a
 * running token holds a lease (its job moved to `now + LEASE_MS`).
 */
export class AutomationEngine implements StepHost {
  private readonly versions = new Map<string, VersionInfo>();
  private activeCache: AutomationRow[] | null = null;
  private draining = false;
  private drainAgain = false;
  private armedAt: number | null | undefined = undefined;
  /** Folders of the automations (`eng_folders`). */
  readonly folders: FolderStore;

  constructor(
    private readonly db: SqlDb,
    readonly ports: EnginePorts,
  ) {
    this.folders = createFolderStore(
      db,
      {
        kind: 'automation',
        foldersTable: 'eng_folders',
        itemsTable: 'eng_automations',
        liveItems: 'deleted_at IS NULL',
      },
      { now: () => ports.now(), newId: () => ports.newId() },
    );
  }

  private now(): number {
    return this.ports.now();
  }

  // =================================================================== API

  listAutomations(input: ListAutomationsQuery): Page<Automation> {
    const before = input.cursor === undefined ? null : decodeCursor(input.cursor).id;
    const folder = this.folders.filter(input);
    const q = input.q === undefined || input.q === '' ? null : input.q;
    const rows = this.db.all<AutomationRow>(
      `SELECT * FROM eng_automations WHERE deleted_at IS NULL
         AND (? IS NULL OR status = ?) AND (? IS NULL OR id < ?)
         AND (? IS NULL OR name LIKE ? ESCAPE '\\')
         ${folder === null ? '' : `AND ${folder.sql}`}
       ORDER BY id DESC LIMIT ?`,
      input.status ?? null,
      input.status ?? null,
      before,
      before,
      q,
      q === null ? null : `%${q.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`,
      ...(folder?.params ?? []),
      input.limit + 1,
    );
    const page = rows.slice(0, input.limit);
    const last = page[page.length - 1];
    return {
      data: page.map((row) => automationView(this.db, row)),
      next_cursor:
        rows.length > input.limit && last !== undefined
          ? encodeCursor({ v: null, id: last.id })
          : null,
    };
  }

  getAutomation(input: { id: string }): AutomationDetail {
    const row = this.automationOrThrow(input.id);
    return { ...automationView(this.db, row), draft_graph: parseGraph(row.draft_graph) };
  }

  automationMetadata({ id }: { id: string }): Automation {
    return automationView(this.db, this.automationOrThrow(id));
  }

  templateUsage({ templateId }: { templateId: string }): { automation_id: string; name: string }[] {
    return this.templatesUsage({ templateIds: [templateId] });
  }

  templatesUsage({
    templateIds,
    snippetKey,
  }: {
    templateIds: readonly string[];
    snippetKey?: string;
  }): { automation_id: string; name: string }[] {
    const activeVersions = `WITH in_use AS (
       SELECT a.id AS automation_id, a.published_version_id AS version_id
       FROM eng_automations a WHERE a.status = 'active' AND a.deleted_at IS NULL
       UNION
       SELECT e.automation_id, e.version_id FROM eng_enrollments e WHERE e.status = 'active'
     )`;
    const versionRows = `FROM in_use u JOIN eng_automations a ON a.id = u.automation_id
       JOIN eng_versions v ON v.id = u.version_id`;
    const steps = "json_each(v.graph, '$.nodes') n, json_each(n.value, '$.steps') s";
    const emailStep = `json_extract(n.value, '$.type') = 'sequence'
       AND json_extract(s.value, '$.type') = 'send_email'`;
    type Usage = { automation_id: string; name: string };
    const uses = new Map(
      this.db
        .all<Usage>(
          `${activeVersions}
         SELECT DISTINCT a.id AS automation_id, a.name ${versionRows}
          WHERE a.deleted_at IS NULL AND EXISTS (
            SELECT 1 FROM ${steps}
             WHERE ${emailStep}
               AND json_extract(s.value, '$.template_id') IN (SELECT value FROM json_each(?))
          ) ORDER BY a.id`,
          JSON.stringify(templateIds),
        )
        .map((use) => [use.automation_id, use]),
    );
    if (snippetKey !== undefined) {
      const path = `snippets.${snippetKey}`;
      const pageSize = 16;
      let after: [string, string, number, number] = ['', '', -1, -1];
      type Source = Usage & {
        version_id: string;
        node_index: number;
        step_index: number;
        subject: string;
        body: string;
      };
      for (;;) {
        const rows = this.db.all<Source>(
          `${activeVersions}
           SELECT a.id AS automation_id, a.name, v.id AS version_id, n.key AS node_index,
             s.key AS step_index, COALESCE(json_extract(s.value, '$.subject'), '') AS subject,
             COALESCE(json_extract(s.value, '$.body'), '{"type":"doc"}') AS body
             ${versionRows}, ${steps}
            WHERE a.deleted_at IS NULL AND ${emailStep}
              AND (a.id, v.id, n.key, s.key) > (?, ?, ?, ?)
              AND (instr(json_extract(s.value, '$.subject'), ?) > 0
                OR instr(json_extract(s.value, '$.body'), ?) > 0)
            ORDER BY a.id, v.id, n.key, s.key LIMIT ?`,
          ...after,
          path,
          path,
          pageSize,
        );
        for (const { automation_id, name, body, subject } of rows) {
          if (
            !uses.has(automation_id) &&
            snippetMatcher({ body, subject }, snippetKey)?.(subject)
          ) {
            uses.set(automation_id, { automation_id, name });
          }
        }
        if (rows.length < pageSize) break;
        const last = rows[rows.length - 1]!;
        after = [last.automation_id, last.version_id, last.node_index, last.step_index];
      }
    }
    return [...uses.values()].sort(({ automation_id: a }, { automation_id: b }) =>
      a < b ? -1 : a > b ? 1 : 0,
    );
  }

  createAutomation(actor: EngineActor, input: CreateAutomationInput): AutomationDetail {
    if (input.graph !== undefined) {
      assertScriptAuthor(actor, input.graph);
      assertUnmaskedGraph(input.graph);
    }
    const folderId = this.folders.assertTarget(input.folder_id);
    const id = this.ports.newId();
    const now = this.now();
    this.db.run(
      `INSERT INTO eng_automations
         (id, name, description, status, settings, draft_graph, draft_revision, signing_secret, created_by, created_at, updated_at, folder_id)
       VALUES (?, ?, ?, 'draft', ?, ?, 1, ?, ?, ?, ?, ?)`,
      id,
      input.name,
      input.description ?? null,
      JSON.stringify(input.settings ?? {}),
      JSON.stringify(input.graph ?? EMPTY_GRAPH),
      // Generated and sealed on first use (encryption is async, this insert is not).
      '',
      actor.userId,
      now,
      now,
      folderId,
    );
    return this.getAutomation({ id });
  }

  updateAutomation(input: { id: string; data: UpdateAutomationInput }): AutomationDetail {
    const row = this.automationOrThrow(input.id);
    const data = input.data;
    if (data.settings?.time_zone !== undefined && !isValidTimeZone(data.settings.time_zone)) {
      throw invalidMany([{ path: 'settings.time_zone', message: 'unknown time zone' }]);
    }
    const settings = data.settings === undefined ? row.settings : JSON.stringify(data.settings);
    this.db.run(
      `UPDATE eng_automations
       SET name = ?, description = ?, settings = ?, draft_revision = draft_revision + ?, updated_at = ?
       WHERE id = ?`,
      data.name ?? row.name,
      data.description === undefined ? row.description : data.description,
      settings,
      settings === row.settings ? 0 : 1,
      this.now(),
      row.id,
    );
    return this.getAutomation({ id: row.id });
  }

  deleteAutomation(input: { id: string }): { id: string; deleted: true } {
    const row = this.automationOrThrow(input.id);
    if (row.status === 'active') {
      throw new CrmError('conflict', 'unpublish the automation before deleting it');
    }
    const now = this.now();
    const enrollments = this.db.all<{ id: string }>(
      `SELECT id FROM eng_enrollments WHERE automation_id = ? AND status = 'active'`,
      row.id,
    );
    for (const e of enrollments) this.endEnrollment(e.id, 'removed', 'automation deleted');
    this.db.run(
      `UPDATE eng_automations SET deleted_at = ?, updated_at = ? WHERE id = ?`,
      now,
      now,
      row.id,
    );
    this.invalidate();
    return { id: row.id, deleted: true };
  }

  saveDraft(input: { id: string; data: SaveDraftInput }, actor?: EngineActor): AutomationDetail {
    const row = this.automationOrThrow(input.id);
    if (row.draft_revision !== input.data.revision) {
      throw new CrmError(
        'conflict',
        `draft revision is ${row.draft_revision}, not ${input.data.revision}: reload before saving`,
      );
    }
    assertScriptAuthor(actor, parseGraph(row.draft_graph));
    assertScriptAuthor(actor, input.data.graph);
    assertUnmaskedGraph(input.data.graph);
    this.db.run(
      `UPDATE eng_automations SET draft_graph = ?, draft_revision = draft_revision + 1, updated_at = ? WHERE id = ?`,
      JSON.stringify(input.data.graph),
      this.now(),
      row.id,
    );
    return this.getAutomation({ id: row.id });
  }

  saveDraftSummary(
    { id, data, ...catalogs }: { id: string; data: SaveDraftInput } & CatalogInput,
    actor?: EngineActor,
  ) {
    const saved = this.saveDraft({ id, data }, actor);
    const { valid, issues } = this.validateDraft({
      id,
      ...catalogs,
      expected_revision: saved.draft_revision,
    });
    return { valid, issues, draft_revision: saved.draft_revision };
  }

  validateDraft(input: { id: string } & CatalogInput): DraftValidationResult {
    const row = this.automationOrThrow(input.id);
    this.assertDraftRevision(row, input.expected_revision);
    return {
      ...this.validateCandidate({
        graph: parseGraph(row.draft_graph),
        settings: parseSettings(row.settings),
        ...input,
      }),
      draft_revision: row.draft_revision,
    };
  }

  validateCandidate({
    graph,
    settings,
    id,
    ...catalogs
  }: ValidateAutomationGraphInput & CatalogInput & { id?: string }): ValidationResult {
    const row = id ? getAutomationRow(this.db, id) : undefined;
    const current = row?.published_version_id
      ? getVersionRow(this.db, row.published_version_id)
      : undefined;
    const unchanged =
      current &&
      current.graph === JSON.stringify(graph) &&
      current.settings === JSON.stringify(settings ?? {});
    const runtimeIssues = validateRuntimePolicy(this.db, graph, unchanged ? current.id : undefined);
    return validateGraph(graph, settings ?? {}, {
      ...catalogs,
      additionalIssues: [
        ...(catalogs.additionalIssues ?? []),
        ...runtimeIssues.map((i) => ({
          ...i,
          severity: 'error' as const,
          code: 'automation_policy',
          node_id: null,
        })),
      ],
      lookup: (automationId) => {
        if (automationId === id) return { graph };
        const target = getAutomationRow(this.db, automationId);
        if (target === undefined) return null;
        const published =
          target.published_version_id === null
            ? undefined
            : getVersionRow(this.db, target.published_version_id);
        return { graph: parseGraph(published?.graph ?? target.draft_graph) };
      },
    });
  }

  private restartingVersions(row: AutomationRow): string[] {
    // On reactivation, waiting enrollments can also continue on their pinned version.
    return this.db
      .all<{ version_id: string }>(
        `SELECT version_id FROM eng_tokens WHERE automation_id = ? AND status = 'suspended'
       UNION
       SELECT version_id FROM eng_enrollments WHERE ? <> 'active' AND automation_id = ? AND status = 'active'
       ORDER BY version_id`,
        row.id,
        row.status,
        row.id,
      )
      .map(({ version_id }) => version_id);
  }

  getPublicationCandidate({ id }: { id: string }) {
    const row = this.automationOrThrow(id);
    const restartingVersionIds = this.restartingVersions(row);
    const state: PublicationState = {
      status: row.status,
      publishedVersionId: row.published_version_id,
      restartingVersionIds,
    };
    return {
      draftRevision: row.draft_revision,
      graph: parseGraph(row.draft_graph),
      state,
      historicalFilters: restartingVersionIds.flatMap((versionId) =>
        decisionFilterChecks(this.getVersion({ id, versionId }).graph, `versions.${versionId}.`),
      ),
    };
  }

  private *publicationEffects(
    id: string,
    versionIds: string[],
    effects: readonly AutomationEffect[],
  ) {
    yield { path: 'draft', effects };
    for (const versionId of versionIds) {
      yield {
        path: `versions.${versionId}`,
        effects: automationEffects(this.getVersion({ id, versionId }).graph),
      };
    }
  }

  publish(actor: EngineActor, input: PublishCommand): PublishResult {
    const row = this.automationOrThrow(input.id);
    this.assertDraftRevision(row, input.expected_revision);
    const expected = input.expectedPublication;
    const restartingVersionIds = this.restartingVersions(row);
    if (
      expected !== undefined &&
      (row.status !== expected.status ||
        row.published_version_id !== expected.publishedVersionId ||
        restartingVersionIds.length !== expected.restartingVersionIds.length ||
        restartingVersionIds.some((id, i) => id !== expected.restartingVersionIds[i]))
    ) {
      throw new CrmError(
        'conflict',
        'Automation publication state changed. Review it and try again.',
      );
    }
    const graph = parseGraph(row.draft_graph);
    assertScriptAuthor(actor, graph);
    for (const versionId of restartingVersionIds) {
      const pinned = this.getVersion({ id: row.id, versionId });
      assertScriptAuthor(actor, pinned.graph);
      const issues = validateRuntimePolicy(this.db, pinned.graph, versionId);
      if (issues.length) throw invalidMany(issues);
    }
    const result = this.validateCandidate({
      graph,
      settings: parseSettings(row.settings),
      ...input,
    });
    if (!result.valid) {
      throw invalidMany(
        result.issues
          .filter((issue) => issue.severity === 'error')
          .map((issue) => ({ path: issue.path, message: `${issue.code}: ${issue.message}` })),
      );
    }
    if (input.publishPolicy !== undefined) {
      // The check and the rescheduling below share the transaction in runAutomationOp.
      requirePublishEffects(
        input.publishPolicy,
        this.publicationEffects(row.id, restartingVersionIds, result.effects),
      );
    }
    const now = this.now();
    const current =
      row.published_version_id === null
        ? undefined
        : getVersionRow(this.db, row.published_version_id);
    let versionId: string;
    if (
      current !== undefined &&
      current.graph === row.draft_graph &&
      current.settings === row.settings
    ) {
      versionId = current.id;
    } else {
      versionId = this.ports.newId();
      const number =
        (first<{ n: number | null }>(
          this.db,
          `SELECT MAX(number) AS n FROM eng_versions WHERE automation_id = ?`,
          row.id,
        )?.n ?? 0) + 1;
      this.db.run(
        `INSERT INTO eng_versions (id, automation_id, number, graph, settings, published_by, published_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        versionId,
        row.id,
        number,
        row.draft_graph,
        row.settings,
        actor.userId,
        now,
      );
    }
    this.db.run(
      `UPDATE eng_automations SET status = 'active', published_version_id = ?, updated_at = ? WHERE id = ?`,
      versionId,
      now,
      row.id,
    );
    // Resume positions frozen by a previous unpublish (they keep their pinned version).
    const suspended = this.db.all<{ id: string }>(
      `SELECT id FROM eng_tokens WHERE automation_id = ? AND status = 'suspended'`,
      row.id,
    );
    for (const token of suspended) {
      this.db.run(
        `UPDATE eng_tokens SET status = 'scheduled', updated_at = ? WHERE id = ?`,
        now,
        token.id,
      );
      setJob(this.db, this.ports.newId(), 'token', token.id, now);
    }
    this.invalidate();
    this.ensurePeriodicJobs();
    const version = getVersionRow(this.db, versionId);
    if (version === undefined)
      throw new CrmError('internal_error', 'version missing after publish');
    return {
      automation: automationView(this.db, this.automationOrThrow(row.id)),
      version: versionSummaryView(version),
      issues: result.issues,
    };
  }

  private assertDraftRevision(row: AutomationRow, expected: number | undefined): void {
    if (expected !== undefined && expected !== row.draft_revision) {
      throw new CrmError(
        'conflict',
        `draft revision is ${row.draft_revision}: reload and reapply changes`,
      );
    }
  }

  unpublish(input: { id: string }): Automation {
    const row = this.automationOrThrow(input.id);
    if (row.status !== 'active') throw new CrmError('conflict', 'the automation is not published');
    const now = this.now();
    this.db.run(
      `UPDATE eng_automations SET status = 'inactive', updated_at = ? WHERE id = ?`,
      now,
      row.id,
    );
    const frozen = this.db.all<{ id: string }>(
      `SELECT id FROM eng_tokens WHERE automation_id = ? AND status IN ('scheduled', 'paused', 'running')`,
      row.id,
    );
    deleteTokenJobs(
      this.db,
      frozen.map((t) => t.id),
    );
    this.db.run(
      `UPDATE eng_tokens SET status = 'suspended', updated_at = ? WHERE automation_id = ? AND status IN ('scheduled', 'paused', 'running')`,
      now,
      row.id,
    );
    this.invalidate();
    return automationView(this.db, this.automationOrThrow(row.id));
  }

  listVersions(input: { id: string }): AutomationVersionSummary[] {
    this.automationOrThrow(input.id);
    return this.db
      .all<VersionSummaryRow>(
        `SELECT id, automation_id, number, settings, published_by, published_at
           FROM eng_versions WHERE automation_id = ? ORDER BY number DESC`,
        input.id,
      )
      .map((v) => versionSummaryView(v));
  }

  getVersion(input: { id: string; versionId: string }): AutomationVersion {
    const version = getVersionRow(this.db, input.versionId);
    if (version === undefined || version.automation_id !== input.id)
      throw notFound('version', input.versionId);
    return { ...versionSummaryView(version), graph: parseGraph(version.graph) };
  }

  restoreVersion(input: { id: string; versionId: string }, actor?: EngineActor): AutomationDetail {
    const version = this.getVersion(input);
    assertScriptAuthor(actor, version.graph);
    assertScriptAuthor(actor, parseGraph(this.automationOrThrow(input.id).draft_graph));
    this.db.run(
      `UPDATE eng_automations SET draft_graph = ?, settings = ?, draft_revision = draft_revision + 1, updated_at = ? WHERE id = ?`,
      JSON.stringify(version.graph),
      JSON.stringify(version.settings),
      this.now(),
      input.id,
    );
    return this.getAutomation({ id: input.id });
  }

  // ----------------------------------------------------------- enrollments

  listEnrollments(input: { id: string; query: ListEnrollmentsQuery }): Page<Enrollment> {
    this.automationOrThrow(input.id);
    const q = input.query;
    const before = q.cursor === undefined ? null : decodeCursor(q.cursor).id;
    const current = q.scope === 'visited' ? null : (q.node_id ?? null);
    const visited = q.scope === 'visited' ? (q.node_id ?? null) : null;
    const rows = this.db.all<EnrollmentRow>(
      `SELECT e.* FROM eng_enrollments e
       WHERE e.automation_id = ?
         AND (? IS NULL OR e.status = ?)
         AND (? IS NULL OR e.contact_id = ?)
         AND (? IS NULL OR EXISTS (SELECT 1 FROM eng_tokens t WHERE t.enrollment_id = e.id
                                   AND t.node_id = ? AND t.status IN ${LIVE_SQL}))
         AND (? IS NULL OR EXISTS (SELECT 1 FROM eng_tokens t WHERE t.enrollment_id = e.id AND t.node_id = ?)
                        OR EXISTS (SELECT 1 FROM eng_goal_hits g WHERE g.enrollment_id = e.id AND g.node_id = ?)
                        OR EXISTS (SELECT 1 FROM eng_logs l WHERE l.enrollment_id = e.id AND l.node_id = ?
                                   AND l.kind IN ('node_entered', 'goal_achieved', 'enrolled')))
         AND (? IS NULL OR e.id < ?)
       ORDER BY e.id DESC LIMIT ?`,
      input.id,
      q.status ?? null,
      q.status ?? null,
      q.contact_id ?? null,
      q.contact_id ?? null,
      current,
      current,
      visited,
      visited,
      visited,
      visited,
      before,
      before,
      q.limit + 1,
    );
    const page = rows.slice(0, q.limit);
    const last = page[page.length - 1];
    return {
      data: enrollmentViews(this.db, page, (id) => this.versionOrNull(id)),
      next_cursor:
        rows.length > q.limit && last !== undefined ? encodeCursor({ v: null, id: last.id }) : null,
    };
  }

  getEnrollment(input: { id: string; enrollmentId: string }): EnrollmentDetail {
    const row = getEnrollmentRow(this.db, input.enrollmentId);
    if (row === undefined || row.automation_id !== input.id)
      throw notFound('enrollment', input.enrollmentId);
    const [enrollment] = enrollmentViews(this.db, [row], (id) => this.versionOrNull(id));
    if (enrollment === undefined) throw notFound('enrollment', input.enrollmentId);
    const log = this.db
      .all<LogRow>(
        `SELECT * FROM eng_logs WHERE enrollment_id = ? ORDER BY id DESC LIMIT 500`,
        row.id,
      )
      .reverse()
      .map(toLogEntry);
    return { ...enrollment, log };
  }

  /** Enrollments of one contact in every automation: `current` (active) or `history`. */
  contactEnrollments(input: {
    contactId: string;
    query: ListContactEnrollmentsQuery;
  }): Page<ContactEnrollment> {
    return listContactEnrollments(this.db, (id) => this.versionOrNull(id)?.compiled ?? null, input);
  }

  contactEnrollmentCounts(input: { contactId: string }): { active: number; total: number } {
    return countContactEnrollments(this.db, input);
  }

  /** Manual enrollment (ignores the re-entry rule, not an already active enrollment). */
  async enrollContact(input: {
    id: string;
    data: EnrollContactInput;
    idempotencyDigest?: string;
  }): Promise<Enrollment> {
    await this.assertContact(input.data.contact_id);
    const enrollmentId = this.db.transaction(() => {
      const row = this.automationOrThrow(input.id);
      if (row.status !== 'active' || row.published_version_id === null) {
        throw new CrmError('conflict', 'only published automations accept contacts');
      }
      if (activeEnrollment(this.db, row.id, input.data.contact_id) !== undefined) {
        throw new CrmError('conflict', 'the contact is already in this automation');
      }
      const version = this.version(row.published_version_id);
      const nodeId = input.data.node_id ?? version.compiled.entryGoals[0]?.id;
      const node = nodeId === undefined ? undefined : version.compiled.nodes.get(nodeId);
      if (node === undefined || (node.type !== 'goal' && node.type !== 'sequence')) {
        throw invalidMany([
          { path: 'node_id', message: 'expected a goal or sequence of the published version' },
        ]);
      }
      const enrollment = this.createEnrollment(
        row,
        version,
        input.data.contact_id,
        'manual',
        node.id,
      );
      this.log(enrollment, 'enrolled', null, null, 'enrolled manually', {});
      const origin = effectIdentity(
        'manual',
        this.ports.tenantId,
        row.id,
        version.id,
        input.data.contact_id,
        node.id,
        input.idempotencyDigest ?? enrollment.id,
      );
      if (node.type === 'goal')
        this.hitGoal(enrollment, version, node, 'manual enrollment', origin);
      else this.spawn(enrollment, version, node.id, origin);
      this.checkEnrollment(enrollment.id);
      return enrollment.id;
    });
    await this.arm();
    const enrollment = getEnrollmentRow(this.db, enrollmentId);
    if (enrollment === undefined) throw notFound('enrollment', enrollmentId);
    return enrollmentViews(this.db, [enrollment], (id) => this.versionOrNull(id))[0] as Enrollment;
  }

  removeContact(input: { id: string; contactId: string }): {
    contact_id: string;
    removed: boolean;
  } {
    this.automationOrThrow(input.id);
    const enrollment = activeEnrollment(this.db, input.id, input.contactId);
    if (enrollment !== undefined) this.endEnrollment(enrollment.id, 'removed', 'removed manually');
    return { contact_id: input.contactId, removed: enrollment !== undefined };
  }

  stats(input: { id: string }): AutomationStats {
    const row = this.automationOrThrow(input.id);
    const counters = this.db.all<{
      node_id: string;
      step_id: string;
      entered: number;
      completed: number;
      errors: number;
    }>(
      `SELECT node_id, step_id, entered, completed, errors FROM eng_node_stats WHERE automation_id = ?`,
      row.id,
    );
    const active = new Map<string, number>();
    const bump = (key: string, by: number): void => {
      active.set(key, (active.get(key) ?? 0) + by);
    };
    const live = this.db.all<{
      version_id: string;
      node_id: string;
      step_index: number;
      status: TokenStatus;
      n: number;
    }>(
      `SELECT version_id, node_id, step_index, status, COUNT(*) AS n FROM eng_tokens
       WHERE automation_id = ? AND status IN ${LIVE_SQL} GROUP BY version_id, node_id, step_index, status`,
      row.id,
    );
    for (const group of live) {
      const version = this.versionOrNull(group.version_id);
      if (group.status === 'waiting') {
        for (const goalId of version?.compiled.goalTargetsOf(group.node_id) ?? [])
          bump(`${goalId}#`, group.n);
        continue;
      }
      bump(`${group.node_id}#`, group.n);
      const node = version?.compiled.nodes.get(group.node_id);
      const step = isSequence(node) ? node.steps[group.step_index] : undefined;
      if (step !== undefined) bump(`${group.node_id}#${step.id}`, group.n);
    }
    const graphVersion =
      row.published_version_id === null ? null : this.versionOrNull(row.published_version_id);
    const graph = graphVersion?.compiled.graph ?? parseGraph(row.draft_graph);
    const byKey = new Map<string, NodeStats>();
    const entry = (nodeId: string, stepId: string | null): NodeStats => {
      const key = `${nodeId}#${stepId ?? ''}`;
      let stat = byKey.get(key);
      if (stat === undefined) {
        stat = {
          node_id: nodeId,
          step_id: stepId,
          entered: 0,
          active: active.get(key) ?? 0,
          completed: 0,
          errors: 0,
        };
        byKey.set(key, stat);
      }
      return stat;
    };
    for (const node of graph.nodes) {
      if (node.type === 'note') continue;
      entry(node.id, null);
      if (node.type === 'sequence') for (const step of node.steps) entry(node.id, step.id);
    }
    for (const c of counters) {
      const stat = entry(c.node_id, c.step_id === '' ? null : c.step_id);
      stat.entered = c.entered;
      stat.completed = c.completed;
      stat.errors = c.errors;
    }
    const totals = { active: 0, completed: 0, removed: 0, failed: 0 };
    for (const t of this.db.all<{ status: keyof typeof totals; n: number }>(
      `SELECT status, COUNT(*) AS n FROM eng_enrollments WHERE automation_id = ? GROUP BY status`,
      row.id,
    )) {
      totals[t.status] = t.n;
    }
    return { automation_id: row.id, enrollments: totals, nodes: [...byKey.values()] };
  }

  async triggerApiGoal(input: {
    callName: string;
    data: TriggerApiGoalInput;
  }): Promise<TriggerApiGoalResult> {
    await this.assertContact(input.data.contact_id);
    const eventId = `api:${input.data.event_id ?? this.ports.newId()}`;
    const result = await this.processEvent({
      id: eventId,
      type: 'automation.api_goal',
      occurredAt: toIso(this.now()),
      payload: { contactId: input.data.contact_id, callName: input.callName },
    });
    await this.arm();
    return {
      call_name: input.callName,
      contact_id: input.data.contact_id,
      matched: result.matched.map((m) => ({ automation_id: m.automationId, node_id: m.nodeId })),
      duplicate: result.duplicate,
    };
  }

  getSettings(): EngineSettings {
    return { time_zone: this.tenantTimeZone() };
  }

  updateSettings(input: { time_zone: string }): EngineSettings {
    if (!isValidTimeZone(input.time_zone)) {
      throw invalidMany([{ path: 'time_zone', message: 'unknown time zone' }]);
    }
    setMeta(this.db, 'time_zone', input.time_zone);
    return this.getSettings();
  }

  async getSigningSecret(input: {
    id: string;
  }): Promise<{ automation_id: string; secret: string }> {
    this.automationOrThrow(input.id);
    return { automation_id: input.id, secret: await this.signingSecret(input.id) };
  }

  async rotateSigningSecret(input: {
    id: string;
  }): Promise<{ automation_id: string; secret: string }> {
    this.automationOrThrow(input.id);
    const secret = randomHex(32);
    this.db.run(
      `UPDATE eng_automations SET signing_secret = ?, updated_at = ? WHERE id = ?`,
      await this.sealSecret(input.id, secret),
      this.now(),
      input.id,
    );
    return { automation_id: input.id, secret };
  }

  /** Stored form of a signing secret: AES-GCM ciphertext bound to the automation id. */
  private async sealSecret(automationId: string, secret: string): Promise<string> {
    const box = (await this.ports.secretBox?.()) ?? null;
    return box === null ? secret : box.encrypt(secret, `automation:${automationId}`);
  }

  /**
   * Plaintext signing secret of an automation. New automations store an empty
   * value until first use; secrets saved before encryption existed (plaintext)
   * are sealed on first read.
   */
  async signingSecret(automationId: string): Promise<string> {
    const stored = getAutomationRow(this.db, automationId)?.signing_secret;
    if (stored === undefined) return '';
    const box = (await this.ports.secretBox?.()) ?? null;
    if (stored.startsWith(SEALED_PREFIX)) {
      if (box === null) throw new Error('signing secret is encrypted but no encryption key is set');
      return box.decrypt(stored, `automation:${automationId}`);
    }
    if (stored !== '' && box === null) return stored;
    const secret = stored === '' ? randomHex(32) : stored;
    const sealed = await this.sealSecret(automationId, secret);
    // Compare-and-set: a concurrent first use may have stored its own secret meanwhile.
    this.db.run(
      `UPDATE eng_automations SET signing_secret = ? WHERE id = ? AND signing_secret = ?`,
      sealed,
      automationId,
      stored,
    );
    const current = getAutomationRow(this.db, automationId)?.signing_secret ?? sealed;
    if (current === sealed) return secret;
    return current.startsWith(SEALED_PREFIX) && box !== null
      ? box.decrypt(current, `automation:${automationId}`)
      : current;
  }

  // ============================================================ event bus

  /** Events pushed by other modules (forms, email tracking, booking, analytics). */
  async ingest(
    events: readonly AutomationInboundEvent[],
  ): Promise<{ accepted: number; matched: number }> {
    let matched = 0;
    for (const event of events) {
      const result = await this.processEvent(event);
      matched += result.matched.length;
    }
    await this.arm();
    await this.ports.webhooks?.publish(
      events.map((event) => ({
        id: event.id,
        type: event.type,
        occurredAt: event.occurredAt,
        payload: event.payload as unknown as Readonly<Record<string, unknown>>,
      })),
    );
    return { accepted: events.length, matched };
  }

  /** Asks for an outbox drain as soon as possible (called after mutating requests). */
  async kick(): Promise<void> {
    scheduleNoLaterThan(this.db, this.ports.newId(), 'poll', '', this.now());
    await this.arm();
  }

  /**
   * Pulls the TenantDb outbox (at-least-once): handle every event (deduped by
   * id in the same transaction as its effects), then ack the batch.
   */
  async drainOutbox(): Promise<number> {
    if (this.draining) {
      this.drainAgain = true;
      return 0;
    }
    this.draining = true;
    let handled = 0;
    try {
      for (let round = 0; round < 40; round += 1) {
        const events = await crmCall(this.ports.crm, 'events.pending', { limit: OUTBOX_BATCH });
        if (events.length === 0) break;
        for (const event of events) {
          await this.processEvent(
            {
              id: event.id,
              type: event.type,
              occurredAt: event.occurredAt,
              payload: event.payload as unknown as Readonly<Record<string, unknown>>,
            },
            event.suppressOutbound === true,
          );
          handled += 1;
        }
        const publishable = events.filter((event) => event.suppressOutbound !== true);
        if (publishable.length > 0) {
          await this.ports.webhooks?.publish(
            publishable.map((event) => ({
              id: event.id,
              type: event.type,
              occurredAt: event.occurredAt,
              payload: event.payload as unknown as Readonly<Record<string, unknown>>,
            })),
          );
        }
        await crmCall(this.ports.crm, 'events.ack', { ids: events.map((e) => e.id) });
        if (events.length < OUTBOX_BATCH) break;
      }
    } finally {
      this.draining = false;
    }
    if (this.drainAgain) {
      this.drainAgain = false;
      scheduleNoLaterThan(this.db, this.ports.newId(), 'poll', '', this.now());
    }
    return handled;
  }

  /** Project only documented event fields, and only for versions that use event inputs. */
  private sealEvent(event: EngineEvent): Promise<string> | null {
    const id = eventContactId(event);
    if (!id || event.type === 'contact.deleted' || event.type === 'contact.merged') return null;
    const needed = this.activeAutomations().some((automation) => {
      const pinned =
        activeEnrollment(this.db, automation.id, id)?.version_id ?? automation.published_version_id;
      const version = pinned && this.versionOrNull(pinned);
      return (
        !!version &&
        version.eventInputs &&
        (version.compiled.goalsByEvent.get(event.type) ?? []).some((ref) =>
          triggerMatches(ref.trigger, event),
        )
      );
    });
    return needed
      ? this.eventData(event).then((data) => sealData(this.ports, 'event:' + id, data, 65_536))
      : null;
  }

  /** Texts of a paid order or of a video are read from it: they never travel in the event. */
  private async eventData(event: EngineEvent) {
    const values = eventValues(event);
    const { videoId, momentId, ctaId } = values;
    if (typeof videoId === 'string') {
      return {
        ...values,
        ...(await crmCall(this.ports.crm, 'videos.eventTexts', {
          videoId,
          ...(typeof momentId === 'string' ? { momentId } : {}),
          ...(typeof ctaId === 'string' ? { ctaId } : {}),
        })),
      };
    }
    const orderId = event.type === 'order.paid' ? values['orderId'] : undefined;
    if (typeof orderId !== 'string') return values;
    return { ...values, ...(await crmCall(this.ports.crm, 'checkout.orderTexts', { orderId })) };
  }

  private async processEvent(event: EngineEvent, suppressed = false) {
    const projection = suppressed ? null : this.sealEvent(event);
    const sealed = projection && (await projection);
    return this.db.transaction(() => this.handleEvent(event, suppressed, sealed));
  }

  /** Matches one event against the goals of every published automation. Runs inside a transaction. */
  handleEvent(
    event: EngineEvent,
    suppressOutbound = false,
    sealedEvent: string | null = null,
  ): {
    duplicate: boolean;
    matched: Array<{ automationId: string; nodeId: string }>;
  } {
    const seen = first(
      this.db,
      `SELECT 1 AS x FROM eng_processed_events WHERE event_id = ?`,
      event.id,
    );
    if (seen !== undefined) return { duplicate: true, matched: [] };
    this.db.run(
      `INSERT INTO eng_processed_events (event_id, processed_at) VALUES (?, ?)`,
      event.id,
      this.now(),
    );

    if (event.type === 'contact.deleted' || event.type === 'contact.merged') {
      const removed =
        event.type === 'contact.deleted'
          ? [eventContactId(event)]
          : Array.isArray(event.payload['mergedContactIds'])
            ? event.payload['mergedContactIds']
            : [];
      for (const contactId of removed) {
        if (typeof contactId === 'string')
          this.removeEverywhere(contactId, `contact ${event.type.split('.')[1] ?? ''}`);
      }
      return { duplicate: false, matched: [] };
    }

    const contactId = eventContactId(event);
    if (contactId === null) {
      // No contact: a job hands the event to every contact who can see the lesson.
      if (event.type === 'course.lesson_published' && !suppressOutbound) {
        this.queueLessonAudience(event);
      }
      return { duplicate: false, matched: [] };
    }
    const targetAutomation =
      typeof event.payload['automationId'] === 'string' ? event.payload['automationId'] : null;
    const targetNode = typeof event.payload['nodeId'] === 'string' ? event.payload['nodeId'] : null;
    const matched: Array<{ automationId: string; nodeId: string }> = [];

    for (const automation of this.activeAutomations()) {
      if (targetAutomation !== null && automation.id !== targetAutomation) continue;
      const enrollment = activeEnrollment(this.db, automation.id, contactId);
      const versionId = enrollment?.version_id ?? automation.published_version_id;
      if (versionId === null) continue;
      const version = this.version(versionId);
      const candidates = version.compiled.goalsByEvent.get(event.type) ?? [];
      const nodes = new Map<string, GoalNode>();
      for (const ref of candidates) {
        if (targetNode !== null && ref.node.id !== targetNode) continue;
        if (triggerMatches(ref.trigger, event)) nodes.set(ref.node.id, ref.node);
      }
      for (const node of nodes.values()) {
        if (suppressOutbound) {
          this.log(
            { id: enrollment?.id ?? null, automation_id: automation.id, contact_id: contactId },
            'step_skipped',
            node.id,
            null,
            'Event ignored: agent key has no outbound permission.',
            {},
          );
          continue;
        }
        if (
          this.achieveGoal(
            automation,
            node.id,
            contactId,
            event,
            version.eventInputs ? sealedEvent : null,
          )
        ) {
          matched.push({ automationId: automation.id, nodeId: node.id });
        }
      }
    }
    return { duplicate: false, matched };
  }

  /** A published automation has a goal matching this lesson publication (course filter). */
  private listensToLesson(state: AudienceState): boolean {
    const event: EngineEvent = {
      id: '',
      type: 'course.lesson_published',
      occurredAt: '',
      payload: { courseId: state.courseId, lessonId: state.lessonId },
    };
    return this.activeAutomations().some((automation) => {
      const version =
        automation.published_version_id === null
          ? null
          : this.versionOrNull(automation.published_version_id);
      return (version?.compiled.goalsByEvent.get(event.type) ?? []).some((ref) =>
        triggerMatches(ref.trigger, event),
      );
    });
  }

  /**
   * `course.lesson_published` (outbox, no contact): when a published automation
   * listens to it, a `lesson_audience` job walks the contacts who can see the
   * lesson. Runs inside the transaction of the outbox event.
   */
  private queueLessonAudience(event: EngineEvent): void {
    const state = audienceState(event.payload);
    if (state === null || !this.listensToLesson(state)) return;
    const ref = `${state.lessonId}:${state.publishedAt}`;
    setMeta(this.db, AUDIENCE_META + ref, JSON.stringify({ ...state, after: '' }));
    scheduleNoLaterThan(this.db, this.ports.newId(), 'lesson_audience', ref, this.now());
  }

  /**
   * A contact reached a goal: pulls it out of every node upstream of the goal
   * and continues from the goal; contacts outside the automation enter here
   * (unless the goal only accepts enrolled contacts or re-entry forbids it).
   */
  private achieveGoal(
    automation: AutomationRow,
    nodeId: string,
    contactId: string,
    event: EngineEvent,
    sealedEvent: string | null,
  ): boolean {
    let enrollment = activeEnrollment(this.db, automation.id, contactId);
    let version: VersionInfo;
    if (enrollment !== undefined) {
      version = this.version(enrollment.version_id);
      const hit = first(
        this.db,
        `SELECT 1 AS x FROM eng_goal_hits WHERE enrollment_id = ? AND node_id = ?`,
        enrollment.id,
        nodeId,
      );
      if (hit !== undefined) return false;
    } else {
      if (automation.published_version_id === null) return false;
      version = this.version(automation.published_version_id);
      const goal = version.compiled.nodes.get(nodeId);
      if (goal?.type !== 'goal' || goal.accept === 'enrolled_only') return false;
      if (version.settings.reentry !== 'multiple') {
        // `+` keeps the planner on the contact index: the automation one would scan
        // every enrollment of the automation for each contact entering it.
        const before = first(
          this.db,
          `SELECT 1 AS x FROM eng_enrollments WHERE +automation_id = ? AND contact_id = ?`,
          automation.id,
          contactId,
        );
        if (before !== undefined) return false;
      }
      enrollment = this.createEnrollment(automation, version, contactId, 'goal', nodeId);
      this.log(enrollment, 'enrolled', nodeId, null, `entered via goal ${nodeId}`, {});
    }
    const node = version.compiled.nodes.get(nodeId);
    if (node?.type !== 'goal') return false;
    const origin = effectIdentity(
      'event',
      this.ports.tenantId,
      automation.id,
      version.id,
      contactId,
      node.id,
      event.type,
      event.id,
    );
    this.hitGoal(enrollment, version, node, `${event.type} (${event.id})`, origin, sealedEvent);
    this.checkEnrollment(enrollment.id);
    return true;
  }

  private hitGoal(
    enrollment: EnrollmentRow,
    version: VersionInfo,
    goal: GoalNode,
    reason: string,
    origin: string,
    sealedEvent: string | null = null,
  ): void {
    const now = this.now();
    this.db.run(
      `INSERT OR IGNORE INTO eng_goal_hits (enrollment_id, node_id, at) VALUES (?, ?, ?)`,
      enrollment.id,
      goal.id,
      now,
    );
    const upstream = version.compiled.upstreamOf(goal.id);
    if (upstream.size > 0) {
      const pulled = this.db
        .all<{ id: string; node_id: string }>(
          `SELECT id, node_id FROM eng_tokens WHERE enrollment_id = ? AND status IN ${LIVE_SQL}`,
          enrollment.id,
        )
        .filter((t) => upstream.has(t.node_id));
      this.cancelTokens(pulled.map((t) => t.id));
      for (const t of pulled) {
        this.log(enrollment, 'cancelled', t.node_id, null, `pulled forward by goal ${goal.id}`, {});
      }
    }
    bumpStat(this.db, enrollment.automation_id, goal.id, null, 'entered');
    bumpStat(this.db, enrollment.automation_id, goal.id, null, 'completed');
    this.log(enrollment, 'goal_achieved', goal.id, null, `goal achieved: ${reason}`, {});
    this.leave(enrollment, version, goal.id, null, null, sealedEvent, origin);
  }

  /** Follows the outgoing edges of a node: new positions for sequences/decisions, waiting for goals. */
  private leave(
    enrollment: EnrollmentRow,
    version: VersionInfo,
    nodeId: string,
    handle: string | null,
    token: TokenRow | null,
    sealedEvent: string | null = null,
    origin: string | null = null,
  ): void {
    const parent = token ? token.effect_path : origin;
    const now = this.now();
    const edges = edgesFrom(version.compiled, nodeId, handle);
    let waits = false;
    for (const edge of edges) {
      const target = version.compiled.nodes.get(edge.target);
      if (target === undefined || target.type === 'note') continue;
      if (target.type === 'goal') waits = true;
      else
        this.spawn(
          enrollment,
          version,
          target.id,
          parent === null ? null : effectIdentity('edge', parent, edge.id, handle ?? '', target.id),
          token?.context_data ?? null,
          token?.event_data ?? sealedEvent,
        );
    }
    if (token !== null) {
      this.db.run(
        `UPDATE eng_tokens SET status = ?, step_state = NULL, updated_at = ? WHERE id = ?`,
        waits ? 'waiting' : 'done',
        now,
        token.id,
      );
      deleteJob(this.db, 'token', token.id);
    } else if (waits) {
      this.insertToken(enrollment, nodeId, 'waiting', parent);
    }
  }

  private spawn(
    enrollment: EnrollmentRow,
    version: VersionInfo,
    nodeId: string,
    path: string | null,
    context: string | null = null,
    event: string | null = null,
  ): void {
    const id = this.insertToken(enrollment, nodeId, 'scheduled', path);
    if (context || event)
      this.db.run(
        'UPDATE eng_tokens SET context_data=?,event_data=? WHERE id=?',
        context,
        event,
        id,
      );
    setJob(this.db, this.ports.newId(), 'token', id, this.now());
    bumpStat(this.db, enrollment.automation_id, nodeId, null, 'entered');
    const node = version.compiled.nodes.get(nodeId);
    const label = node !== undefined && node.type !== 'note' ? (node.label ?? nodeId) : nodeId;
    this.log(
      enrollment,
      'node_entered',
      nodeId,
      null,
      `entered ${node?.type ?? 'node'} ${label}`,
      {},
    );
  }

  private insertToken(
    enrollment: EnrollmentRow,
    nodeId: string,
    status: TokenStatus,
    path: string | null,
  ): string {
    const id = this.ports.newId();
    const now = this.now();
    this.db.run(
      `INSERT INTO eng_tokens (id, enrollment_id, automation_id, version_id, contact_id, node_id, step_index, status, attempts, created_at, updated_at,effect_path)
       VALUES (?, ?, ?, ?, ?, ?, 0, ?, 0, ?, ?, ?)`,
      id,
      enrollment.id,
      enrollment.automation_id,
      enrollment.version_id,
      enrollment.contact_id,
      nodeId,
      status,
      now,
      now,
      path,
    );
    return id;
  }

  private createEnrollment(
    automation: AutomationRow,
    version: VersionInfo,
    contactId: string,
    source: EnrollmentRow['source'],
    entryNodeId: string | null,
  ): EnrollmentRow {
    const id = this.ports.newId();
    const now = this.now();
    this.db.run(
      `INSERT INTO eng_enrollments (id, automation_id, version_id, contact_id, status, source, entry_node_id, started_at, updated_at)
       VALUES (?, ?, ?, ?, 'active', ?, ?, ?, ?)`,
      id,
      automation.id,
      version.id,
      contactId,
      source,
      entryNodeId,
      now,
      now,
    );
    const row = getEnrollmentRow(this.db, id);
    if (row === undefined) throw new CrmError('internal_error', 'enrollment missing after insert');
    return row;
  }

  private cancelTokens(ids: readonly string[]): void {
    for (const chunk of chunks(ids)) {
      this.db.run(
        `UPDATE eng_tokens SET status = 'cancelled', updated_at = ? WHERE id IN (${placeholders(chunk.length)})`,
        this.now(),
        ...chunk,
      );
      // A token's journal keys use the "token:" prefix (ending before "token;" in SQLite).
      // Drop completed responses and invalidate active claims before a late write can restore them.
      this.db.run(
        `UPDATE eng_http_calls SET claim='',sealed_response=NULL,state=CASE WHEN state='sending' THEN 'unknown' ELSE state END
         WHERE execution_key IN (
           SELECT c.execution_key FROM eng_tokens t JOIN eng_http_calls c
             ON c.execution_key >= t.id||':' AND c.execution_key < t.id||';'
           WHERE t.id IN (${placeholders(chunk.length)}))`,
        ...chunk,
      );
      deleteTokenJobs(this.db, chunk);
    }
  }

  /** Completes an enrollment once no live position is left. */
  private checkEnrollment(enrollmentId: string): void {
    const enrollment = getEnrollmentRow(this.db, enrollmentId);
    if (enrollment?.status !== 'active') return;
    const live = first(
      this.db,
      `SELECT 1 AS x FROM eng_tokens WHERE enrollment_id = ? AND status IN ${LIVE_SQL}`,
      enrollmentId,
    );
    if (live !== undefined) return;
    const failed = first(
      this.db,
      `SELECT 1 AS x FROM eng_tokens WHERE enrollment_id = ? AND status = 'failed'`,
      enrollmentId,
    );
    const status = failed === undefined ? 'completed' : 'failed';
    const now = this.now();
    this.db.run(
      `UPDATE eng_enrollments SET status = ?, ended_at = ?, updated_at = ? WHERE id = ?`,
      status,
      now,
      now,
      enrollmentId,
    );
    this.db.run(
      "UPDATE eng_http_calls SET sealed_response=NULL,claim='',state=CASE WHEN state='sending' THEN 'unknown' ELSE state END WHERE enrollment_id=?",
      enrollmentId,
    );
    this.log(
      enrollment,
      'completed',
      null,
      null,
      status === 'completed' ? 'automation completed' : 'automation ended with errors',
      {},
    );
  }

  private endEnrollment(
    enrollmentId: string,
    status: 'removed' | 'completed',
    message: string,
  ): void {
    const enrollment = getEnrollmentRow(this.db, enrollmentId);
    if (enrollment?.status !== 'active') return;
    const live = this.db.all<{ id: string }>(
      `SELECT id FROM eng_tokens WHERE enrollment_id = ? AND status IN ${LIVE_SQL}`,
      enrollmentId,
    );
    this.cancelTokens(live.map((t) => t.id));
    const now = this.now();
    this.db.run(
      `UPDATE eng_enrollments SET status = ?, ended_at = ?, updated_at = ? WHERE id = ?`,
      status,
      now,
      now,
      enrollmentId,
    );
    this.db.run(
      "UPDATE eng_http_calls SET sealed_response=NULL,claim='',state=CASE WHEN state='sending' THEN 'unknown' ELSE state END WHERE enrollment_id=?",
      enrollmentId,
    );
    this.log(enrollment, status === 'removed' ? 'removed' : 'completed', null, null, message, {});
  }

  private removeEverywhere(contactId: string, message: string): void {
    this.db.run('DELETE FROM eng_http_calls WHERE contact_id=?', contactId);
    for (const e of this.db.all<{ id: string }>(
      `SELECT id FROM eng_enrollments WHERE contact_id = ? AND status = 'active'`,
      contactId,
    )) {
      this.endEnrollment(e.id, 'removed', message);
    }
  }

  // ======================================================= StepHost (sync)

  legacyRoundRobinCursor(key: string): number {
    return Number(getMeta(this.db, key) ?? '0');
  }

  addToSequence(
    contactId: string,
    automationId: string,
    nodeId: string,
    parentStep: string | null = null,
  ): string {
    return this.db.transaction(() => {
      const automation = getAutomationRow(this.db, automationId);
      if (automation?.status !== 'active' || automation.published_version_id === null) {
        return `automation ${automationId} is not published: skipped`;
      }
      let enrollment = activeEnrollment(this.db, automationId, contactId);
      const version = this.version(enrollment?.version_id ?? automation.published_version_id);
      if (!isSequence(version.compiled.nodes.get(nodeId)))
        return `sequence ${nodeId} not found: skipped`;
      if (enrollment === undefined) {
        enrollment = this.createEnrollment(automation, version, contactId, 'sequence', nodeId);
        this.log(
          enrollment,
          'enrolled',
          nodeId,
          null,
          'added to sequence by another automation',
          {},
        );
      } else {
        const there = first(
          this.db,
          `SELECT 1 AS x FROM eng_tokens WHERE enrollment_id = ? AND node_id = ? AND status IN ${LIVE_SQL}`,
          enrollment.id,
          nodeId,
        );
        if (there !== undefined) return 'already in the sequence';
      }
      const origin =
        parentStep === null
          ? null
          : effectIdentity(
              'transfer',
              parentStep,
              this.ports.tenantId,
              automationId,
              version.id,
              contactId,
              nodeId,
            );
      this.spawn(enrollment, version, nodeId, origin);
      return `added to ${automationId}/${nodeId}`;
    });
  }

  removeFromSequence(
    contactId: string,
    automationId: string,
    nodeId: string | undefined,
    selfTokenId: string,
  ): string {
    return this.db.transaction(() => {
      const enrollment = activeEnrollment(this.db, automationId, contactId);
      if (enrollment === undefined) return 'not in the automation';
      if (nodeId === undefined) {
        const self = getTokenRow(this.db, selfTokenId);
        if (self?.enrollment_id === enrollment.id) {
          // Removing the contact from its own automation: let this step finish first.
          const others = this.db.all<{ id: string }>(
            `SELECT id FROM eng_tokens WHERE enrollment_id = ? AND id != ? AND status IN ${LIVE_SQL}`,
            enrollment.id,
            selfTokenId,
          );
          this.cancelTokens(others.map((t) => t.id));
          this.db.run(
            `UPDATE eng_tokens SET status = 'cancelled', updated_at = ? WHERE id = ?`,
            this.now(),
            selfTokenId,
          );
        }
        this.endEnrollment(enrollment.id, 'removed', 'removed by an automation step');
        return `removed from ${automationId}`;
      }
      const tokens = this.db.all<{ id: string }>(
        `SELECT id FROM eng_tokens WHERE enrollment_id = ? AND node_id = ? AND id != ? AND status IN ${LIVE_SQL}`,
        enrollment.id,
        nodeId,
        selfTokenId,
      );
      this.cancelTokens(tokens.map((t) => t.id));
      this.checkEnrollment(enrollment.id);
      return `removed from ${automationId}/${nodeId}`;
    });
  }

  // ============================================================ scheduler

  /** Points the DO alarm at the earliest job (the job table is the min-heap). */
  async arm(): Promise<void> {
    const at = earliestJob(this.db);
    const target = at === null ? null : Math.max(at, this.now());
    if (target === this.armedAt) return;
    this.armedAt = target;
    await this.ports.alarm.set(target);
  }

  /** Alarm handler: runs every due job, re-arms. Loops while work keeps becoming due now. */
  async runDue(maxRounds = 10): Promise<number> {
    this.armedAt = undefined;
    let processed = 0;
    for (let round = 0; round < maxRounds; round += 1) {
      const now = this.now();
      const jobs = this.db.all<JobRow>(
        `SELECT * FROM eng_jobs WHERE due_at <= ? ORDER BY due_at, id LIMIT ?`,
        now,
        JOBS_PER_ROUND,
      );
      if (jobs.length === 0) break;
      const tokens: string[] = [];
      for (const job of jobs) {
        if (job.kind === 'token') {
          tokens.push(job.ref);
          continue;
        }
        deleteJob(this.db, job.kind, job.ref);
        try {
          if (job.kind === 'poll') {
            await this.drainOutbox();
            if (this.activeAutomations().length > 0) {
              scheduleNoLaterThan(
                this.db,
                this.ports.newId(),
                'poll',
                '',
                this.now() + POLL_INTERVAL_MS,
              );
            }
          } else if (job.kind === 'anniversary') {
            await this.anniversaryScan();
          } else if (job.kind === 'lesson_audience') {
            await this.lessonAudienceRun(job.ref);
          } else if (job.kind === 'prune') {
            const at = this.now();
            const moreLogs = pruneEngineTables(this.db, at);
            const moreReceipts = await this.pruneCrmReceipts(at);
            scheduleNoLaterThan(
              this.db,
              this.ports.newId(),
              'prune',
              '',
              moreLogs || moreReceipts ? at + 60_000 : at + 24 * 60 * 60_000,
            );
          }
        } catch (error) {
          console.error(`[engine] ${job.kind} job failed: ${describe(error)}`);
          scheduleNoLaterThan(this.db, this.ports.newId(), job.kind, job.ref, this.now() + 30_000);
        }
      }
      for (let i = 0; i < tokens.length; i += CONCURRENCY) {
        await Promise.all(tokens.slice(i, i + CONCURRENCY).map((id) => this.runToken(id)));
      }
      processed += jobs.length;
    }
    await this.arm();
    return processed;
  }

  private async pruneCrmReceipts(now: number): Promise<boolean> {
    const hold = await crmCall(this.ports.crm, 'workspace.outboundHold.status', {});
    if (hold.restoring !== undefined) return true;
    const cursor = 'crm_receipt_prune_cursor';
    const keys = await crmCall(this.ports.crm, 'automation.onceReceipts', {
      after: getMeta(this.db, cursor) ?? '',
      before: now - 24 * 60 * 60_000,
    });
    const expired = keys.filter((key) => {
      const match = /^eng:([^:]+):(\d+)(?::.*)?$/.exec(key);
      if (match === null) return false;
      const token = getTokenRow(this.db, match[1]!);
      return (
        token === undefined ||
        token.step_index > Number(match[2]) ||
        ['done', 'cancelled', 'failed'].includes(token.status)
      );
    });
    if (expired.length > 0) {
      const pruned = await crmCall(this.ports.crm, 'automation.pruneOnceReceipts', {
        keys: expired,
        generation: hold.generation,
      });
      if (!pruned) return true;
    }
    const last = keys.at(-1);
    setMeta(this.db, cursor, last ?? '');
    return last !== undefined;
  }

  /** Re-checks every email step paused by the quota guard right away. */
  async resumePaused(): Promise<number> {
    const paused = this.db.all<{ id: string }>(`SELECT id FROM eng_tokens WHERE status = 'paused'`);
    const now = this.now();
    for (const t of paused) setJob(this.db, this.ports.newId(), 'token', t.id, now);
    await this.arm();
    return paused.length;
  }

  private ensurePeriodicJobs(): void {
    const now = this.now();
    scheduleNoLaterThan(this.db, this.ports.newId(), 'poll', '', now);
    scheduleNoLaterThan(this.db, this.ports.newId(), 'prune', '', now + 24 * 60 * 60_000);
    const hasAnniversary = this.activeAutomations().some((a) => {
      const v = a.published_version_id === null ? null : this.versionOrNull(a.published_version_id);
      return (v?.compiled.goalsByEvent.get('automation.date_anniversary') ?? []).length > 0;
    });
    if (hasAnniversary) scheduleNoLaterThan(this.db, this.ports.newId(), 'anniversary', '', now);
  }

  private async approvedOutboundGeneration(): Promise<number | null> {
    try {
      const result = await this.ports.crm.call('workspace.outboundHold.status', {});
      if (!result.ok || result.value === null || typeof result.value !== 'object') return null;
      const { generation, held } = result.value as { generation?: unknown; held?: unknown };
      return held === false &&
        typeof generation === 'number' &&
        Number.isSafeInteger(generation) &&
        generation >= 0
        ? generation
        : null;
    } catch {
      return null;
    }
  }

  private deferOutboundToken(token: TokenRow): void {
    const tokenId = token.id;
    this.db.transaction(() => {
      if (!this.ownsLease(token)) return;
      const now = this.now();
      this.db.run(
        `UPDATE eng_tokens SET status = 'scheduled', updated_at = ? WHERE id = ?`,
        now,
        tokenId,
      );
      setJob(this.db, this.ports.newId(), 'token', tokenId, now + OUTBOUND_HOLD_RECHECK_MS);
    });
  }

  /**
   * Hourly scan for date-anniversary goals: once the local time of the goal is
   * reached, every contact whose date field (shifted by the offset) is today
   * achieves it. The synthetic event id carries the date, so it fires once a day.
   */
  async anniversaryScan(): Promise<number> {
    const now = this.now();
    const due = dueAnniversaryGoals(
      this.activeAutomations().flatMap((a) =>
        a.published_version_id === null
          ? []
          : [{ automationId: a.id, version: this.version(a.published_version_id) }],
      ),
      now,
      this.tenantTimeZone(),
    );
    const generation = due.length === 0 ? undefined : await this.approvedOutboundGeneration();
    const contactIds =
      generation === null
        ? []
        : await mapLimited(due, ANNIVERSARY_LOOKUP_CONCURRENCY, (goal) =>
            crmCall(this.ports.crm, 'automation.contactIdsByMonthDay', goal.lookup),
          );
    const candidates = due.flatMap((goal, index) =>
      (contactIds[index] ?? []).map((contactId) => ({
        id: `anniv:${goal.automationId}:${goal.nodeId}:${goal.triggerIndex}:${contactId}:${goal.today}`,
        type: 'automation.date_anniversary',
        occurredAt: toIso(now),
        payload: { contactId, automationId: goal.automationId, nodeId: goal.nodeId },
      })),
    );
    const projections = await mapLimited(
      candidates,
      ANNIVERSARY_LOOKUP_CONCURRENCY,
      async (event) => this.sealEvent(event),
    );
    if (
      generation === null ||
      (generation !== undefined && (await this.approvedOutboundGeneration()) !== generation)
    ) {
      scheduleNoLaterThan(
        this.db,
        this.ports.newId(),
        'anniversary',
        '',
        this.now() + OUTBOUND_HOLD_RECHECK_MS,
      );
      return 0;
    }
    let fired = 0;
    this.db.transaction(() => {
      candidates.forEach((event, index) => {
        fired += this.handleEvent(event, false, projections[index] ?? null).matched.length;
      });
    });
    const next = Math.floor(now / 3_600_000) * 3_600_000 + 3_600_000;
    if (this.activeAutomations().length > 0) {
      scheduleNoLaterThan(this.db, this.ports.newId(), 'anniversary', '', next);
    }
    return fired;
  }

  /**
   * One run of a `lesson_audience` job: up to LESSON_AUDIENCE_PAGES_PER_RUN
   * pages of the contacts who can see the lesson (keyset on the contact id),
   * each contact with its own `course.lesson_published` event. The event id
   * carries the publication, so a contact achieves the goals once per
   * publication, and every automation sees the same event. The cursor moves in
   * the transaction of its page; the job holds a lease while it runs, so a run
   * cut short resumes from the cursor. Waits while outbound work is on hold,
   * like the anniversary scan, and stops when no automation listens anymore.
   */
  async lessonAudienceRun(ref: string): Promise<number> {
    const key = AUDIENCE_META + ref;
    const state = audienceState(parseJson<unknown>(getMeta(this.db, key) ?? 'null', null));
    if (state === null) return 0;
    const finish = (): void => {
      deleteJob(this.db, 'lesson_audience', ref);
      this.db.run(`DELETE FROM engine_meta WHERE key = ?`, key);
    };
    if (!this.listensToLesson(state)) {
      this.db.transaction(finish);
      return 0;
    }
    setJob(this.db, this.ports.newId(), 'lesson_audience', ref, this.now() + LEASE_MS);
    const generation = await this.approvedOutboundGeneration();
    let held = generation === null;
    let fired = 0;
    let after = state.after;
    for (let page = 0; !held && page < LESSON_AUDIENCE_PAGES_PER_RUN; page += 1) {
      // The publication too: a round of a withdrawn one ends even if the lesson is published again.
      const { contactIds, next } = await crmCall(this.ports.crm, 'courses.lessonAudience', {
        lessonId: state.lessonId,
        after,
        limit: LESSON_AUDIENCE_PAGE,
        publishedAt: state.publishedAt,
      });
      const occurredAt = toIso(this.now());
      const events = contactIds.map((contactId) => ({
        id: `lesson_published:${state.lessonId}:${state.publishedAt}:${contactId}`,
        type: 'course.lesson_published',
        occurredAt,
        payload: {
          contactId,
          courseId: state.courseId,
          moduleId: state.moduleId,
          lessonId: state.lessonId,
          publishedAt: state.publishedAt,
        },
      }));
      const projections = await mapLimited(events, ANNIVERSARY_LOOKUP_CONCURRENCY, async (event) =>
        this.sealEvent(event),
      );
      held = (await this.approvedOutboundGeneration()) !== generation;
      if (held) break;
      this.db.transaction(() => {
        events.forEach((event, index) => {
          fired += this.handleEvent(event, false, projections[index] ?? null).matched.length;
        });
        if (next === null) finish();
        else setMeta(this.db, key, JSON.stringify({ ...state, after: next }));
      });
      if (next === null) return fired;
      after = next;
    }
    const wait = held ? OUTBOUND_HOLD_RECHECK_MS : LESSON_AUDIENCE_PAUSE_MS;
    setJob(this.db, this.ports.newId(), 'lesson_audience', ref, this.now() + wait);
    return fired;
  }

  // ================================================================ runner

  /** Leases a due token and advances it as far as it can go now. */
  async runToken(tokenId: string): Promise<void> {
    const leased = this.db.transaction((): TokenRow | null => {
      const token = getTokenRow(this.db, tokenId);
      const now = this.now();
      if (token === undefined || !['scheduled', 'paused', 'running'].includes(token.status)) {
        deleteJob(this.db, 'token', tokenId);
        return null;
      }
      const automation = getAutomationRow(this.db, token.automation_id);
      if (automation?.status !== 'active') {
        this.db.run(
          `UPDATE eng_tokens SET status = 'suspended', updated_at = ? WHERE id = ?`,
          now,
          tokenId,
        );
        deleteJob(this.db, 'token', tokenId);
        return null;
      }
      const job = first<{ due_at: number }>(
        this.db,
        `SELECT due_at FROM eng_jobs WHERE kind = 'token' AND ref = ?`,
        tokenId,
      );
      if (job === undefined || job.due_at > now) return null;
      setJob(this.db, this.ports.newId(), 'token', tokenId, now + LEASE_MS);
      this.db.run(
        `UPDATE eng_tokens SET status = 'running', lease_generation=lease_generation+1, updated_at = ? WHERE id = ?`,
        now,
        tokenId,
      );
      return { ...token, status: 'running', lease_generation: token.lease_generation + 1 };
    });
    if (leased === null) return;
    try {
      await this.advance(leased);
    } catch (error) {
      // Unexpected error outside a step: retry the whole token later.
      this.db.transaction(() =>
        this.fail(leased, null, error instanceof Error ? error.message : String(error), false),
      );
    }
  }

  private ownsLease(token: TokenRow): boolean {
    const row = getTokenRow(this.db, token.id);
    return (
      row?.status === 'running' &&
      row.lease_generation === token.lease_generation &&
      row.step_index === token.step_index
    );
  }

  private snapshotReusable(
    token: TokenRow,
    previous: DataRecord,
    generation: number | undefined,
  ): boolean {
    if (previous.generation === (generation ?? null)) return true;
    // Once a call might have reached its destination, retries must keep the original input.
    return !!first(
      this.db,
      "SELECT 1 FROM eng_http_calls WHERE execution_key=? AND state <> 'not_sent' LIMIT 1",
      token.id + ':' + token.step_index,
    );
  }

  private async dataForStep(
    token: TokenRow,
    step: Step,
    assertOutbound: () => Promise<void>,
    generation: number | undefined,
  ): Promise<{ values: DataRecord; results: DataRecord; now: number }> {
    const results = await readData(this.ports, 'branch:' + token.enrollment_id, token.context_data);
    const aad = 'execution:' + token.id + ':' + token.step_index;
    if (token.execution_data) {
      const previous = await readData(this.ports, aad, token.execution_data);
      if (this.snapshotReusable(token, previous, generation)) {
        const values = previous.values;
        if (
          typeof previous.now !== 'number' ||
          typeof values !== 'object' ||
          !values ||
          Array.isArray(values)
        )
          throw new AutomationDataError('Invalid input snapshot.');
        // Fields may have been deleted or marked sensitive while a retry was waiting.
        const fields = stepSources(step).flatMap((s) => (s.type === 'contact' ? [s.field] : []));
        if (fields.length) await selectedContactInputs(this.ports, token.contact_id, fields);
        return { values, results, now: previous.now };
      }
    }
    const now = this.now();
    const values = await resolveInputs(this.ports, token, step, results, now);
    const sealed = await sealData(
      this.ports,
      aad,
      { now, values, generation: generation ?? null },
      128 * 1024,
    );
    await assertOutbound();
    if (!this.ownsLease(token)) throw new ScheduledOutboundHold();
    this.db.run('UPDATE eng_tokens SET execution_data=? WHERE id=?', sealed, token.id);
    return { results, now, values };
  }

  private async httpBody(
    token: TokenRow,
    generation: number | undefined,
    assertOutbound: () => Promise<void>,
    make: () => Promise<string>,
  ): Promise<string> {
    const aad = 'execution:' + token.id + ':' + token.step_index;
    const sealed = getTokenRow(this.db, token.id)?.execution_data ?? null;
    const snapshot = await readData(this.ports, aad, sealed);
    if (typeof snapshot.body === 'string' && this.snapshotReusable(token, snapshot, generation))
      return snapshot.body;
    const body = await make();
    if (new TextEncoder().encode(body).length > 128 * 1024)
      throw new AutomationDataError('The HTTP request exceeds 128 KiB.');
    const data = await sealData(
      this.ports,
      aad,
      { ...snapshot, generation: generation ?? null, body },
      512 * 1024,
    );
    await assertOutbound();
    if (!this.ownsLease(token)) throw new ScheduledOutboundHold();
    this.db.run('UPDATE eng_tokens SET execution_data=? WHERE id=?', data, token.id);
    return body;
  }

  private async advance(start: TokenRow): Promise<void> {
    let token: TokenRow | undefined = start;
    for (let i = 0; i < STEPS_PER_RUN; i += 1) {
      token = getTokenRow(this.db, start.id);
      if (token?.status !== 'running' || token.lease_generation !== start.lease_generation) return;
      const enrollment = getEnrollmentRow(this.db, token.enrollment_id);
      if (enrollment?.status !== 'active') {
        this.db.transaction(() => this.cancelTokens([start.id]));
        return;
      }
      const version = this.version(token.version_id);
      const node = version.compiled.nodes.get(token.node_id);

      if (isDecision(node)) {
        const generation = await this.approvedOutboundGeneration();
        if (generation === null) {
          this.deferOutboundToken(token);
          return;
        }
        let handle = 'default';
        try {
          const results = node.branches.some((b) => b.when)
            ? await readData(this.ports, 'branch:' + token.enrollment_id, token.context_data)
            : {};
          const contactId = token.contact_id;
          for (const branch of node.branches) {
            if (
              branch.when
                ? await matchAutomationCondition(branch.when, results, (f) =>
                    this.contactMatches(contactId, f),
                  )
                : await this.contactMatches(contactId, branch.filter)
            ) {
              handle = branch.id;
              break;
            }
          }
        } catch (error) {
          if ((await this.approvedOutboundGeneration()) !== generation) {
            this.deferOutboundToken(token);
          } else {
            this.db.transaction(() =>
              this.fail(token as TokenRow, null, describe(error), isPermanent(error)),
            );
          }
          return;
        }
        if ((await this.approvedOutboundGeneration()) !== generation) {
          this.deferOutboundToken(token);
          return;
        }
        const current = token;
        this.db.transaction(() => {
          if (!this.ownsLease(current)) return;
          bumpStat(this.db, current.automation_id, node.id, null, 'completed');
          this.log(enrollment, 'decision', node.id, null, `branch ${handle}`, { branch: handle });
          this.leave(enrollment, version, node.id, handle, current);
          this.checkEnrollment(enrollment.id);
        });
        return;
      }

      if (!isSequence(node)) {
        this.db.transaction(() =>
          this.fail(
            token as TokenRow,
            null,
            `node ${token?.node_id ?? ''} missing from version`,
            true,
          ),
        );
        return;
      }

      const step = node.steps[token.step_index];
      if (step === undefined) {
        const current = token;
        this.db.transaction(() => {
          if (!this.ownsLease(current)) return;
          bumpStat(this.db, current.automation_id, node.id, null, 'completed');
          this.leave(enrollment, version, node.id, null, current);
          this.checkEnrollment(enrollment.id);
        });
        return;
      }

      const key = `${token.id}:${token.step_index}`;
      const state = parseJson<StepState>(token.step_state, {});
      const firstAttempt = token.step_state === null && token.attempts === 0;
      const alreadyDone =
        first(this.db, `SELECT 1 AS x FROM eng_step_runs WHERE key = ?`, key) !== undefined;
      let outcome: StepOutcome;
      let sealedOutput: string | undefined;
      if (alreadyDone) {
        outcome = { kind: 'done', message: 'already executed' };
      } else {
        const generation = needsOutboundGeneration(step, state)
          ? await this.approvedOutboundGeneration()
          : undefined;
        if (generation === null) {
          this.deferOutboundToken(token);
          return;
        }
        const currentStep = token;
        const assertOutbound = async (): Promise<void> => {
          if (
            (generation !== undefined &&
              (await this.approvedOutboundGeneration()) !== generation) ||
            !this.ownsLease(currentStep) ||
            getAutomationRow(this.db, currentStep.automation_id)?.status !== 'active'
          ) {
            throw new ScheduledOutboundHold();
          }
        };
        let contact: Promise<Contact> | undefined;
        const loadContact = (): Promise<Contact> => {
          contact ??= crmCall(this.ports.crm, 'contacts.get', { id: start.contact_id }).catch(
            (error: unknown) => {
              if (error instanceof CrmCallError) throw new StepFailure(error.message, true);
              throw new StepFailure(error instanceof Error ? error.message : String(error), false);
            },
          );
          return contact;
        };
        const ctx: StepContext = {
          host: this,
          ...(generation === undefined ? {} : { outboundHoldGeneration: generation }),
          assertOutbound,
          tokenId: token.id,
          enrollmentId: enrollment.id,
          automationId: token.automation_id,
          versionId: token.version_id,
          contactId: token.contact_id,
          settings: version.settings,
          node,
          step,
          key,
          ...(token.effect_path === null
            ? {}
            : {
                effectKey: effectIdentity(
                  'step',
                  token.effect_path,
                  step.id,
                  String(token.step_index),
                ),
              }),
          state,
          now: this.now(),
          contact: loadContact,
          httpBody: (make) => this.httpBody(currentStep, generation, assertOutbound, make),
          timeZone: (explicit) =>
            automationTimeZone(
              explicit,
              version.settings.time_zone ?? this.tenantTimeZone(),
              async () => (await loadContact()).time_zone,
            ),
        };
        try {
          const withData = hasExecutionData(step);
          const data = withData
            ? await this.dataForStep(currentStep, step, assertOutbound, generation)
            : undefined;
          if (data) await assertOutbound();
          outcome = await executeStep(
            data
              ? {
                  ...ctx,
                  inputData: data.values,
                  now: step.type === 'javascript' ? data.now : ctx.now,
                }
              : ctx,
          );
          if (outcome.kind === 'done' && outcome.output !== undefined) {
            if (!data) throw new AutomationDataError('Missing data context.');
            const projected = declaredOutput(outcome.output, stepOutputFields(step));
            if (projected !== undefined)
              sealedOutput = await sealData(
                this.ports,
                'branch:' + token.enrollment_id,
                { ...data.results, [step.id]: projected },
                256 * 1024,
              );
          }
          if (withData && outcome.kind === 'done') {
            // No application payload, exception or output reaches either eng_logs or eng_step_runs.
            outcome = {
              kind: 'done',
              message: step.type === 'http_request' ? outcome.message : 'Mapped step completed',
            };
            await assertOutbound();
          }
          // Timer dates and no-effect outcomes may depend on live CRM data too.
          if (generation !== undefined && (TIMER_STEPS.has(step.type) || outcome.kind !== 'done')) {
            await assertOutbound();
          }
        } catch (error) {
          if (!this.ownsLease(currentStep)) return;
          if (error instanceof AutomationPolicyHold) {
            this.holdAutomationStep(currentStep, step, error);
            return;
          }
          if (
            error instanceof ScheduledOutboundHold ||
            (generation !== undefined && (await this.approvedOutboundGeneration()) !== generation)
          ) {
            this.deferOutboundToken(token);
          } else {
            const current = token;
            this.db.transaction(() => {
              if (firstAttempt && this.ownsLease(current)) {
                bumpStat(this.db, current.automation_id, node.id, step.id, 'entered');
              }
              this.fail(
                current,
                step,
                hasExecutionData(step)
                  ? error instanceof AutomationDataError ||
                    (error instanceof StepFailure &&
                      SCRIPT_ERRORS.some((code) => code === error.message))
                    ? error.message
                    : 'Automation step failed.'
                  : describe(error),
                error instanceof AutomationDataError || isPermanent(error),
              );
            });
          }
          return;
        }
      }

      const current = token;
      const proceed = this.db.transaction(() => {
        if (firstAttempt && this.ownsLease(current)) {
          bumpStat(this.db, current.automation_id, node.id, step.id, 'entered');
        }
        return this.applyOutcome(
          current,
          enrollment,
          node.id,
          step,
          key,
          state,
          outcome,
          sealedOutput,
        );
      });
      if (!proceed) return;
    }
    // Step budget exhausted: continue in the next alarm.
    this.db.transaction(() => {
      const current = getTokenRow(this.db, start.id);
      if (current?.status !== 'running' || current.lease_generation !== start.lease_generation)
        return;
      this.db.run(
        `UPDATE eng_tokens SET status = 'scheduled', updated_at = ? WHERE id = ?`,
        this.now(),
        start.id,
      );
      setJob(this.db, this.ports.newId(), 'token', start.id, this.now());
    });
  }

  /** Persists a step outcome; returns true when the token should run its next step now. */
  private applyOutcome(
    token: TokenRow,
    enrollment: EnrollmentRow,
    nodeId: string,
    step: Step,
    key: string,
    state: StepState,
    outcome: StepOutcome,
    sealedOutput?: string,
  ): boolean {
    const now = this.now();
    // Cancelled (pulled forward, removed) while the step was in flight: the effect stays, the position does not.
    if (!this.ownsLease(token)) {
      if (outcome.kind === 'done' && getTokenRow(this.db, token.id)?.status === 'cancelled')
        this.recordRun(key, outcome);
      return false;
    }
    switch (outcome.kind) {
      case 'done':
      case 'skip': {
        this.recordRun(key, outcome);
        bumpStat(this.db, token.automation_id, nodeId, step.id, 'completed');
        if (outcome.kind === 'skip' || !TIMER_STEPS.has(step.type) || state.until !== undefined) {
          this.log(
            enrollment,
            outcome.kind === 'skip'
              ? 'step_skipped'
              : state.paused === true
                ? 'resumed'
                : 'step_done',
            nodeId,
            step.id,
            outcome.message,
            outcome.kind === 'done' ? (outcome.result ?? {}) : {},
          );
        }
        this.db.run(
          `UPDATE eng_tokens SET step_index = step_index + 1, context_data=COALESCE(?,context_data), execution_data=NULL, step_state = NULL, attempts = 0, last_error = NULL, updated_at = ? WHERE id = ?`,
          sealedOutput ?? null,
          now,
          token.id,
        );
        return true;
      }
      case 'wait': {
        const firstWait = state.until === undefined;
        this.db.run(
          `UPDATE eng_tokens SET status = 'scheduled', step_state = ?, updated_at = ? WHERE id = ?`,
          JSON.stringify({ ...state, until: outcome.until }),
          now,
          token.id,
        );
        setJob(this.db, this.ports.newId(), 'token', token.id, outcome.until);
        if (firstWait) {
          this.log(enrollment, 'step_waiting', nodeId, step.id, outcome.message, {
            until: toIso(outcome.until),
          });
        }
        return false;
      }
      case 'pause': {
        const wasPaused = state.paused === true;
        this.db.run(
          `UPDATE eng_tokens SET status = 'paused', step_state = ?, updated_at = ? WHERE id = ?`,
          JSON.stringify({ ...state, paused: true }),
          now,
          token.id,
        );
        setJob(this.db, this.ports.newId(), 'token', token.id, outcome.until);
        if (!wasPaused)
          this.log(enrollment, 'paused', nodeId, step.id, outcome.message, {
            retry_at: toIso(outcome.until),
          });
        return false;
      }
      case 'stop': {
        this.recordRun(key, outcome);
        this.log(enrollment, 'step_done', nodeId, step.id, outcome.message, {});
        this.db.run(
          `UPDATE eng_tokens SET status = 'done', step_state = NULL, updated_at = ? WHERE id = ?`,
          now,
          token.id,
        );
        deleteJob(this.db, 'token', token.id);
        this.checkEnrollment(enrollment.id);
        return false;
      }
      case 'end': {
        this.recordRun(key, outcome);
        bumpStat(this.db, token.automation_id, nodeId, step.id, 'completed');
        this.db.run(
          `UPDATE eng_tokens SET status = 'done', step_state = NULL, updated_at = ? WHERE id = ?`,
          now,
          token.id,
        );
        deleteJob(this.db, 'token', token.id);
        this.endEnrollment(enrollment.id, 'completed', outcome.message);
        return false;
      }
    }
  }

  private recordRun(key: string, outcome: StepOutcome): void {
    this.db.run(
      `INSERT OR IGNORE INTO eng_step_runs (key, result, at) VALUES (?, ?, ?)`,
      key,
      JSON.stringify(outcome),
      this.now(),
    );
  }

  private holdAutomationStep(token: TokenRow, step: Step, hold: AutomationPolicyHold): void {
    this.db.transaction(() => {
      if (!this.ownsLease(token)) return;
      const state =
        hold.reason === 'capacity'
          ? 'scheduled'
          : hold.reason === 'policy'
            ? 'policy_hold'
            : 'reconciliation';
      this.db.run(
        'UPDATE eng_tokens SET status=?, last_error=?,updated_at=? WHERE id=?',
        state,
        hold.message,
        this.now(),
        token.id,
      );
      if (state === 'scheduled')
        setJob(this.db, this.ports.newId(), 'token', token.id, this.now() + 60_000);
      else deleteJob(this.db, 'token', token.id);
      const enrollment = getEnrollmentRow(this.db, token.enrollment_id);
      if (enrollment) this.log(enrollment, 'paused', token.node_id, step.id, hold.message, {});
    });
  }
  recheckAutomationPolicy(): number {
    const rows = this.db.all<{ id: string }>(
      `SELECT t.id FROM eng_tokens t JOIN eng_automations a ON a.id=t.automation_id WHERE t.status='policy_hold' AND a.status='active'`,
    );
    for (const row of rows) this.scheduleHeld(row.id);
    return rows.length;
  }
  resumeReconciledCall(key: string): boolean {
    const [id, index] = key.split(':');
    if (!id || !/^\d+$/.test(index ?? '')) return false;
    const token = getTokenRow(this.db, id);
    if (token?.status !== 'reconciliation' || token.step_index !== Number(index)) return false;
    if (
      first(
        this.db,
        "SELECT 1 AS x FROM eng_http_calls WHERE execution_key=? AND state IN ('unknown','sending','diverged')",
        key,
      )
    )
      return false;
    this.scheduleHeld(id);
    return true;
  }
  cancelReconciledPosition(executionKey: string): boolean {
    const match = /^([^:]+):(\d+)$/.exec(executionKey);
    if (!match) return false;
    return this.db.transaction(() => {
      const token = getTokenRow(this.db, match[1]!);
      if (token?.status !== 'reconciliation' || token.step_index !== Number(match[2])) return false;
      const enrollment = getEnrollmentRow(this.db, token.enrollment_id);
      this.cancelTokens([token.id]);
      if (enrollment)
        this.log(
          enrollment,
          'cancelled',
          token.node_id,
          null,
          'Position cancelled after HTTP reconciliation.',
          {},
        );
      this.checkEnrollment(token.enrollment_id);
      return true;
    });
  }
  private scheduleHeld(tokenId: string): void {
    this.db.run(
      "UPDATE eng_tokens SET status='scheduled',last_error=NULL,updated_at=? WHERE id=?",
      this.now(),
      tokenId,
    );
    setJob(this.db, this.ports.newId(), 'token', tokenId, this.now());
  }

  /** Step failure: retry with backoff, then stop the position (or continue when configured). */
  private fail(token: TokenRow, step: Step | null, message: string, permanent: boolean): void {
    const current = getTokenRow(this.db, token.id);
    if (current === undefined || !this.ownsLease(token)) return;
    const enrollment = getEnrollmentRow(this.db, token.enrollment_id);
    if (enrollment === undefined) return;
    const now = this.now();
    const attempts = current.attempts + 1;
    if (!permanent && attempts < MAX_ATTEMPTS) {
      const retryAt = now + backoffMs(attempts);
      this.db.run(
        `UPDATE eng_tokens SET status = 'scheduled', attempts = ?, last_error = ?, updated_at = ? WHERE id = ?`,
        attempts,
        message,
        now,
        token.id,
      );
      setJob(this.db, this.ports.newId(), 'token', token.id, retryAt);
      this.log(
        enrollment,
        'step_retry',
        token.node_id,
        step?.id ?? null,
        `attempt ${attempts} failed: ${message}`,
        { retry_at: toIso(retryAt) },
      );
      return;
    }
    bumpStat(this.db, token.automation_id, token.node_id, null, 'errors');
    if (step !== null) bumpStat(this.db, token.automation_id, token.node_id, step.id, 'errors');
    this.log(enrollment, 'step_failed', token.node_id, step?.id ?? null, message, {
      attempts,
      permanent,
    });
    if (step?.continue_on_error === true) {
      this.db.run(
        `UPDATE eng_tokens SET status = 'scheduled', step_index = step_index + 1, execution_data=NULL, step_state = NULL, attempts = 0, last_error = ?, updated_at = ? WHERE id = ?`,
        message,
        now,
        token.id,
      );
      setJob(this.db, this.ports.newId(), 'token', token.id, now);
      return;
    }
    this.db.run(
      `UPDATE eng_tokens SET status = 'failed', attempts = ?, last_error = ?, updated_at = ? WHERE id = ?`,
      attempts,
      message,
      now,
      token.id,
    );
    deleteJob(this.db, 'token', token.id);
    this.checkEnrollment(enrollment.id);
  }

  /** Decision branch: the query-builder filter scoped to one contact. */
  private async contactMatches(contactId: string, filter: SearchQuery['filter']): Promise<boolean> {
    const scoped = {
      type: 'group',
      op: 'and',
      conditions: [
        { type: 'field', field: 'id', operator: 'equals', value: contactId },
        ...(filter === undefined ? [] : [filter]),
      ],
    } as const;
    const result = await crmCall(this.ports.crm, 'search.query', {
      entity: 'contact',
      filter: scoped as unknown as SearchQuery['filter'],
      columns: ['id'],
      limit: 1,
    });
    return result.data.length > 0;
  }

  // =============================================================== helpers

  tenantTimeZone(): string {
    return getMeta(this.db, 'time_zone') ?? 'UTC';
  }

  private async assertContact(contactId: string): Promise<void> {
    try {
      await crmCall(this.ports.crm, 'contacts.get', { id: contactId });
    } catch (error) {
      if (error instanceof CrmCallError) throw notFound('contact', contactId);
      throw error;
    }
  }

  private automationOrThrow(id: string): AutomationRow {
    const row = getAutomationRow(this.db, id);
    if (row === undefined) throw notFound('automation', id);
    return row;
  }

  private activeAutomations(): AutomationRow[] {
    this.activeCache ??= this.db.all<AutomationRow>(
      `SELECT * FROM eng_automations WHERE status = 'active' AND deleted_at IS NULL ORDER BY id`,
    );
    return this.activeCache;
  }

  private invalidate(): void {
    this.activeCache = null;
  }

  private version(id: string): VersionInfo {
    const info = this.versionOrNull(id);
    if (info === null) throw new CrmError('internal_error', `version ${id} missing`);
    return info;
  }

  private versionOrNull(id: string): VersionInfo | null {
    const cached = this.versions.get(id);
    if (cached !== undefined) return cached;
    const row = getVersionRow(this.db, id);
    if (row === undefined) return null;
    const graph = parseGraph(row.graph);
    const info: VersionInfo = {
      id,
      compiled: compileGraph(graph),
      eventInputs: graph.nodes.some(
        (node) =>
          node.type === 'sequence' &&
          node.steps.some((step) => stepSources(step).some((source) => source.type === 'event')),
      ),
      settings: parseSettings(row.settings),
    };
    this.versions.set(id, info);
    return info;
  }

  private log(
    enrollment: Pick<EnrollmentRow, 'automation_id' | 'contact_id'> & { id: string | null },
    kind: LogKind,
    nodeId: string | null,
    stepId: string | null,
    message: string,
    data: Record<string, unknown>,
  ): void {
    this.db.run(
      `INSERT INTO eng_logs (id, automation_id, enrollment_id, contact_id, node_id, step_id, kind, message, data, at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      this.ports.newId(),
      enrollment.automation_id,
      enrollment.id,
      enrollment.contact_id,
      nodeId,
      stepId,
      kind,
      message.slice(0, 1000),
      JSON.stringify(data),
      this.now(),
    );
  }
}

export { backoffMs, LOG_RETENTION_MS, MAX_ATTEMPTS } from './scheduler';
