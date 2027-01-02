import { conditionContactFilters } from '@amable/api-types';
import { sourceMappings } from './execution-data';
import type {
  AutomationGraph,
  FilterGroup,
  GoalTrigger,
  Step,
  UserRef,
  ValidationIssue,
} from '@amable/api-types';
import type { Permission } from '@amable/core';
import type { Context } from 'hono';
import { tenantSitesStub } from '@amable/app-edge/analytics';
import { callCrm } from '../crm/api/core';
import { chunks, placeholders } from '../crm/db/sql';
import { invalidMany } from '../crm/errors';
import { callMail } from '../email/http';
import { getTenant, type AppEnv } from '../middleware';
import { callEngine } from './api/engine-client';
import type { CrmReferenceIds, CrmReferenceKind, DecisionFilterCheck } from './crm-validation';
import { decisionFilterChecks } from './graph';

/** Includes pinned versions that still have an active enrollment. */
export function findAutomationTemplateUsage(c: Context<AppEnv>, templateId: string) {
  return callEngine(c, 'automations.templateUsage', { templateId });
}

export function findAutomationUsageForTemplates(
  c: Context<AppEnv>,
  templateIds: readonly string[],
  snippetKey?: string,
) {
  return callEngine(c, 'automations.templatesUsage', {
    templateIds,
    ...(snippetKey === undefined ? {} : { snippetKey }),
  });
}

type ReferenceKind = V2ExternalReferenceKind | CrmReferenceKind;
type V2ExternalReferenceKind = 'site' | 'user' | 'email_template';
type AddReference = (kind: ReferenceKind, id: string | undefined, field: string) => void;

const referencePermissions = {
  tag: 'contacts:read',
  form: 'forms:read',
  product: 'products:read',
  checkout: 'checkouts:read',
  pipeline: 'opportunities:read',
  sales_group: 'sales:read',
  stage: 'opportunities:read',
  event_type: 'booking:read',
  custom_field: 'contacts:read_sensitive',
  signature_template: 'esign:read',
  course: 'courses:read',
  course_lesson: 'courses:read',
  video: 'videos:read',
  video_moment: 'videos:read',
  video_cta: 'videos:read',
  site: 'analytics:read',
  user: 'contacts:read',
  email_template: 'broadcasts:read',
} as const satisfies Record<ReferenceKind, Permission>;

function addList(add: AddReference, kind: ReferenceKind, ids: string[] | undefined, field: string) {
  ids?.forEach((id, i) => add(kind, id, `${field}[${i}]`));
}

function addUser(add: AddReference, ref: UserRef | undefined, field: string) {
  if (typeof ref === 'object') add('user', ref.user_id, `${field}.user_id`);
}

function addCustom(add: AddReference, field: string, path: string) {
  if (field.startsWith('custom.')) add('custom_field', field.slice(7), path);
}

function triggerReferences(trigger: GoalTrigger, add: AddReference): void {
  switch (trigger.type) {
    case 'tag_applied':
    case 'tag_removed':
      addList(add, 'tag', trigger.tag_ids, 'tag_ids');
      break;
    case 'form_submitted':
      addList(add, 'form', trigger.form_ids, 'form_ids');
      break;
    case 'product_purchased':
      addList(add, 'product', trigger.product_ids, 'product_ids');
      break;
    case 'checkout_abandoned':
      addList(add, 'checkout', trigger.checkout_ids, 'checkout_ids');
      break;
    case 'appointment_booked':
      addList(add, 'event_type', trigger.event_type_ids, 'event_type_ids');
      break;
    case 'web_goal':
      add('site', trigger.site_id, 'site_id');
      break;
    case 'opportunity_stage_changed':
      add('pipeline', trigger.pipeline_id, 'pipeline_id');
      addList(add, 'stage', trigger.from_stage_ids, 'from_stage_ids');
      addList(add, 'stage', trigger.to_stage_ids, 'to_stage_ids');
      break;
    case 'date_anniversary':
      addCustom(add, trigger.field, 'field');
      break;
    case 'document_declined':
    case 'document_completed':
      addList(add, 'signature_template', trigger.template_ids, 'template_ids');
      break;
    case 'course_started':
    case 'course_completed':
    case 'lesson_published':
      addList(add, 'course', trigger.course_ids, 'course_ids');
      break;
    case 'lesson_completed':
      addList(add, 'course', trigger.course_ids, 'course_ids');
      addList(add, 'course_lesson', trigger.lesson_ids, 'lesson_ids');
      break;
    case 'video_played':
    case 'video_completed':
    case 'video_percent_reached':
      addList(add, 'video', trigger.video_ids, 'video_ids');
      break;
    case 'video_moment_reached':
      addList(add, 'video', trigger.video_ids, 'video_ids');
      addList(add, 'video_moment', trigger.moment_ids, 'moment_ids');
      break;
    case 'video_cta_clicked':
      addList(add, 'video', trigger.video_ids, 'video_ids');
      addList(add, 'video_cta', trigger.cta_ids, 'cta_ids');
      break;
  }
}

function stepReferences(step: Step, add: AddReference): void {
  switch (step.type) {
    case 'apply_tag':
    case 'remove_tag':
      addList(add, 'tag', step.tag_ids, 'tag_ids');
      break;
    case 'field_timer':
    case 'set_field':
      addCustom(add, step.field, 'field');
      break;
    case 'send_email':
      add('email_template', step.template_id, 'template_id');
      break;
    case 'assign_owner':
      addList(add, 'user', step.user_ids, 'user_ids');
      break;
    case 'create_task':
      addUser(add, step.assign_to, 'assign_to');
      break;
    case 'create_appointment':
      addUser(add, step.owner, 'owner');
      break;
    case 'create_opportunity':
    case 'move_opportunity_stage':
      if (step.type === 'create_opportunity') addUser(add, step.owner, 'owner');
      add('pipeline', step.pipeline_id, 'pipeline_id');
      add('stage', step.stage_id, 'stage_id');
      break;
    case 'start_sales':
      add('pipeline', step.pipeline_id, 'pipeline_id');
      add('sales_group', step.group_id, 'group_id');
      break;
    case 'create_order':
      step.items.forEach((item, i) => add('product', item.product_id, `items[${i}].product_id`));
      break;
    case 'cancel_subscription':
      addList(add, 'product', step.product_ids, 'product_ids');
      break;
  }
}

function filterReferences(group: FilterGroup, add: AddReference, path = ''): void {
  group.conditions.forEach((cond, i) => {
    const at = `${path}conditions[${i}].`;
    if (cond.type === 'group') filterReferences(cond, add, at);
    if (cond.type === 'tags') addList(add, 'tag', cond.tag_ids, `${at}tag_ids`);
    if (cond.type === 'field') addCustom(add, cond.field, `${at}field`);
  });
}

async function findUsers(c: Context<AppEnv>, ids: string[]): Promise<string[]> {
  const found: string[] = [];
  for (const batch of chunks(ids)) {
    const rows = await c.env.DB.prepare(
      `SELECT user_id AS id FROM memberships WHERE tenant_id = ? AND user_id IN (${placeholders(batch.length)})`,
    )
      .bind(getTenant(c).tenant.id, ...batch)
      .all<{ id: string }>();
    found.push(...rows.results.map(({ id }) => id));
  }
  return found;
}

async function findSites(c: Context<AppEnv>, ids: string[]): Promise<string[]> {
  if (c.env.ANALYTICS === undefined) return [];
  // Site objects can schedule background work on startup. Only consult the workspace index.
  const index = new Set(await tenantSitesStub(c.env.ANALYTICS, getTenant(c).tenant.id).indexList());
  return ids.filter((id) => index.has(id));
}

/** CRM compilation runs inside TenantDb, where the workspace field definitions live. */
export async function inspectAutomationGraph(
  c: Context<AppEnv>,
  graph: AutomationGraph,
): Promise<ValidationIssue[]> {
  const can = getTenant(c).can;
  const references = new Map<ReferenceKind, Set<string>>();
  const locations: Array<{ kind: ReferenceKind; id: string; path: string; node_id: string }> = [];
  const filters = decisionFilterChecks(graph);
  const mappedCustomFields: Array<{ key: string; path: string; node_id: string }> = [];
  for (const [i, node] of graph.nodes.entries()) {
    const at =
      (path: string): AddReference =>
      (kind, id, field) => {
        if (id === undefined || !can(referencePermissions[kind])) return;
        const ids = references.get(kind) ?? new Set<string>();
        ids.add(id);
        references.set(kind, ids);
        locations.push({ kind, id, path: `nodes[${i}].${path}.${field}`, node_id: node.id });
      };
    if (node.type === 'goal')
      node.triggers.forEach((trigger, j) => triggerReferences(trigger, at(`triggers[${j}]`)));
    if (node.type === 'sequence')
      node.steps.forEach((step, j) => {
        stepReferences(step, at(`steps[${j}]`));
        for (const [key, src] of Object.entries(sourceMappings(step))) {
          if (src.type === 'contact' && src.field.startsWith('custom.'))
            mappedCustomFields.push({
              key: src.field.slice(7),
              path: `nodes[${i}].steps[${j}].${step.type === 'set_field' ? 'value_from' : 'inputs.' + key}`,
              node_id: node.id,
            });
        }
      });
    if (node.type === 'decision')
      node.branches.forEach(({ filter, when }, j) => {
        const path = `branches[${j}].filter`;
        for (const f of when ? conditionContactFilters(when) : [filter])
          filterReferences(f, at(path));
      });
  }
  const crmReferences: CrmReferenceIds = {};
  const external: Array<Promise<[ReferenceKind, string[]]>> = [];
  for (const [kind, ids] of references) {
    const keys = [...ids];
    switch (kind) {
      case 'user':
        external.push(findUsers(c, keys).then((found) => [kind, found]));
        break;
      case 'email_template':
        external.push(
          callMail(c, 'templates.existing', { ids: keys }).then((found) => [kind, found]),
        );
        break;
      case 'site':
        external.push(findSites(c, keys).then((found) => [kind, found]));
        break;
      default:
        crmReferences[kind] = keys;
    }
  }
  const [crm, other] = await Promise.all([
    filters.length === 0 &&
    mappedCustomFields.length === 0 &&
    Object.keys(crmReferences).length === 0
      ? { found: {}, filterIssues: [] }
      : callCrm(c, 'automation.validationData', {
          filters,
          references: crmReferences,
          mappedCustomFields,
        }),
    Promise.all(external),
  ]);
  const found = new Map<ReferenceKind, Set<string>>();
  for (const [kind, ids] of [
    ...(Object.entries(crm.found) as Array<[CrmReferenceKind, string[]]>),
    ...other,
  ]) {
    found.set(kind, new Set(ids));
  }
  const warnings: ValidationIssue[] = locations
    .filter(({ kind, id }) => !found.get(kind)?.has(id))
    .map(({ kind, id, path, node_id }) => ({
      severity: 'warning',
      code: 'unknown_reference',
      message: `${kind} ${id} does not exist in this workspace`,
      path,
      node_id,
    }));
  return [...crm.filterIssues, ...warnings];
}

/** Pinned graphs are immutable, but their filters still run with the Engine actor after reactivation. */
export async function assertPublicationFilters(
  c: Context<AppEnv>,
  filters: readonly DecisionFilterCheck[],
): Promise<void> {
  for (const batch of chunks(filters)) {
    const checked = await callCrm(c, 'automation.validationData', {
      filters: batch,
      references: {},
    });
    if (checked.filterIssues.length > 0) {
      if (!getTenant(c).can('contacts:read_sensitive')) {
        throw invalidMany([
          {
            path: 'published_versions',
            message: 'Unknown or unavailable contact filter field.',
          },
        ]);
      }
      throw invalidMany(checked.filterIssues.map(({ path, message }) => ({ path, message })));
    }
  }
}
