import { DashboardConfirmDialog } from '@amable/ui';
import { Button } from '@amable/ui/ui/button';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ExternalLink, FlaskConical, Unplug } from 'lucide-react';
import { useState } from 'react';
import { useI18n } from '../../../../i18n';
import { commerceKeys, useCommerce, useCommerceMutation } from '../../api/hooks';
import { CopyButton, Pill, SectionCard } from '../common';

/** Private link that opens the checkout, drafts included, with the Stripe test keys. */
export function TestLinkSection({
  checkoutId,
  active,
  dirty,
  disabled,
}: {
  checkoutId: string;
  active: boolean;
  /** Unsaved changes: the link opens the saved version. */
  dirty: boolean;
  disabled: boolean;
}) {
  const { t } = useI18n();
  const { slug, api } = useCommerce();
  const [url, setUrl] = useState<string | null>(null);
  const [replacing, setReplacing] = useState(false);
  const stripe = useQuery({
    queryKey: commerceKeys.stripe(slug),
    queryFn: () => api.stripe.get(),
    retry: false,
  });
  const create = useCommerceMutation({
    mutationFn: () => api.checkouts.createTestLink(checkoutId),
    onSuccess: (link) => setUrl(link.url),
  });
  const remove = useCommerceMutation({
    mutationFn: () => api.checkouts.removeTestLink(checkoutId),
    success: t('checkout.test.removed'),
    onSuccess: () => setUrl(null),
  });
  const on = active || url !== null;
  return (
    <SectionCard title={t('checkout.test.title')}>
      <div className="grid gap-3">
        <p className="text-sm text-muted-foreground">{t('checkout.test.intro')}</p>
        {stripe.data?.test_ready === false ? (
          <p className="text-sm text-amber-700 dark:text-amber-300">
            {t('checkout.test.noKeys')}{' '}
            <Link
              to="/t/$tenant/settings/commerce"
              params={{ tenant: slug }}
              className="font-medium underline"
            >
              {t('nav.commerceSettings')}
            </Link>
          </p>
        ) : null}
        {dirty ? (
          <p className="text-sm text-amber-700 dark:text-amber-300">{t('checkout.test.unsaved')}</p>
        ) : null}
        {url !== null ? (
          <div className="grid gap-2">
            <code className="block overflow-x-auto rounded-lg bg-muted p-3 text-xs">{url}</code>
            <p className="text-xs text-muted-foreground">{t('checkout.test.once')}</p>
          </div>
        ) : on ? (
          <Pill tone="info">{t('checkout.test.active')}</Pill>
        ) : null}
        <div className="flex flex-wrap gap-2">
          {url !== null ? (
            <>
              <CopyButton text={url} />
              <Button asChild variant="outline" size="sm">
                <a href={url} target="_blank" rel="noopener noreferrer">
                  <ExternalLink aria-hidden /> {t('checkout.embed.open')}
                </a>
              </Button>
            </>
          ) : null}
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={disabled || create.isPending}
            onClick={() => (on ? setReplacing(true) : create.mutate(undefined))}
          >
            <FlaskConical aria-hidden /> {t(on ? 'checkout.test.replace' : 'checkout.test.create')}
          </Button>
          {on ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={disabled || remove.isPending}
              onClick={() => remove.mutate(undefined)}
            >
              <Unplug aria-hidden /> {t('checkout.test.remove')}
            </Button>
          ) : null}
        </div>
      </div>
      <DashboardConfirmDialog
        open={replacing}
        onOpenChange={setReplacing}
        title={t('checkout.test.replaceConfirm')}
        description={t('checkout.test.replaceBody')}
        confirmLabel={t('checkout.test.replace')}
        cancelLabel={t('common.cancel')}
        onConfirm={() => {
          create.mutate(undefined);
          setReplacing(false);
        }}
      />
    </SectionCard>
  );
}
