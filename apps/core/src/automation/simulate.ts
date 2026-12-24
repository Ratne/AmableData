import {
  DEFAULT_HANDLE,
  emailStepSubject,
  updateContactSchema,
  type AutomationGraph,
  type AutomationSettings,
  type AutomationSimulationResult,
  type Contact,
  type FilterGroup,
  type SimulateAutomationInput,
  type Step,
} from '@amable/api-types';
import {
  type DataRecord,
  checkedOutput,
  dataPath,
  matchAutomationCondition,
} from './execution-data';
import { stepOutputFields } from './data-validation';
import { invalid } from '../crm/errors';
import { automationEffects } from './effects';
import { compileGraph, edgesFrom } from './graph';
import {
  automationTimeZone,
  delayWakeAt,
  durationMs,
  nextWindowOpening,
  nextYearly,
  parseDate,
  parseTimeOfDay,
  usesContactTimeZone,
  zonedToUtc,
} from './time';

type PathEntry = AutomationSimulationResult['path'][number];
type Stop = AutomationSimulationResult['stopped_reason'];
type Match = boolean | 'not_evaluated';

interface SimulationInput extends Pick<
  SimulateAutomationInput,
  'start_node_id' | 'branch_choices' | 'step_outputs'
> {
  graph: AutomationGraph;
  settings: AutomationSettings;
  contact: Contact;
  tenantTimeZone: string;
  now: number;
  /** Field names whose values the caller cannot read. */
  protectedDates: ReadonlySet<string>;
  match(filter: FilterGroup, score: number | undefined): Promise<Match>;
}

interface Position {
  id: number;
  nodeId: string;
  at: number;
  step: number;
  contact: ProjectedContact;
  results: DataRecord;
  unknownOutputs: ReadonlySet<string>;
  concurrentWrites: ReadonlySet<string>;
  ready?: true;
  waiting?: true;
}

interface ProjectedContact {
  score?: number;
  timeZone: Contact['time_zone'];
  modified: ReadonlySet<string>;
}

async function simulationStepTime(
  step: Step,
  at: number,
  contact: Contact,
  settings: AutomationSettings,
  tenantTimeZone: string,
): Promise<number | 'missing_date' | 'skip'> {
  const zone = (ref?: string) =>
    automationTimeZone(ref, settings.time_zone ?? tenantTimeZone, () => contact.time_zone);
  switch (step.type) {
    case 'delay':
      return delayWakeAt(at, step, zone);
    case 'wait_until': {
      const date = parseDate(step.date);
      if (date === null) return 'missing_date';
      const [hour, minute] = parseTimeOfDay(step.time);
      return zonedToUtc(date.year, date.month, date.day, hour, minute, await zone(step.time_zone));
    }
    case 'field_timer': {
      const value = step.field.startsWith('custom.')
        ? contact.custom_fields[step.field.slice(7)]
        : contact[step.field as 'birthday' | 'anniversary' | 'created_at'];
      const date = typeof value === 'string' ? parseDate(value) : null;
      if (date === null) return step.if_missing === 'stop' ? 'missing_date' : 'skip';
      const [hour, minute] = parseTimeOfDay(step.time);
      const offset =
        step.offset === undefined
          ? 0
          : (step.offset.direction === 'before' ? -1 : 1) * durationMs(step.offset);
      const timeZone = await zone(step.time_zone);
      return step.yearly === true
        ? nextYearly(date, hour, minute, offset, at, timeZone)
        : zonedToUtc(date.year, date.month, date.day, hour, minute, timeZone) + offset;
    }
    case 'send_email': {
      const window = step.window ?? settings.send_window;
      return window === undefined ? at : nextWindowOpening(at, window, await zone());
    }
    default:
      return at;
  }
}

function usesModifiedField(filter: FilterGroup, position: Position): boolean {
  return filter.conditions.some((condition) => {
    if (condition.type === 'group') return usesModifiedField(condition, position);
    const field = condition.type === 'tags' ? 'tags' : condition.field;
    return position.contact.modified.has(field) || position.concurrentWrites.has(field);
  });
}

function writtenField(step: Step): string | undefined {
  if (step.type === 'set_field') return step.field;
  if (step.type === 'apply_tag' || step.type === 'remove_tag') return 'tags';
  if (step.type === 'assign_owner') return 'owner_id';
}

function projectContact(
  current: ProjectedContact,
  step: Step,
  baselineScore: number,
): ProjectedContact {
  const field = writtenField(step);
  if (field === undefined) return current;
  const modified = new Set(current.modified).add(field);
  const projected = { ...current, modified };
  if (step.type === 'set_field') {
    const next =
      step.mode === 'increment' && typeof step.value === 'number'
        ? (current.score ?? baselineScore) + step.value
        : step.value;
    const proposed = updateContactSchema.safeParse({ [field]: next });
    if (proposed.success && field === 'score_value' && proposed.data.score_value !== undefined) {
      projected.score = proposed.data.score_value;
      modified.delete(field);
    }
    if (proposed.success && field === 'time_zone' && proposed.data.time_zone !== undefined) {
      projected.timeZone = proposed.data.time_zone;
    }
  }
  return projected;
}

function usesContactZone(step: Step, settings: AutomationSettings): boolean {
  if (step.type === 'delay') {
    return (
      step.window !== undefined ||
      (step.resume_at !== undefined && usesContactTimeZone(step.resume_at.time_zone))
    );
  }
  if (step.type === 'send_email') return (step.window ?? settings.send_window) !== undefined;
  if (step.type === 'wait_until' || step.type === 'field_timer') {
    return usesContactTimeZone(step.time_zone);
  }
  return false;
}

/** Evaluates only predictions. The sole callback reads one contact's decision filter. */
export async function simulateAutomation(
  input: SimulationInput,
): Promise<AutomationSimulationResult> {
  const compiled = compileGraph(input.graph);
  const start =
    input.start_node_id === undefined
      ? compiled.entryGoals[0]
      : compiled.nodes.get(input.start_node_id);
  if (start?.type !== 'goal' && start?.type !== 'sequence') {
    throw invalid('start_node_id', 'Choose an existing goal or sequence.');
  }
  const choices = new Map(Object.entries(input.branch_choices ?? {}));
  for (const [id, branch] of choices) {
    const decision = compiled.nodes.get(id);
    if (
      decision?.type !== 'decision' ||
      (branch !== DEFAULT_HANDLE && !decision.branches.some((candidate) => candidate.id === branch))
    ) {
      throw invalid('branch_choices.' + id, 'Choose a branch ID on this decision node or default.');
    }
  }
  const effectByStep = new Map(
    automationEffects(input.graph).map((effect) => [effect.step_id, effect.summary]),
  );
  const fixtures: DataRecord = {};
  const producers = new Map(
    input.graph.nodes.flatMap((node) =>
      node.type === 'sequence'
        ? node.steps
            .filter(
              (step) =>
                step.type === 'javascript' || (step.type === 'http_request' && step.capture),
            )
            .map((step) => [step.id, step] as const)
        : [],
    ),
  );
  for (const [id, value] of Object.entries(input.step_outputs ?? {})) {
    const producer = producers.get(id);
    if (!producer) throw invalid('step_outputs.' + id, 'Choose a step that produces outputs.');
    try {
      fixtures[id] = checkedOutput(value, stepOutputFields(producer));
    } catch {
      throw invalid('step_outputs.' + id, 'The fixture does not match the declared output.');
    }
  }
  const queue: Position[] = [
    {
      id: 1,
      nodeId: start.id,
      at: input.now,
      step: 0,
      contact: { timeZone: input.contact.time_zone, modified: new Set() },
      concurrentWrites: new Set(),
      results: {},
      unknownOutputs: new Set(),
    },
  ];
  const path: PathEntry[] = [];
  const stops = new Set<Stop>();
  const writeSets = new Map<string, ReadonlySet<string>>();
  let nextPosition = 1;
  let iterations = 0;
  let positionLimitReached = false;

  // Sibling tokens can run ahead even when their writes appear later in the prediction queue.
  function reachableWrites(startId: string): ReadonlySet<string> {
    const cached = writeSets.get(startId);
    if (cached !== undefined) return cached;
    const fields = new Set<string>();
    const visited = new Set<string>();
    const pending = [startId];
    while (pending.length > 0) {
      const id = pending.pop()!;
      if (visited.has(id)) continue;
      visited.add(id);
      const node = compiled.nodes.get(id);
      if (node?.type !== 'sequence' && node?.type !== 'decision') continue;
      if (node.type === 'sequence') {
        for (const step of node.steps) {
          if (step.type === 'end') break;
          const field = writtenField(step);
          if (field !== undefined) fields.add(field);
        }
        if (node.steps.some((step) => step.type === 'end')) continue;
      }
      const choice = choices.get(id);
      const outgoing =
        choice === undefined ? compiled.outgoing.get(id) : edgesFrom(compiled, id, choice);
      for (const edge of outgoing ?? []) pending.push(edge.target);
    }
    writeSets.set(startId, fields);
    return fields;
  }

  function follow(position: Position, branch: string | null): void {
    const edges = edgesFrom(compiled, position.nodeId, branch);
    const writes = new Map<string, number>();
    if (edges.length > 1) {
      for (const edge of edges) {
        for (const field of reachableWrites(edge.target)) {
          writes.set(field, (writes.get(field) ?? 0) + 1);
        }
      }
    }
    for (const edge of edges) {
      if (queue.length >= 200) {
        positionLimitReached = true;
        return;
      }
      const concurrentWrites = new Set(position.concurrentWrites);
      if (writes.size > 0) {
        const ownWrites = reachableWrites(edge.target);
        for (const [field, count] of writes) {
          if (count > Number(ownWrites.has(field))) concurrentWrites.add(field);
        }
      }
      queue.push({
        id: ++nextPosition,
        nodeId: edge.target,
        at: position.at,
        step: 0,
        contact: position.contact,
        results: position.results,
        unknownOutputs: position.unknownOutputs,
        concurrentWrites,
        ...(compiled.nodes.get(edge.target)?.type === 'goal' ? { waiting: true } : {}),
      });
    }
  }
  while (queue.length > 0 && path.length < 200 && iterations++ < 2_000) {
    queue.sort((a, b) => a.at - b.at);
    const cursor = queue.shift()!;
    const node = compiled.nodes.get(cursor.nodeId);
    if (node === undefined || node.type === 'note') continue;
    const entry = {
      position_id: cursor.id,
      node_id: node.id,
      at: new Date(cursor.at).toISOString(),
    };
    if (cursor.waiting === true) {
      path.push({ ...entry, action: 'Wait for goal event' });
      stops.add('waiting_for_goal');
      continue;
    }
    if (node.type === 'goal') {
      path.push({ ...entry, action: 'Start at goal' });
      follow(cursor, null);
      continue;
    }
    if (node.type === 'decision') {
      let branch = choices.get(node.id);
      let reason = 'Selected by branch_choices';
      if (branch === undefined) {
        reason = 'No branch matched';
        for (const candidate of node.branches) {
          const testContact = async (filter: FilterGroup): Promise<Match> =>
            usesModifiedField(filter, cursor)
              ? 'not_evaluated'
              : input.match(filter, cursor.contact.score);
          const match = candidate.when
            ? await matchAutomationCondition(
                candidate.when,
                cursor.results,
                testContact,
                cursor.unknownOutputs,
              )
            : await testContact(candidate.filter);
          if (match === 'not_evaluated') {
            reason = 'Filter not evaluated. Supply branch_choices for this decision.';
            break;
          }
          if (match) {
            branch = candidate.id;
            reason = 'First matching branch';
            break;
          }
        }
        if (branch === undefined && reason === 'No branch matched') branch = DEFAULT_HANDLE;
      }
      if (branch === undefined) {
        path.push({ ...entry, action: 'Decision', reason });
        stops.add('not_evaluated');
      } else {
        path.push({ ...entry, action: 'Decision', branch, reason });
        follow(cursor, branch);
      }
      continue;
    }
    const step = node.steps[cursor.step];
    if (step === undefined) {
      follow(cursor, null);
      continue;
    }
    const stepEntry = { ...entry, step_id: step.id, step_type: step.type };
    if (
      !cursor.ready &&
      cursor.concurrentWrites.has('time_zone') &&
      usesContactZone(step, input.settings)
    ) {
      path.push({
        ...stepEntry,
        action: 'Timer not evaluated',
        reason: 'A parallel position may change the contact time zone.',
      });
      stops.add('not_evaluated');
      continue;
    }
    if (
      !cursor.ready &&
      step.type === 'field_timer' &&
      (input.protectedDates.has(step.field) ||
        cursor.contact.modified.has(step.field) ||
        cursor.concurrentWrites.has(step.field))
    ) {
      path.push({
        ...stepEntry,
        action: 'Timer not evaluated',
        reason: 'Date field is unavailable in this simulation.',
      });
      stops.add('not_evaluated');
      continue;
    }
    const due = cursor.ready
      ? cursor.at
      : await simulationStepTime(
          step,
          cursor.at,
          { ...input.contact, time_zone: cursor.contact.timeZone },
          input.settings,
          input.tenantTimeZone,
        );
    if (typeof due === 'number' && due > cursor.at) {
      queue.push({ ...cursor, at: due, ready: true });
      continue;
    }
    const content =
      step.type === 'send_email'
        ? {
            ...(step.template_id !== undefined ? { template_id: step.template_id } : {}),
            ...(emailStepSubject(step) !== undefined ? { subject: emailStepSubject(step) } : {}),
          }
        : undefined;
    path.push({
      ...stepEntry,
      action: due === 'skip' ? 'Skip missing date' : (effectByStep.get(step.id) ?? step.type),
      ...(content === undefined ? {} : { content }),
    });
    if (due === 'missing_date') {
      stops.add('missing_date');
      continue;
    }
    if (step.type === 'end') {
      queue.length = 0;
      stops.delete('waiting_for_goal');
      stops.delete('missing_date');
      break;
    }
    let results = cursor.results;
    let unknownOutputs = cursor.unknownOutputs;
    if (producers.has(step.id)) {
      if (Object.hasOwn(fixtures, step.id)) results = { ...results, [step.id]: fixtures[step.id]! };
      else unknownOutputs = new Set(unknownOutputs).add(step.id);
    }
    let projected = projectContact(cursor.contact, step, input.contact.score_value);
    if (step.type === 'set_field' && step.value_from) {
      const src = step.value_from;
      const prior =
        src.type === 'output'
          ? dataPath(
              Object.hasOwn(results, src.step_id) ? results[src.step_id] : undefined,
              src.path,
            )
          : undefined;
      const val =
        src.type === 'literal'
          ? src.value
          : src.type === 'clock'
            ? new Date(cursor.at).toISOString()
            : src.type === 'output' && !unknownOutputs.has(src.step_id)
              ? prior === undefined
                ? src.fallback
                : prior
              : undefined;
      if (val === undefined || (typeof val === 'object' && val !== null))
        projected = {
          ...cursor.contact,
          modified: new Set(cursor.contact.modified).add(step.field),
        };
      else
        projected = projectContact(
          cursor.contact,
          { ...step, value: val },
          input.contact.score_value,
        );
    }
    queue.push({
      ...cursor,
      ready: undefined,
      step: cursor.step + 1,
      contact: projected,
      results,
      unknownOutputs,
    });
  }
  const stopped_reason =
    queue.length > 0 || positionLimitReached
      ? 'step_limit'
      : ((['not_evaluated', 'missing_date', 'waiting_for_goal'] as const).find((stop) =>
          stops.has(stop),
        ) ?? 'completed');
  return {
    path,
    stopped_reason,
    limitations:
      'Reads the contact and predicts the graph. Reads that depend on parallel writes are not evaluated. External outcomes, future events, and planned CRM changes other than score and time zone are not applied.',
  };
}
