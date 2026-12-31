import {
  SHORTLINK_IMPORT_MAX,
  type ShortlinkDomain,
  type ShortlinkFolder,
  type ShortlinkImportResult,
} from '@amable/api-types';
import { cn } from '@amable/ui';
import { Button } from '@amable/ui/ui/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@amable/ui/ui/dialog';
import { useQuery } from '@tanstack/react-query';
import { CheckCircle2, Download, FileUp, Loader2 } from 'lucide-react';
import { useMemo, useState, type DragEvent } from 'react';
import { ApiErrorNotice, ChoiceSelect, FormField } from '../../../components/feature-kit';
import { useI18n } from '../../../i18n';
import { downloadBlob } from '../../../lib/download';
import { parseCsvPreview } from '../../crm/import-mapping';
import { errorMessage, useShortlinkMutation, useShortlinks } from '../api/hooks';
import {
  csvText,
  guessLinkColumns,
  importLinks,
  LINK_IMPORT_FIELDS,
  outcomeCsv,
  type LinkImportColumns,
  type LinkImportField,
} from '../lib/import';
import { domainChoices } from './link-dialog';

const MAX_BYTES = 10 * 1024 * 1024;
const PREVIEW_ROWS = 5;

interface CsvFile {
  readonly name: string;
  /** Tells two picks of the same file apart. */
  readonly pickedAt: number;
  readonly headers: readonly string[];
  readonly rows: readonly (readonly string[])[];
}

export function ImportDialog({
  domains,
  folders,
  defaultFolderId,
  onClose,
}: {
  domains: readonly ShortlinkDomain[];
  folders: readonly ShortlinkFolder[];
  defaultFolderId: string;
  onClose: () => void;
}) {
  const { t, formatLocale: locale } = useI18n();
  const { slug, api } = useShortlinks();
  const [file, setFile] = useState<CsvFile | null>(null);
  const [problem, setProblem] = useState('');
  const [dragging, setDragging] = useState(false);
  const [columns, setColumns] = useState<LinkImportColumns>(guessLinkColumns([]));
  const [folderId, setFolderId] = useState(defaultFolderId);
  const [domainId, setDomainId] = useState('');
  const [done, setDone] = useState<ShortlinkImportResult | null>(null);

  // Domains still to verify too: the links are ready when the hostname moves here.
  const choices = domainChoices(
    domains,
    folders.find((f) => f.id === folderId),
  );
  const domain =
    choices.find((d) => d.id === domainId) ??
    choices.find((d) => d.status === 'verified') ??
    choices[0];
  const links = useMemo(
    () => (file === null ? [] : importLinks(file.rows, columns)),
    [file, columns],
  );
  const body = {
    domain_id: domain?.id ?? '',
    folder_id: folderId === '' ? null : folderId,
    links,
  };
  const mapped = file !== null && columns.key !== null && columns.url !== null;
  const check = useQuery({
    // Outside the keys of the feature: the import itself must not check the file again.
    queryKey: ['shortlinks-import', slug, file?.pickedAt, columns, folderId, domain?.id],
    queryFn: () => api.links.import({ ...body, dry_run: true }),
    enabled: mapped && domain !== undefined && done === null,
    retry: false,
  });
  const run = useShortlinkMutation({
    mutationFn: () => api.links.import(body),
    success: (imported) => t('shortlinks.import.created', { count: imported.created }),
    onSuccess: setDone,
  });

  const choose = async (picked: File | undefined) => {
    setProblem('');
    if (picked === undefined) return;
    if (picked.size > MAX_BYTES) return setProblem(t('shortlinks.import.tooLarge'));
    const [headers, ...rows] = parseCsvPreview(csvText(await picked.arrayBuffer()), Infinity);
    if (headers === undefined || rows.length === 0) return setProblem(t('shortlinks.import.empty'));
    if (rows.length > SHORTLINK_IMPORT_MAX) {
      return setProblem(
        t('shortlinks.import.tooMany', { max: SHORTLINK_IMPORT_MAX.toLocaleString(locale) }),
      );
    }
    setFile({ name: picked.name, pickedAt: Date.now(), headers, rows });
    setColumns(guessLinkColumns(headers));
  };

  const labels: Record<LinkImportField, string> = {
    key: t('shortlinks.field.key'),
    url: t('shortlinks.field.url'),
    title: t('shortlinks.field.title'),
    clicks: t('shortlinks.col.clicks'),
  };
  const result = done ?? check.data;
  const reasons = new Map(result?.skipped.map((s) => [s.index, s.reason]));
  const outcome = (index: number) => {
    const reason = reasons.get(index);
    return reason === undefined
      ? t('shortlinks.import.imported')
      : t(`shortlinks.import.reason.${reason}`);
  };

  return (
    <Dialog open onOpenChange={(open) => (open || run.isPending ? undefined : onClose())}>
      <DialogContent
        className="max-h-[90dvh] overflow-y-auto sm:max-w-3xl"
        aria-describedby={undefined}
      >
        <DialogHeader>
          <DialogTitle>{t('shortlinks.import.title')}</DialogTitle>
        </DialogHeader>

        {file === null ? (
          <label
            onDragOver={(event: DragEvent) => {
              event.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(event: DragEvent) => {
              event.preventDefault();
              setDragging(false);
              void choose(event.dataTransfer.files[0]);
            }}
            className={cn(
              'flex cursor-pointer flex-col items-center gap-3 rounded-xl border-2 border-dashed p-10 text-center focus-within:border-primary',
              dragging && 'border-primary bg-primary/5',
            )}
          >
            <FileUp className="size-8 text-muted-foreground" aria-hidden />
            <span className="text-sm font-medium">{t('crm.import.drop')}</span>
            <input
              type="file"
              accept=".csv,text/csv"
              className="sr-only"
              aria-label={t('crm.import.chooseFile')}
              onChange={(event) => {
                void choose(event.target.files?.[0]);
                // The same file can be chosen again once corrected.
                event.target.value = '';
              }}
            />
          </label>
        ) : (
          <>
            <p className="text-sm">
              <span className="break-all font-medium">{file.name}</span>{' '}
              <span className="text-muted-foreground">
                · {t('crm.import.result.total', { count: file.rows.length })}
              </span>
            </p>
            {done === null ? (
              <>
                <div className="grid gap-4 sm:grid-cols-2">
                  <FormField label={t('shortlinks.field.domain')}>
                    {(id) => (
                      <ChoiceSelect
                        id={id}
                        value={domain?.id ?? ''}
                        onChange={setDomainId}
                        placeholder={t('shortlinks.field.domainPlaceholder')}
                        choices={choices.map((d) => ({
                          value: d.id,
                          label:
                            d.status === 'verified'
                              ? d.hostname
                              : t('shortlinks.import.unverified', { host: d.hostname }),
                        }))}
                        className="w-full"
                      />
                    )}
                  </FormField>
                  <FormField label={t('shortlinks.field.folder')}>
                    {(id) => (
                      <ChoiceSelect
                        id={id}
                        value={folderId}
                        onChange={setFolderId}
                        emptyLabel={t('shortlinks.folder.none')}
                        choices={folders.map((f) => ({ value: f.id, label: f.name }))}
                        className="w-full"
                      />
                    )}
                  </FormField>
                  {LINK_IMPORT_FIELDS.map((field) => (
                    <FormField key={field} label={labels[field]}>
                      {(id) => (
                        <ChoiceSelect
                          id={id}
                          value={columns[field] === null ? '' : String(columns[field])}
                          onChange={(value) =>
                            setColumns({ ...columns, [field]: value === '' ? null : Number(value) })
                          }
                          emptyLabel={t('crm.import.ignore')}
                          choices={file.headers.map((header, index) => ({
                            value: String(index),
                            label: header.trim() === '' ? `#${String(index + 1)}` : header,
                          }))}
                          className="w-full"
                        />
                      )}
                    </FormField>
                  ))}
                </div>
                {mapped ? (
                  <div className="overflow-x-auto rounded-lg border">
                    <table className="w-full text-sm">
                      <thead className="bg-muted/50 text-left text-xs text-muted-foreground">
                        <tr>
                          <th className="px-3 py-1.5 font-medium">{t('shortlinks.col.link')}</th>
                          <th className="px-3 py-1.5 font-medium">
                            {t('shortlinks.col.destination')}
                          </th>
                          <th className="px-3 py-1.5 text-right font-medium">
                            {t('shortlinks.col.clicks')}
                          </th>
                        </tr>
                      </thead>
                      <tbody className="divide-y">
                        {links.slice(0, PREVIEW_ROWS).map((link, index) => (
                          <tr key={index}>
                            <td className="max-w-56 px-3 py-1.5">
                              <span className="block truncate font-medium">
                                {domain?.hostname ?? '…'}/{link.key}
                              </span>
                              <span className="block truncate text-xs text-muted-foreground">
                                {link.title}
                              </span>
                            </td>
                            <td className="max-w-64 truncate px-3 py-1.5 text-muted-foreground">
                              {link.url}
                            </td>
                            <td className="px-3 py-1.5 text-right tabular-nums">
                              {(link.clicks ?? 0).toLocaleString(locale)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : null}
              </>
            ) : (
              <p className="flex items-center gap-2 text-sm font-medium">
                <CheckCircle2 className="size-5 text-emerald-600" aria-hidden />
                {t('shortlinks.import.created', { count: done.created })}
              </p>
            )}

            {check.isFetching ? (
              <p className="flex items-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="size-4 animate-spin" aria-hidden />
                {t('shortlinks.import.checking')}
              </p>
            ) : null}
            {check.error !== null && done === null ? (
              <ApiErrorNotice
                error={check.error}
                message={errorMessage(t, check.error)}
                forbiddenTitle={t('shortlinks.error.forbidden')}
              />
            ) : null}
            {result !== undefined && result.skipped.length > 0 ? (
              <div className="grid gap-2">
                <p className="text-sm font-medium">
                  {t('shortlinks.import.skipped', { count: result.skipped.length })}
                </p>
                <div className="max-h-48 overflow-y-auto rounded-lg border">
                  <table className="w-full text-sm">
                    <tbody className="divide-y">
                      {result.skipped.map((row) => (
                        <tr key={row.index}>
                          <td className="px-3 py-1.5 whitespace-nowrap text-muted-foreground">
                            {t('crm.import.row')} {row.index + 2}
                          </td>
                          <td className="px-3 py-1.5 break-all">{row.key}</td>
                          <td className="px-3 py-1.5">{outcome(row.index)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ) : null}
          </>
        )}
        {problem !== '' ? (
          <p role="alert" className="text-sm text-destructive">
            {problem}
          </p>
        ) : null}

        {file === null ? null : (
          <DialogFooter>
            {done === null ? (
              <>
                <Button
                  type="button"
                  variant="ghost"
                  disabled={run.isPending}
                  onClick={() => setFile(null)}
                >
                  {t('common.back')}
                </Button>
                <Button
                  type="button"
                  disabled={run.isPending || check.isFetching || (check.data?.created ?? 0) === 0}
                  onClick={() => run.mutate(undefined)}
                >
                  {run.isPending ? <Loader2 className="animate-spin" aria-hidden /> : null}
                  {t('shortlinks.import.run', { count: check.data?.created ?? 0 })}
                </Button>
              </>
            ) : (
              <>
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() =>
                    downloadBlob(
                      new Blob(
                        [
                          '\uFEFF',
                          outcomeCsv(
                            file.headers,
                            file.rows,
                            t('shortlinks.import.outcome'),
                            outcome,
                          ),
                        ],
                        { type: 'text/csv;charset=utf-8' },
                      ),
                      `${file.name.replace(/\.csv$/i, '')}-import.csv`,
                    )
                  }
                >
                  <Download aria-hidden /> {t('shortlinks.import.download')}
                </Button>
                <Button type="button" onClick={onClose}>
                  {t('shortlinks.import.close')}
                </Button>
              </>
            )}
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}
