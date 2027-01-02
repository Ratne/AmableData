import { VIDEO_MAX_DOMAINS, type VideoEmbed } from '@amable/api-types';
import { Button } from '@amable/ui/ui/button';
import { Input } from '@amable/ui/ui/input';
import { Skeleton } from '@amable/ui/ui/skeleton';
import { ExternalLink, Plus, X } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { FormField, SectionCard } from '../../../components/feature-kit';
import { useI18n } from '../../../i18n';
import { useVideoEmbed } from '../api/hooks';
import { hostnameOf, hostedPageUrl } from '../lib/definition';
import { CodeBox, ErrorNotice, useProblemText } from './common';
import type { DefinitionTabProps } from './definition-tab';

/** Codes to paste in a page, and the websites that may show the video. */
export function EmbedTab({ videoId, ...props }: DefinitionTabProps & { videoId: string }) {
  const { t } = useI18n();
  const embed = useVideoEmbed(videoId);
  return (
    <div className="grid gap-4">
      {embed.error ? <ErrorNotice error={embed.error} /> : null}
      {embed.isPending ? <Skeleton className="h-64 w-full" /> : null}
      {embed.data === undefined ? null : (
        <>
          <SectionCard title={t('videos.embed.title')}>
            <CodeBox
              label={t('videos.embed.html')}
              hint={t('videos.embed.htmlHint')}
              code={embed.data.html}
            />
          </SectionCard>
          <Domains {...props} />
          <SectionCard title={t('videos.embed.more')}>
            <div className="grid min-w-0 gap-6">
              <CodeBox
                label={t('videos.embed.iframe')}
                hint={t('videos.embed.iframeHint')}
                code={embed.data.iframe}
              />
              <CodeBox
                label={t('videos.embed.reveal')}
                hint={t('videos.embed.revealHint')}
                code={embed.data.reveal}
              />
              <CodeBox
                label={t('videos.embed.script')}
                hint={t('videos.embed.scriptHint')}
                code={embed.data.script}
              />
            </div>
          </SectionCard>
        </>
      )}
    </div>
  );
}

/** "Apri la pagina del video": the page of the iframe code, on its own. */
export function HostedPageLink({ embed }: { embed: VideoEmbed | undefined }) {
  const { t } = useI18n();
  const url = embed === undefined ? null : hostedPageUrl(embed.iframe);
  if (url === null) return null;
  return (
    <Button asChild size="sm" variant="outline">
      <a href={url} target="_blank" rel="noreferrer">
        <ExternalLink aria-hidden /> {t('videos.embed.openPage')}
      </a>
    </Button>
  );
}

function Domains({ definition, edit, problems, disabled }: DefinitionTabProps) {
  const { t } = useI18n();
  const problem = useProblemText(problems);
  const [text, setText] = useState('');
  const domains = definition.allowed_domains;
  const save = (next: string[]) => edit((current) => ({ ...current, allowed_domains: next }));
  const add = (event: FormEvent) => {
    event.preventDefault();
    // Several at once when pasted from a list.
    const typed = text
      .split(/[\s,;]+/)
      .map(hostnameOf)
      .filter(Boolean);
    if (typed.length === 0) return;
    save([...new Set([...domains, ...typed])].slice(0, VIDEO_MAX_DOMAINS));
    setText('');
  };
  return (
    <SectionCard title={t('videos.domains.title')}>
      <div className="grid gap-3">
        <p className="text-sm text-muted-foreground">
          {t(domains.length === 0 ? 'videos.domains.any' : 'videos.domains.only')}
        </p>
        {domains.length === 0 ? null : (
          <ul className="flex flex-wrap gap-2">
            {domains.map((domain, index) => {
              const wrong = problem(`allowed_domains.${String(index)}`);
              return (
                <li
                  key={domain}
                  title={wrong ?? undefined}
                  className={`flex max-w-full items-center gap-1 rounded-md border py-0.5 pr-0.5 pl-2 text-sm ${wrong === null ? '' : 'border-destructive text-destructive'}`}
                >
                  <span className="truncate">{domain}</span>
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    className="size-6 shrink-0 cursor-pointer"
                    disabled={disabled}
                    aria-label={t('videos.deleteItem', { name: domain })}
                    onClick={() => save(domains.filter((item) => item !== domain))}
                  >
                    <X aria-hidden />
                  </Button>
                </li>
              );
            })}
          </ul>
        )}
        <form onSubmit={add} className="flex items-end gap-2 sm:max-w-md">
          <FormField
            label={t('videos.domains.add')}
            className="min-w-0 flex-1"
            error={
              [...problems.keys()].some((path) => path.startsWith('allowed_domains'))
                ? t('videos.problem.domain')
                : null
            }
          >
            {(id) => (
              <Input
                id={id}
                value={text}
                placeholder="example.com"
                disabled={disabled || domains.length >= VIDEO_MAX_DOMAINS}
                onChange={(event) => setText(event.target.value)}
              />
            )}
          </FormField>
          <Button
            type="submit"
            variant="outline"
            size="icon"
            className="cursor-pointer"
            aria-label={t('videos.domains.add')}
            disabled={disabled || text.trim() === ''}
          >
            <Plus aria-hidden />
          </Button>
        </form>
      </div>
    </SectionCard>
  );
}
