import type { WidgetStrings } from '@amable/forms/strings';
import { visibleFieldKeys } from '@amable/forms/validate';
import { FieldRow } from '@amable/forms/widget/fields';
import type { PublicCheckoutConfig } from '../public';
import { withoutEmptyHeadings } from '../rules';
import type { CheckoutStrings } from '../strings';
import { fill } from './format';

/** The same group of fields once per person, in the order of `participantSlots`. */
export function Participants({
  config,
  slots,
  people,
  errors,
  onChange,
  strings,
  fieldStrings,
}: {
  config: PublicCheckoutConfig;
  /** Option of every person. */
  slots: readonly string[];
  people: ReadonlyArray<Record<string, unknown>>;
  /** Keyed `participants.<index>.<field key>`, as the server answers. */
  errors: Record<string, string>;
  onChange: (index: number, key: string, value: unknown) => void;
  strings: CheckoutStrings;
  fieldStrings: WidgetStrings;
}) {
  const { fields, title } = config.participants;
  if (slots.length === 0 || fields.length === 0) return null;
  const several = new Set(slots).size > 1;
  return (
    <section class="ac-section">
      <div class="ac-section-title">{title || strings.participantsTitle}</div>
      {slots.map((itemId, i) => {
        const values = people[i] ?? {};
        const visible = withoutEmptyHeadings(fields, visibleFieldKeys(fields, values));
        const option = several ? config.items.find((item) => item.id === itemId)?.name : undefined;
        return (
          <fieldset class="ac-person" key={i}>
            <legend>
              {fill(strings.participantNumber, { n: i + 1 })}
              {option === undefined ? null : <span class="ac-muted"> · {option}</span>}
            </legend>
            <div class="af-form">
              {fields.map((field) =>
                visible.has(field.key) ? (
                  <FieldRow
                    key={field.id}
                    // Ids and radio groups must differ from person to person.
                    field={{
                      ...field,
                      id: `${field.id}-${String(i)}`,
                      key: `${field.key}-${String(i)}`,
                    }}
                    value={values[field.key]}
                    error={errors[`participants.${String(i)}.${field.key}`]}
                    strings={fieldStrings}
                    onChange={(value) => onChange(i, field.key, value)}
                  />
                ) : null,
              )}
            </div>
          </fieldset>
        );
      })}
    </section>
  );
}
