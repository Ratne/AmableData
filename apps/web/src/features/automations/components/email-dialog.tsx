import type { Contact, StepOf } from '@amable/api-types';
import { AmableEditor, defaultLiquidFields, type JSONContent } from '@amable/editor';
import { Button } from '@amable/ui/ui/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@amable/ui/ui/dialog';
import { Input } from '@amable/ui/ui/input';
import { Eye } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useI18n } from '../../../i18n';
import { editorLabels } from '../../../lib/labels';
import { useCustomFields } from '../../crm/api/hooks';
import { EmailPreviewDialog } from '../../email/components';
import { useBrandTheme, useImagePicker } from '../../email/editor-props';
import { Field } from './form-bits';

type EmailStep = StepOf<'send_email'>;

/**
 * Inline email of a sequence step: the shared editor in email mode, with the
 * rendered preview (same pipeline as the sending worker) behind a button.
 */
export function EmailDialog({
  step,
  open,
  onOpenChange,
  onSave,
  disabled,
}: {
  step: EmailStep;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSave: (step: EmailStep) => void;
  disabled: boolean;
}) {
  const { t, locale } = useI18n();
  const [subject, setSubject] = useState(step.subject ?? '');
  const [preheader, setPreheader] = useState(step.preheader ?? '');
  const [doc, setDoc] = useState<JSONContent>(
    (step.body as JSONContent | undefined) ?? { type: 'doc', content: [{ type: 'paragraph' }] },
  );
  const [previewOpen, setPreviewOpen] = useState(false);
  const [contact, setContact] = useState<Contact | null>(null);
  const theme = useBrandTheme();
  const { pickImage, imagePicker } = useImagePicker();
  const labels = useMemo(() => editorLabels(t), [t]);
  const custom = useCustomFields('contacts');
  const fields = useMemo(
    () => defaultLiquidFields(custom.fields.map((f) => ({ key: f.key, label: f.label }))),
    [custom.fields],
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[92vh] w-[min(1200px,96vw)] max-w-none flex-col gap-3 sm:max-w-none">
        <DialogHeader>
          <DialogTitle>{t('auto.step.emailTitle')}</DialogTitle>
        </DialogHeader>
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto">
          <div className="grid gap-3 md:grid-cols-2">
            <Field label={t('auto.step.subject')}>
              <Input
                value={subject}
                disabled={disabled}
                onChange={(e) => setSubject(e.target.value)}
              />
            </Field>
            <Field label={t('auto.step.preheader')}>
              <Input
                value={preheader}
                disabled={disabled}
                onChange={(e) => setPreheader(e.target.value)}
              />
            </Field>
          </div>
          <AmableEditor
            key={`${step.id}-${locale}`}
            mode="email"
            value={doc}
            onChange={setDoc}
            editable={!disabled}
            liquidFields={fields}
            theme={theme}
            pickImage={pickImage}
            labels={labels}
            unsubscribeLabel={t('editor.unsubscribeDefault')}
            placeholder={t('editor.placeholder')}
          />
        </div>
        <DialogFooter>
          <Button variant="outline" className="sm:mr-auto" onClick={() => setPreviewOpen(true)}>
            <Eye aria-hidden />
            {t('email.preview.title')}
          </Button>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {t('auto.cancel')}
          </Button>
          {!disabled ? (
            <Button
              onClick={() => {
                const trimmed = subject.trim();
                const { template_id: _t, subject: _s, preheader: _p, ...rest } = step;
                onSave({
                  ...rest,
                  ...(trimmed === '' ? {} : { subject: trimmed }),
                  ...(preheader.trim() === '' ? {} : { preheader: preheader.trim() }),
                  body: { ...doc, type: 'doc' },
                });
                onOpenChange(false);
              }}
            >
              {t('auto.save')}
            </Button>
          ) : null}
        </DialogFooter>
        <EmailPreviewDialog
          open={previewOpen}
          onOpenChange={setPreviewOpen}
          doc={doc}
          subject={subject}
          preheader={preheader}
          contact={contact}
          onContactChange={setContact}
        />
        {imagePicker}
      </DialogContent>
    </Dialog>
  );
}
