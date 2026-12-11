import type { validateFormResultSchema, validateFormSchema } from '@amable/api-types';
import {
  collectsValue,
  formDefinitionSchema,
  validateSubmission,
  visibleFieldKeys,
  readableDefinition,
  type FormDefinition,
} from '@amable/forms';
import type { z } from 'zod';
import type { CrmContext } from '../crm/context';
import { loadFieldDefs } from '../crm/custom-fields/repo';
import { maskValue } from '../crm/custom-fields/validate';
import { CrmError, type ErrorDetail } from '../crm/errors';
import { parseJson } from '../crm/util';
import {
  assertCrmRefs,
  assertSafeMappings,
  classifySubmissionFields,
  getFormRow,
  unsafeMappings,
} from './forms';
import { previewContactMapping } from './mapping';

type ValidationInput = z.infer<typeof validateFormSchema>;
type ValidationResult = z.infer<typeof validateFormResultSchema>;

function strippedKeys(
  input: unknown,
  normalized: unknown,
  path: string,
  warnings: ErrorDetail[],
): void {
  if (
    input === null ||
    typeof input !== 'object' ||
    normalized === null ||
    typeof normalized !== 'object'
  )
    return;
  for (const [key, value] of Object.entries(input)) {
    const childPath = `${path}.${key}`;
    if (!Object.hasOwn(normalized, key))
      warnings.push({ path: childPath, message: 'Unknown key ignored' });
    else strippedKeys(value, (normalized as Record<string, unknown>)[key], childPath, warnings);
  }
}

function definitionWarnings(
  ctx: CrmContext,
  definition: FormDefinition,
  input: unknown,
): ErrorDetail[] {
  const warnings: ErrorDetail[] = [];
  const warn = (path: string, message: string) =>
    warnings.push({ path: `definition.${path}`, message });
  strippedKeys(input, definition, 'definition', warnings);
  if (
    typeof input === 'object' &&
    input !== null &&
    Object.hasOwn(input, 'fields') &&
    ['settings', 'style', 'crm'].some((key) => !Object.hasOwn(input, key))
  ) {
    warn(
      'fields',
      'Include fields, settings, style and crm before replacing an existing definition. Omitted sections use defaults.',
    );
  }
  const { fields, settings, crm } = definition;
  if (settings.success_mode === 'redirect' && settings.redirect_url === '')
    warn(
      'settings.redirect_url',
      'Redirect has no destination; the widget shows a message instead.',
    );
  const byKey = new Map(fields.map((field) => [field.key, field]));
  settings.redirect_rules.forEach((rule, index) => {
    const path = `settings.redirect_rules.${index}`;
    if (settings.success_mode !== 'redirect')
      warn(path, 'Redirect rules apply only when success_mode is redirect.');
    if (rule.when.length === 0) warn(`${path}.when`, 'A rule without conditions is ignored.');
    if (rule.url === '') warn(`${path}.url`, 'A rule without a URL is ignored.');
    if (rule.when.some(({ field_key }) => !collectsValue(byKey.get(field_key)!.kind)))
      warn(`${path}.when`, 'Display fields never provide a value to conditions.');
  });
  if (
    crm.create_contacts &&
    !fields.some(({ map_to }) => map_to === 'email' || map_to === 'phone')
  ) {
    warn('crm.create_contacts', 'Map an email or phone field to create or match a contact.');
  }

  const custom = new Set(loadFieldDefs(ctx, 'contact').map((field) => `custom.${field.key}`));
  const visiting = new Set<string>();
  const visited = new Set<string>();
  function cyclic(key: string): boolean {
    if (visiting.has(key)) return true;
    if (visited.has(key)) return false;
    visiting.add(key);
    const found = byKey.get(key)?.visible_if.some(({ field_key }) => cyclic(field_key)) ?? false;
    visiting.delete(key);
    visited.add(key);
    return found;
  }

  fields.forEach((field, index) => {
    const path = `fields.${index}`;
    if (field.kind === 'date' && (field.min !== undefined || field.max !== undefined))
      warn(path, 'Numeric min and max do not constrain dates.');
    if ((field.kind === 'checkbox' || field.kind === 'consent') && field.default_value !== '')
      warn(`${path}.default_value`, 'Checkbox and consent defaults are ignored.');
    if (field.kind === 'checkbox' && field.link_url !== '')
      warn(
        `${path}.link_url`,
        'The widget shows this link, but the checkbox editor only exposes links on consent fields.',
      );
    if ((field.kind === 'heading' || field.kind === 'html') && field.width === 'half')
      warn(`${path}.width`, 'A display field does not use half width.');
    if (field.marketing && field.kind !== 'consent')
      warn(`${path}.marketing`, 'Marketing opt-in applies only to consent.');
    if (field.required && field.kind === 'hidden')
      warn(`${path}.required`, 'Hidden fields ignore required.');
    if (field.map_to?.startsWith('custom.') && !custom.has(field.map_to))
      warn(`${path}.map_to`, 'The mapped contact custom field does not exist.');
    if (field.kind === 'page_break' && field.visible_if.length > 0)
      warn(`${path}.visible_if`, 'Conditional rules do not remove a form step.');
    if (field.visible_if.some(({ field_key }) => !collectsValue(byKey.get(field_key)!.kind)))
      warn(`${path}.visible_if`, 'Display fields never provide a value to conditions.');
    if (cyclic(field.key))
      warn(
        `${path}.visible_if`,
        'A cycle in field visibility makes the result depend on the evaluation order.',
      );
  });
  return warnings;
}

export function validateFormDefinition(ctx: CrmContext, input: ValidationInput): ValidationResult {
  const raw =
    'form_id' in input
      ? readableDefinition(parseJson<unknown>(getFormRow(ctx, input.form_id).definition, null))
      : input.definition;
  const parsed = formDefinitionSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      valid: false,
      errors: parsed.error.issues.map(({ path, message }) => ({
        path: ['definition', ...path].join('.'),
        message,
      })),
      warnings: [],
      normalized: null,
    };
  }
  const definition = parsed.data;
  const errors: ErrorDetail[] = [];
  for (const validate of [
    () => assertCrmRefs(ctx, definition),
    () => assertSafeMappings(ctx, definition.fields),
  ]) {
    try {
      validate();
    } catch (error) {
      if (!(error instanceof CrmError) || error.details === undefined) throw error;
      errors.push(...error.details);
    }
  }
  const warnings = definitionWarnings(ctx, definition, raw);
  let sample: ValidationResult['sample'];
  if (input.sample_values !== undefined) {
    const result = validateSubmission(definition, input.sample_values);
    const visibleFields = [...visibleFieldKeys(definition.fields, input.sample_values)];
    if (!result.ok) {
      sample = {
        visible_fields: visibleFields,
        field_errors: result.errors,
        contact: null,
        warnings: [],
      };
    } else {
      const { ordinary, sensitive } = classifySubmissionFields(ctx, definition.fields);
      const preview = previewContactMapping(
        ctx,
        definition,
        result.values,
        unsafeMappings(ctx, definition.fields, ordinary),
        ordinary,
      );
      if (!ctx.actor.canReadSensitive && preview.contact?.custom_fields !== undefined) {
        const sensitiveFields = new Set(sensitive);
        for (const field of definition.fields) {
          if (!sensitiveFields.has(field.key) || !field.map_to?.startsWith('custom.')) continue;
          const key = field.map_to.slice('custom.'.length);
          const value = preview.contact.custom_fields[key];
          if (value !== undefined) preview.contact.custom_fields[key] = maskValue(value);
        }
      }
      sample = { visible_fields: visibleFields, field_errors: {}, ...preview };
    }
  }
  return {
    valid: errors.length === 0,
    errors,
    warnings,
    normalized: definition,
    ...(sample === undefined ? {} : { sample }),
  };
}
