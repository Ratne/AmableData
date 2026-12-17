import type { Contact, ContactEmailInput, ContactPhoneInput } from '@amable/api-types/crm';
import { Badge } from '@amable/ui/ui/badge';
import { Button } from '@amable/ui/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@amable/ui/ui/dialog';
import { Input } from '@amable/ui/ui/input';
import { Label } from '@amable/ui/ui/label';
import { RadioGroup, RadioGroupItem } from '@amable/ui/ui/radio-group';
import { Tooltip, TooltipContent, TooltipTrigger } from '@amable/ui/ui/tooltip';
import { cn } from '@amable/ui';
import { Plus, Star, X } from 'lucide-react';
import { useId, useState } from 'react';
import {
  flagEmoji,
  isE164,
  normalizePhone,
  phoneDisplay,
} from '../../../../components/locale/phone-countries';
import { PhoneInput } from '../../../../components/locale/phone-input';
import { useWorkspaceCountry } from '../../../workspace/api';
import { useI18n } from '../../../../i18n';
import { InlineEdit } from '../../components/inline-field';
import { ChoiceSelect } from '../../components/inputs';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const EMAIL_STATUSES = ['deliverable', 'risky', 'unknown', 'undeliverable'] as const;
export type EmailStatus = (typeof EMAIL_STATUSES)[number];

const STATUS_KEY = /^app_[a-z0-9_]+_email_status$/;

/** Verdict on the primary email written by a verification app (`app_<id>_email_status`), if any. */
export function emailVerificationState(
  contact: Pick<Contact, 'custom_fields'>,
): EmailStatus | null {
  for (const [key, value] of Object.entries(contact.custom_fields)) {
    if (!STATUS_KEY.test(key) || typeof value !== 'string') continue;
    const status = EMAIL_STATUSES.find((s) => s === value);
    if (status !== undefined) return status;
  }
  return null;
}

const STATUS_COLOR: Record<EmailStatus, string> = {
  deliverable: 'bg-success',
  risky: 'bg-warning',
  unknown: 'bg-warning',
  undeliverable: 'bg-destructive',
};

function EmailStatusDot({ status }: { status: EmailStatus }) {
  const { t } = useI18n();
  const text = t(`crm.contact.emailStatus.${status}`);
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          role="img"
          aria-label={text}
          className={cn(
            'mr-1.5 inline-block size-2 shrink-0 rounded-full align-middle',
            STATUS_COLOR[status],
          )}
        />
      </TooltipTrigger>
      <TooltipContent>{text}</TooltipContent>
    </Tooltip>
  );
}

export type EditableList<T> = {
  readonly label: string;
  readonly items: readonly T[];
  readonly max: number;
  readonly canEdit: boolean;
  readonly onSave: (items: T[]) => Promise<unknown>;
  readonly className?: string;
};

export function EmailsEditor({
  label,
  items,
  max,
  canEdit,
  onSave,
  className,
  verification = null,
}: EditableList<ContactEmailInput> & { readonly verification?: EmailStatus | null }) {
  const { t } = useI18n();
  /** Row of the primary address being removed while the dialog asks for the new primary. */
  const [removing, setRemoving] = useState<number | null>(null);
  return (
    <InlineEdit<ContactEmailInput[]>
      label={label}
      value={[...items]}
      canEdit={canEdit}
      className={className}
      onSave={(list) => onSave(withExplicitPrimary(list, items))}
      validate={(list) =>
        list.every((item) => EMAIL_RE.test(item.email.trim())) ? null : t('crm.validation.email')
      }
      display={
        items.length === 0 ? (
          <span className="text-muted-foreground">—</span>
        ) : (
          <span className="flex flex-col">
            {items.map((item) => (
              <a key={item.email} href={`mailto:${item.email}`} className="hover:underline">
                {item.is_primary === true && verification !== null ? (
                  <EmailStatusDot status={verification} />
                ) : null}
                {item.email}
                {item.is_primary === true ? (
                  <Badge variant="outline" className="ml-2 text-[10px]">
                    {t('crm.contact.primary')}
                  </Badge>
                ) : null}
                {item.label ? (
                  <span className="ml-1 text-xs text-muted-foreground">
                    {t(`crm.emailLabel.${item.label}`)}
                  </span>
                ) : null}
              </a>
            ))}
          </span>
        )
      }
      editor={(draft, setDraft) => (
        <div className="grid gap-1.5">
          {draft.map((item, index) => (
            <div key={index} className="flex items-center gap-1.5">
              <Input
                type="email"
                value={item.email}
                aria-label={`${label} ${String(index + 1)}`}
                className="h-8"
                onChange={(e) =>
                  setDraft(draft.map((d, i) => (i === index ? { ...d, email: e.target.value } : d)))
                }
              />
              <ChoiceSelect
                value={item.label ?? ''}
                ariaLabel={t('crm.contact.label')}
                className="w-28 min-w-0"
                choices={(['work', 'personal', 'other'] as const).map((value) => ({
                  value,
                  label: t(`crm.emailLabel.${value}`),
                }))}
                onChange={(value) =>
                  setDraft(
                    draft.map((d, i) =>
                      i === index
                        ? value === ''
                          ? {
                              email: d.email,
                              ...(d.is_primary === undefined ? {} : { is_primary: d.is_primary }),
                            }
                          : { ...d, label: value as 'work' | 'personal' | 'other' }
                        : d,
                    ),
                  )
                }
              />
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="size-8"
                aria-label={t('crm.contact.makePrimary')}
                aria-pressed={item.is_primary === true}
                title={t('crm.contact.makePrimary')}
                onClick={() => setDraft(makePrimary(draft, index))}
              >
                <Star
                  className={cn('size-3.5', item.is_primary === true && 'fill-current')}
                  aria-hidden
                />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="size-8"
                aria-label={t('crm.common.remove')}
                onClick={() => {
                  const removal = removeEmail(draft, index);
                  if (removal.ask) setRemoving(index);
                  else setDraft(removal.rest);
                }}
              >
                <X className="size-3.5" aria-hidden />
              </Button>
            </div>
          ))}
          {draft.length < max ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="justify-start"
              onClick={() => setDraft([...draft, { email: '' }])}
            >
              <Plus className="size-3.5" aria-hidden /> {t('crm.contact.addEmail')}
            </Button>
          ) : null}
          {removing !== null ? (
            <NewPrimaryDialog
              rest={removeEmail(draft, removing).rest}
              onChoose={(choice) => {
                setDraft(choosePrimary(removeEmail(draft, removing).rest, choice));
                setRemoving(null);
              }}
              onCancel={() => setRemoving(null)}
            />
          ) : null}
        </div>
      )}
    />
  );
}

/**
 * Asked when the admin removes the primary address and others remain (courses
 * D4): which one becomes primary, or none. Cancel keeps the address.
 */
function NewPrimaryDialog({
  rest,
  onChoose,
  onCancel,
}: {
  readonly rest: readonly ContactEmailInput[];
  readonly onChoose: (index: number | null) => void;
  readonly onCancel: () => void;
}) {
  const { t } = useI18n();
  const id = useId();
  const [choice, setChoice] = useState<string | null>(null);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
    >
      {/* Keys stay in the dialog: Escape must not also close the inline editor behind it. */}
      <DialogContent className="sm:max-w-md" onKeyDown={(event) => event.stopPropagation()}>
        <DialogHeader>
          <DialogTitle>{t('crm.contact.newPrimary.title')}</DialogTitle>
          <DialogDescription>{t('crm.contact.newPrimary.body')}</DialogDescription>
        </DialogHeader>
        <RadioGroup
          value={choice ?? ''}
          onValueChange={setChoice}
          aria-label={t('crm.contact.newPrimary.title')}
          className="grid gap-2"
        >
          {rest.map((item, index) =>
            item.email.trim() === '' ? null : (
              <div key={index} className="flex items-center gap-2">
                <RadioGroupItem
                  id={`${id}-${String(index)}`}
                  value={String(index)}
                  className="cursor-pointer"
                />
                <Label
                  htmlFor={`${id}-${String(index)}`}
                  className="cursor-pointer font-normal break-all"
                >
                  {item.email.trim()}
                </Label>
              </div>
            ),
          )}
          <div className="flex items-center gap-2">
            <RadioGroupItem id={`${id}-none`} value="none" className="cursor-pointer" />
            <Label htmlFor={`${id}-none`} className="cursor-pointer font-normal">
              {t('crm.contact.newPrimary.none')}
            </Label>
          </div>
        </RadioGroup>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onCancel}>
            {t('common.cancel')}
          </Button>
          <Button
            type="button"
            disabled={choice === null}
            onClick={() => onChoose(choice === 'none' || choice === null ? null : Number(choice))}
          >
            {t('crm.contact.newPrimary.confirm')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function PhonesEditor({
  label,
  items,
  max,
  canEdit,
  onSave,
  className,
}: EditableList<ContactPhoneInput>) {
  const { t } = useI18n();
  const defaultCountry = useWorkspaceCountry();
  const types = ['mobile', 'work', 'home', 'fax', 'other'] as const;
  const normalized = (list: readonly ContactPhoneInput[]) =>
    list.map((item) => ({ ...item, number: normalizePhone(item.number, defaultCountry) }));
  return (
    <InlineEdit<ContactPhoneInput[]>
      label={label}
      value={[...items]}
      canEdit={canEdit}
      className={className}
      onSave={(list) => onSave(normalized(list))}
      validate={(list) =>
        normalized(list).every((item) => isE164(item.number)) ? null : t('locale.phone.invalid')
      }
      display={
        items.length === 0 ? (
          <span className="text-muted-foreground">—</span>
        ) : (
          <span className="flex flex-col">
            {items.map((item) => {
              const shown = phoneDisplay(item.number);
              return (
                <a key={item.number} href={`tel:${item.number}`} className="hover:underline">
                  {shown.country ? (
                    <span aria-hidden className="mr-1.5">
                      {flagEmoji(shown.country)}
                    </span>
                  ) : null}
                  {shown.text}
                  {item.extension ? ` ext. ${item.extension}` : ''}
                  {item.type ? (
                    <span className="ml-1 text-xs text-muted-foreground">
                      {t(`crm.phoneType.${item.type}`)}
                    </span>
                  ) : null}
                </a>
              );
            })}
          </span>
        )
      }
      editor={(draft, setDraft) => (
        <div className="grid gap-1.5">
          {draft.map((item, index) => (
            <div key={index} className="flex flex-wrap items-center gap-1.5">
              <PhoneInput
                value={item.number}
                defaultCountry={defaultCountry}
                ariaLabel={`${label} ${String(index + 1)}`}
                autoFocus={index === draft.length - 1 && item.number === ''}
                className="w-full max-w-72"
                onChange={(number) =>
                  setDraft(draft.map((d, i) => (i === index ? { ...d, number } : d)))
                }
              />
              <Input
                value={item.extension ?? ''}
                placeholder="ext."
                aria-label={t('crm.contact.extension')}
                className="h-8 w-16"
                onChange={(e) =>
                  setDraft(
                    draft.map((d, i) =>
                      i === index
                        ? e.target.value
                          ? { ...d, extension: e.target.value }
                          : { number: d.number, ...(d.type ? { type: d.type } : {}) }
                        : d,
                    ),
                  )
                }
              />
              <ChoiceSelect
                value={item.type ?? ''}
                ariaLabel={t('crm.contact.phoneType')}
                className="w-28 min-w-0"
                choices={types.map((value) => ({ value, label: t(`crm.phoneType.${value}`) }))}
                onChange={(value) =>
                  setDraft(
                    draft.map((d, i) =>
                      i === index
                        ? value === ''
                          ? { number: d.number, ...(d.extension ? { extension: d.extension } : {}) }
                          : { ...d, type: value as (typeof types)[number] }
                        : d,
                    ),
                  )
                }
              />
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="size-8"
                aria-label={t('crm.common.remove')}
                onClick={() => setDraft(draft.filter((_, i) => i !== index))}
              >
                <X className="size-3.5" aria-hidden />
              </Button>
            </div>
          ))}
          {draft.length < max ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="justify-start"
              onClick={() => setDraft([...draft, { number: '' }])}
            >
              <Plus className="size-3.5" aria-hidden /> {t('crm.contact.addPhone')}
            </Button>
          ) : null}
        </div>
      )}
    />
  );
}

/**
 * Only the primary address carries `is_primary` (true): a contact whose
 * addresses were kept secondary (a phone match) shows no primary badge, and
 * saving them unchanged does not promote any (`withExplicitPrimary` applies
 * the rule of `contactEmailSchema`).
 */
export function toEmailInputs(contact: Contact): ContactEmailInput[] {
  return contact.emails.map((e) => ({
    email: e.email,
    ...(e.label === 'work' || e.label === 'personal' || e.label === 'other'
      ? { label: e.label }
      : {}),
    ...(e.is_primary ? { is_primary: true } : {}),
  }));
}

/** The chosen address first and marked primary (an explicit choice the core always follows). */
export function makePrimary(
  list: readonly ContactEmailInput[],
  index: number,
): ContactEmailInput[] {
  const plain = ({ is_primary: _primary, ...rest }: ContactEmailInput) => rest;
  const chosen = list[index];
  if (chosen === undefined) return [...list];
  return [{ ...plain(chosen), is_primary: true }, ...list.filter((_, i) => i !== index).map(plain)];
}

/**
 * Removing the row at `index`: the rest of the list, and whether to ask which
 * address becomes primary (the removed row was the primary one and another
 * address remains). Courses D4.
 */
export function removeEmail(
  list: readonly ContactEmailInput[],
  index: number,
): { rest: ContactEmailInput[]; ask: boolean } {
  const rest = list.filter((_, i) => i !== index);
  return {
    rest,
    ask: list[index]?.is_primary === true && rest.some((e) => e.email.trim() !== ''),
  };
}

/** The answer of the dialog: that address of `rest` becomes primary, or (`null`) every address stays secondary. */
export function choosePrimary(
  rest: readonly ContactEmailInput[],
  index: number | null,
): ContactEmailInput[] {
  return index === null ? rest.map((e) => ({ ...e, is_primary: false })) : makePrimary(rest, index);
}

/**
 * The list as the editor saves it (courses D4): `is_primary` explicit on every
 * address, true at most once, so the core never picks a primary on its own.
 * Without an address marked `true` this applies the rule of the core
 * (`contactEmailSchema`): the first address not marked `false`, unless the
 * contact held it while it had no primary address (`stored` is the list the
 * editor started from).
 */
export function withExplicitPrimary(
  list: readonly ContactEmailInput[],
  stored: readonly ContactEmailInput[],
): ContactEmailInput[] {
  const key = (email: string) => email.trim().toLowerCase();
  const unproven = new Set(
    stored.some((e) => e.is_primary === true) ? [] : stored.map((e) => key(e.email)),
  );
  let lead = list.findIndex((e) => e.is_primary === true);
  if (lead === -1) {
    lead = list.findIndex((e) => e.is_primary !== false && !unproven.has(key(e.email)));
  }
  return list.map((e, i) => ({ ...e, is_primary: i === lead }));
}

export function toPhoneInputs(contact: Contact): ContactPhoneInput[] {
  const types = ['mobile', 'work', 'home', 'fax', 'other'];
  return contact.phones.map((p) => ({
    number: p.number,
    ...(p.extension ? { extension: p.extension } : {}),
    ...(p.type && types.includes(p.type) ? { type: p.type as ContactPhoneInput['type'] } : {}),
  }));
}
