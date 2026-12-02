import { catalog, type Catalog } from './catalog';

export type RiskClass =
  'read' | 'write' | 'publish' | 'outbound' | 'irreversible' | 'money' | 'admin' | 'secret';

interface RiskRule {
  readonly field: string;
  readonly is:
    'present' | 'absent' | { equals: string | number | boolean | null } | { maxItems: number };
  readonly class: RiskClass;
}

export interface RiskEntry {
  readonly class: RiskClass;
  readonly reason: string;
  readonly when?: readonly RiskRule[];
  readonly secretInput?: readonly string[];
  readonly secretOutput?: readonly string[];
}

const READ: RiskEntry = { class: 'read', reason: 'Reads workspace data.' };

export const RISK_ENTRIES: Readonly<Record<string, RiskEntry>> = {
  'publishing.patch_pages_id': {
    class: 'write',
    reason: 'A new path or host changes where an already published page is served.',
    when: [
      { field: 'path', is: 'present', class: 'publish' },
      { field: 'host', is: 'present', class: 'publish' },
    ],
  },
  'crm.post_orders': {
    class: 'irreversible',
    reason: 'Creating a final order issues an invoice and records the sale.',
    when: [{ field: 'status', is: { equals: 'draft' }, class: 'write' }],
  },
  'crm.get_automations_id_signing_secret': {
    class: 'secret',
    reason: 'The response contains the automation signing credential.',
  },
};

/** Unclassified mutations and unknown operations have no class and cannot be exposed. */
export function riskOf(operationId: string, registry: Catalog = catalog()): RiskEntry | undefined {
  const operation = registry.byId.get(operationId);
  if (operation === undefined) return undefined;
  if (Object.hasOwn(RISK_ENTRIES, operationId)) return RISK_ENTRIES[operationId];
  return operation.readOnly && operation.stepUp === false ? READ : undefined;
}

export function riskClassFor(entry: RiskEntry, body: unknown): RiskClass {
  const fields = body === undefined ? {} : body;
  if (fields === null || typeof fields !== 'object' || Array.isArray(fields)) return entry.class;
  const object = fields as Record<string, unknown>;
  const rule = entry.when?.find(({ field, is }) => {
    const present = Object.hasOwn(object, field);
    if (is === 'present') return present;
    if (is === 'absent') return !present;
    if (!present) return false;
    const value = object[field];
    if ('equals' in is) return value === is.equals;
    return Array.isArray(value) && value.length <= is.maxItems;
  });
  return rule?.class ?? entry.class;
}

function possibleRiskClasses(entry: RiskEntry): readonly RiskClass[] {
  return [entry.class, ...(entry.when ?? []).map((rule) => rule.class)];
}

/** Use conservative hints when arguments can select a more consequential class. */
export function riskAnnotations(entry: RiskEntry, idempotent: boolean) {
  const classes = possibleRiskClasses(entry);
  const readOnly = classes.every((value) => value === 'read' || value === 'secret');
  return {
    readOnlyHint: readOnly,
    destructiveHint: classes.some(
      (value) =>
        value === 'publish' || value === 'irreversible' || value === 'money' || value === 'admin',
    ),
    idempotentHint: readOnly || idempotent,
    openWorldHint: classes.some(
      (value) => value !== 'read' && value !== 'secret' && value !== 'write',
    ),
  };
}
