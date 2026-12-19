import type { EmailPreview, EmailPreviewInput } from '@amable/api-types';
import {
  createRecipientRenderer,
  lintEmailDocument,
  liquidIssue,
  liquidVariablePaths,
  outputTagsOnly,
  stripExternalEmailResources,
  type EmailBrand,
} from '@amable/email-render';
import { analyzeLiquidVariables, renderLiquidPreview } from './liquid';
import { compileDocument, emailLinks } from './render';

export interface PreviewDocument {
  readonly body: Record<string, unknown>;
  readonly subject: string;
}

interface PreviewEnvironment {
  readonly contactId: string | null;
  readonly parts: EmailPreviewInput['parts'];
  readonly schemaPaths: readonly string[];
  readonly timezone: string;
  readonly footerAddress: string | null;
  readonly brand: EmailBrand | null;
  readonly contextFor: (variables: readonly string[]) => Promise<Record<string, unknown>>;
  readonly isWorkspaceAsset: (url: string) => boolean;
  readonly restrictResources: boolean;
}

export async function renderEmailPreview(
  document: PreviewDocument,
  env: PreviewEnvironment,
): Promise<EmailPreview> {
  const issues: EmailPreview['issues'] = lintEmailDocument(document.body, {
    subject: document.subject,
    isWorkspaceAsset: env.isWorkspaceAsset,
  }).map((issue) => ({ ...issue, path: [...issue.path] }));
  const result: EmailPreview = {
    ok: false,
    subject: '',
    preheader: '',
    text: null,
    html: null,
    html_bytes: 0,
    issues,
    variables: [],
    unknown: [],
    missing: [],
    links: [],
    contact_id: env.contactId,
  };

  let compiled: ReturnType<typeof compileDocument>;
  try {
    compiled = compileDocument({ ...document, footerAddress: env.footerAddress, brand: env.brand });
  } catch {
    // The lint errors already identify any known malformed node.
    if (!issues.some((issue) => issue.severity === 'error')) {
      issues.push({
        code: 'invalid_document',
        severity: 'error',
        path: [],
        message: 'The email document could not be compiled.',
      });
    }
    return result;
  }

  const sources = {
    subject: compiled.subjectTemplate,
    preheader: outputTagsOnly(compiled.preheader),
    text: compiled.textTemplate,
    html: compiled.htmlTemplate,
  };
  const variables = new Set<string>();
  for (const [part, source] of Object.entries(sources) as [keyof typeof sources, string][]) {
    try {
      liquidVariablePaths(source).forEach((path) => variables.add(path));
    } catch (error) {
      issues.push({
        code: 'invalid_liquid',
        severity: 'error',
        part,
        path: [],
        ...liquidIssue(error),
      });
    }
  }
  result.variables = [...variables];
  if (issues.some((issue) => issue.code === 'invalid_liquid')) return result;

  const context = await env.contextFor(result.variables);
  Object.assign(result, analyzeLiquidVariables(result.variables, env.schemaPaths, context));
  try {
    const rendered = await createRecipientRenderer(compiled, { timezone: env.timezone }).render(
      context,
    );
    const preheader =
      sources.preheader === ''
        ? undefined
        : await renderLiquidPreview({
            template: sources.preheader,
            format: 'text',
            schemaPaths: env.schemaPaths,
            timezone: env.timezone,
            contactId: env.contactId,
            contextFor: () => Promise.resolve(context),
          });
    if (preheader?.ok === false) {
      for (const issue of preheader.errors) {
        issues.push({
          code: 'invalid_liquid',
          severity: 'error',
          part: 'preheader',
          path: [],
          ...issue,
        });
      }
    }
    const html = env.restrictResources
      ? stripExternalEmailResources(rendered.html, env.isWorkspaceAsset)
      : rendered.html;
    if (html !== rendered.html) {
      issues.push({
        code: 'external_resource_blocked',
        severity: 'warning',
        path: [],
        message: 'The preview removed resources outside this workspace.',
      });
    }
    result.subject = rendered.subject;
    result.preheader = preheader?.output ?? '';
    result.text = env.parts.includes('text') ? rendered.text : null;
    result.html = env.parts.includes('html') ? html : null;
    result.html_bytes = new TextEncoder().encode(html).length;
    result.links = emailLinks(html);
    result.ok = !issues.some((issue) => issue.severity === 'error');
  } catch (error) {
    issues.push({ code: 'invalid_liquid', severity: 'error', path: [], ...liquidIssue(error) });
  }
  return result;
}
