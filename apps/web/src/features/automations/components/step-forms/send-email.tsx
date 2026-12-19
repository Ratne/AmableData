import { emailStepSubject, type Contact } from '@amable/api-types';
import type { JSONContent } from '@amable/editor';
import { Button } from '@amable/ui/ui/button';
import { Input } from '@amable/ui/ui/input';
import { useQuery } from '@tanstack/react-query';
import { Eye, Mail } from 'lucide-react';
import { useState } from 'react';
import { useI18n } from '../../../../i18n';
import { ChoiceSelect } from '../../../crm/components/inputs';
import { useAutomationApi } from '../../api/hooks';
import { clean } from '../../lib/clean';
import { emailFromTemplate } from '../../lib/defaults';
import { SendingDomainBanner } from '../../../developers/components';
import { emailKeys, useEmailApi } from '../../../email/api';
import { EmailPreviewDialog } from '../../../email/components';
import { SenderFields } from '../../../email/sender-fields';
import { useFolderPath } from '../../../folders/api';
import { nameWithFolder } from '../../../folders/lib/tree';
import { EmailDialog } from '../email-dialog';
import { Field, ReferenceSelect, SendWindowEditor, SwitchRow } from '../form-bits';
import { DEFAULT_WINDOW, type FormProps } from './shared';

export function SendEmailForm({ step, onChange, disabled }: FormProps<'send_email'>) {
  const { t } = useI18n();
  const { slug } = useAutomationApi();
  const folderPath = useFolderPath('email_template');
  const [editing, setEditing] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [contact, setContact] = useState<Contact | null>(null);
  const source = step.template_id !== undefined ? 'template' : 'inline';
  const { api } = useEmailApi();
  const templateId = step.template_id ?? '';
  const template = useQuery({
    queryKey: emailKeys.template(slug, templateId),
    queryFn: () => api.templates.get(templateId),
    enabled: templateId !== '',
    staleTime: 30_000,
  }).data;
  // As the send does: a body wins over the template, which has its own preheader.
  const email =
    step.body === undefined
      ? { doc: template?.body, subject: emailStepSubject(step) ?? template?.subject ?? '' }
      : { doc: step.body, subject: emailStepSubject(step) ?? '', preheader: step.preheader };
  const subject = (
    <Field label={t('auto.step.subject')}>
      <Input
        value={emailStepSubject(step) ?? ''}
        placeholder={source === 'template' ? t('auto.step.templateSubject') : undefined}
        disabled={disabled}
        className="h-8"
        onChange={(e) =>
          onChange(clean({ ...step, subject: e.target.value.trim() === '' ? undefined : e.target.value }))
        }
      />
    </Field>
  );
  const preview = (
    <Button
      variant="outline"
      size="sm"
      className="justify-self-start"
      disabled={email.doc === undefined}
      onClick={() => setPreviewing(true)}
    >
      <Eye className="size-3.5" aria-hidden /> {t('email.preview.title')}
    </Button>
  );
  return (
    <div className="grid gap-3">
      <SendingDomainBanner slug={slug} compact />
      <ChoiceSelect
        value={source}
        allowEmpty={false}
        disabled={disabled}
        className="w-full"
        choices={[
          { value: 'inline', label: t('auto.step.inline') },
          { value: 'template', label: t('auto.step.template') },
        ]}
        onChange={(next) => {
          if (next === 'template') {
            onChange(emailFromTemplate(step));
          } else {
            const { template_id: _t, ...rest } = step;
            onChange({
              ...rest,
              body: rest.body ?? { type: 'doc', content: [{ type: 'paragraph' }] },
            });
          }
        }}
      />
      {source === 'template' ? (
        <>
          <Field label={t('auto.step.template')}>
            <ReferenceSelect
              path="/emailTemplates"
              labelOf={(ref) => nameWithFolder(ref.name, folderPath(ref.folder_id))}
              value={step.template_id ?? ''}
              allowEmpty={false}
              disabled={disabled}
              onChange={(template_id) => onChange({ ...step, template_id })}
            />
          </Field>
          {subject}
          {preview}
        </>
      ) : (
        <>
          {subject}
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" onClick={() => setEditing(true)}>
              <Mail className="size-3.5" aria-hidden /> {t('auto.step.editEmail')}
            </Button>
            {preview}
          </div>
          {editing ? (
            <EmailDialog
              step={step}
              open={editing}
              onOpenChange={setEditing}
              onSave={onChange}
              disabled={disabled}
            />
          ) : null}
        </>
      )}
      {email.doc === undefined ? null : (
        <EmailPreviewDialog
          open={previewing}
          onOpenChange={setPreviewing}
          {...email}
          doc={email.doc as JSONContent}
          contact={contact}
          onContactChange={setContact}
        />
      )}
      <Field label={t('broadcasts.wizard.sender')}>
        <SenderFields
          key={step.id}
          value={{ from_name: step.from_name ?? '', reply_to: step.reply_to ?? '' }}
          templateId={step.template_id}
          disabled={disabled}
          onChange={({ from_name, reply_to }) =>
            onChange(
              clean({
                ...step,
                from_name: from_name.trim() === '' ? undefined : from_name,
                reply_to: reply_to.trim() || undefined,
              }),
            )
          }
        />
      </Field>
      <SwitchRow
        label={t('auto.step.window')}
        checked={step.window !== undefined}
        disabled={disabled}
        onChange={(on) =>
          onChange(clean({ ...step, window: on ? { ...DEFAULT_WINDOW } : undefined }))
        }
      />
      {step.window ? (
        <SendWindowEditor
          value={step.window}
          disabled={disabled}
          onChange={(window) => onChange({ ...step, window })}
        />
      ) : (
        <p className="text-[11px] text-muted-foreground">{t('auto.step.useDefaultWindow')}</p>
      )}
    </div>
  );
}
