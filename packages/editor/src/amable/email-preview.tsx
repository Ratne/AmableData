import {
  renderEmail,
  type CompileEmailOptions,
  type LiquidSandboxOptions,
  type TiptapDocument,
} from '@amable/email-render';
import type { JSONContent } from '@tiptap/core';
import { useEffect, useState } from 'react';

export interface EmailPreviewProps {
  readonly doc: JSONContent;
  /** Recipient context (a real contact), merged over the sample unsubscribe URL. */
  readonly context: Record<string, unknown>;
  /** Compile options plus the Liquid `timezone` (the tenant's, as when sending). */
  readonly options?: CompileEmailOptions & LiquidSandboxOptions;
  readonly view?: 'html' | 'text';
  readonly className?: string;
  readonly labels?: { readonly error?: string };
}

const SAMPLE_UNSUBSCRIBE = 'https://example.com/unsubscribe/preview';

/**
 * Renders exactly what a recipient gets: the same `@amable/email-render`
 * pipeline as the Worker, Liquid resolved by LiquidJS with the given context.
 * The HTML is shown in a sandboxed iframe without scripts.
 */
export function EmailPreview({
  doc,
  context,
  options,
  view = 'html',
  className,
  labels,
}: EmailPreviewProps) {
  const [result, setResult] = useState<{
    email: Awaited<ReturnType<typeof renderEmail>> | null;
    error: string | null;
  }>({
    email: null,
    error: null,
  });

  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(() => {
      const recipient = { unsubscribe_url: SAMPLE_UNSUBSCRIBE, ...context };
      const render = (preheader = options?.preheader) =>
        renderEmail(doc as TiptapDocument, recipient, { ...options, preheader });
      render().then(
        (email) => !cancelled && setResult({ email, error: null }),
        async (error: unknown) => {
          // The send leaves out a preheader it cannot render: the email is shown as it goes out.
          const sent = options?.preheader ? await render('').catch(() => null) : null;
          if (cancelled) return;
          setResult((current) => ({
            email: sent ?? current.email,
            error: error instanceof Error ? error.message : String(error),
          }));
        },
      );
    }, 150);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [doc, context, options]);

  return (
    <div className={['amable-email-preview', className].filter(Boolean).join(' ')}>
      {result.error ? (
        <p className="amable-email-preview-error" role="alert">
          {labels?.error ?? 'Preview failed'}: {result.error}
        </p>
      ) : null}
      {result.email?.subject ? (
        <div className="amable-email-preview-subject">
          {result.email.subject}
          {result.email.preheader ? <span>{result.email.preheader}</span> : null}
        </div>
      ) : null}
      {view === 'html' ? (
        <iframe
          title="Email preview"
          sandbox=""
          className="amable-email-preview-frame"
          srcDoc={result.email?.html ?? ''}
        />
      ) : (
        <pre className="amable-email-preview-text">{result.email?.text ?? ''}</pre>
      )}
    </div>
  );
}
