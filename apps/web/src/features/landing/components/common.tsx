import { cn } from '@amable/ui';
import { type ReactNode } from 'react';
import { useI18n } from '../../../i18n';
import { errorMessage } from '../api/hooks';
import { ApiErrorNotice, QueryPageState } from '../../../components/feature-kit';

export { Pill, FormField, SectionCard, Choice } from '../../../components/feature-kit';

export function ErrorNotice({ error }: { error: unknown }) {
  const { t } = useI18n();
  return (
    <ApiErrorNotice
      error={error}
      message={errorMessage(t, error)}
      forbiddenTitle={t('landing.error.forbiddenTitle')}
    />
  );
}

export function PageState(props: {
  isPending: boolean;
  error: unknown;
  children: () => ReactNode;
}) {
  return <QueryPageState {...props} notice={(error) => <ErrorNotice error={error} />} />;
}

/** `text` is an address ending with `path`: the domain is muted, and cut first when there is no room. */
export function PageAddress({
  text,
  path,
  wrap = false,
  className,
}: {
  text: string;
  path: string;
  wrap?: boolean;
  className?: string;
}) {
  const own = path === '/' ? '' : path;
  return (
    <code
      className={cn('text-xs', wrap ? 'break-all' : 'flex min-w-0 whitespace-nowrap', className)}
      title={text}
    >
      <span className={cn('text-muted-foreground', !wrap && 'min-w-0 truncate')}>
        {text.slice(0, text.length - own.length)}
      </span>
      {own === '' ? null : (
        <span
          className={cn('text-foreground', !wrap && 'max-w-[calc(100%-8ch)] shrink-0 truncate')}
        >
          {own}
        </span>
      )}
    </code>
  );
}

/** Normalizes a page path typed by the user: leading slash, no accents, spaces or trailing slash. */
export function normalizePath(raw: string): string {
  const trimmed = raw
    .trim()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\-._~/]+/g, '-');
  const withSlash = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  return withSlash.length > 1 ? withSlash.replace(/\/+$/, '') : withSlash;
}

export function slugifyTitle(title: string): string {
  const slug = title
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return `/${slug}`;
}
