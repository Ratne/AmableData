import { Input } from '@amable/ui/ui/input';
import { Label } from '@amable/ui/ui/label';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useId, useState } from 'react';
import { useI18n } from '../../i18n';
import { emailKeys, useEmailApi } from './api';
import { effectiveSender, type Sender } from './sender';

const linkClass = 'cursor-pointer text-xs underline underline-offset-2';

/** The sender from the email settings, with the name and reply-to fields only for who wants to change them. */
export function SenderFields({
  value,
  templateId,
  disabled,
  onChange,
}: {
  value: { readonly from_name: string; readonly reply_to: string };
  /** A template can carry its own name and reply-to. */
  templateId?: string | undefined;
  disabled: boolean;
  onChange: (value: { from_name: string; reply_to: string }) => void;
}) {
  const { t } = useI18n();
  const { slug, api } = useEmailApi();
  const id = useId();
  const settings = useQuery({
    queryKey: emailKeys.settings(slug),
    queryFn: api.settings.get,
    staleTime: 30_000,
  });
  const withTemplate = templateId !== undefined && templateId !== '';
  const template = useQuery({
    queryKey: emailKeys.template(slug, templateId ?? ''),
    queryFn: () => api.templates.get(templateId ?? ''),
    enabled: withTemplate,
    staleTime: 30_000,
  });
  const [opened, setOpened] = useState(false);
  const overridden = value.from_name !== '' || value.reply_to !== '';
  const custom = opened || overridden;
  const inherited: Sender | undefined = withTemplate ? template.data : undefined;
  const used = effectiveSender(value, inherited, settings.data);
  const fallback = effectiveSender({}, inherited, settings.data);

  return (
    <div className="grid gap-2">
      <div className="grid gap-1 text-sm">
        {settings.isPending || (withTemplate && template.isPending) ? (
          <p className="text-muted-foreground">{t('common.loading')}</p>
        ) : settings.data === undefined ? null : used.email === '' ? (
          <p className="text-destructive">{t('broadcasts.wizard.error.sender_missing')}</p>
        ) : (
          <p className="break-words">
            {used.name === '' ? used.email : `${used.name} <${used.email}>`}
            {used.replyTo === '' ? null : (
              <span className="block text-xs text-muted-foreground">
                {t('email.common.replyTo')}: {used.replyTo}
              </span>
            )}
          </p>
        )}
        <p className="flex flex-wrap gap-x-3 gap-y-1">
          {disabled ? null : (
            <button
              type="button"
              className={linkClass}
              aria-expanded={custom}
              onClick={() => {
                setOpened(!custom);
                if (overridden) onChange({ from_name: '', reply_to: '' });
              }}
            >
              {t(custom ? 'email.sender.useDefault' : 'email.sender.customize')}
            </button>
          )}
          <Link to="/t/$tenant/settings/email" params={{ tenant: slug }} className={linkClass}>
            {t('broadcasts.wizard.editSender')}
          </Link>
        </p>
      </div>
      {custom ? (
        <div className="grid gap-2 sm:grid-cols-2">
          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-name`}>{t('email.common.fromName')}</Label>
            <Input
              id={`${id}-name`}
              value={value.from_name}
              placeholder={fallback.name}
              disabled={disabled}
              onChange={(e) => onChange({ ...value, from_name: e.target.value })}
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-reply`}>{t('email.common.replyTo')}</Label>
            <Input
              id={`${id}-reply`}
              type="email"
              value={value.reply_to}
              placeholder={fallback.replyTo}
              disabled={disabled}
              onChange={(e) => onChange({ ...value, reply_to: e.target.value })}
            />
          </div>
        </div>
      ) : null}
    </div>
  );
}
