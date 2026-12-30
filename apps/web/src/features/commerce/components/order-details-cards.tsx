import type { OrderAnswer, OrderCheckoutDetails } from '@amable/api-types';
import { Button } from '@amable/ui/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@amable/ui/ui/table';
import { Download } from 'lucide-react';
import { useI18n } from '../../../i18n';
import { SectionCard } from './common';

/** Participants and answers collected by the checkout, with the labels of that moment. */
export function OrderDetailsCards({
  details,
  exportUrl,
}: {
  details: OrderCheckoutDetails;
  exportUrl: string | null;
}) {
  const { t } = useI18n();
  const people = details.participants;
  const columns = new Map<string, OrderAnswer>();
  for (const answer of people.flatMap((person) => person.answers)) {
    if (!columns.has(answer.key)) columns.set(answer.key, answer);
  }
  const several = new Set(people.map((person) => person.item)).size > 1;
  return (
    <>
      {people.length > 0 ? (
        <SectionCard
          title={details.participants_title || t('checkout.participants.title')}
          actions={
            exportUrl === null ? null : (
              <Button asChild variant="outline" size="sm">
                <a href={exportUrl} download>
                  <Download aria-hidden /> {t('checkout.participants.export')}
                </a>
              </Button>
            )
          }
        >
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-10">#</TableHead>
                  {several ? <TableHead>{t('commerce.field.product')}</TableHead> : null}
                  {[...columns.values()].map((column) => (
                    <TableHead key={column.key}>{column.label}</TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {people.map((person, index) => (
                  <TableRow key={index}>
                    <TableCell className="tabular-nums">{index + 1}</TableCell>
                    {several ? <TableCell>{person.item}</TableCell> : null}
                    {[...columns.keys()].map((key) => (
                      <TableCell key={key}>
                        {person.answers.find((answer) => answer.key === key)?.value ?? ''}
                      </TableCell>
                    ))}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </SectionCard>
      ) : null}
      {details.answers.length > 0 ? (
        <SectionCard title={t('commerce.order.answers')}>
          <dl className="grid gap-x-4 gap-y-2 text-sm sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
            {details.answers.map((answer) => (
              <div key={answer.key} className="contents">
                <dt className="text-muted-foreground">{answer.label}</dt>
                <dd className="break-words whitespace-pre-wrap">{answer.value}</dd>
              </div>
            ))}
          </dl>
        </SectionCard>
      ) : null}
    </>
  );
}
