import { formatLocale } from '@amable/i18n/locale';
import type { PurchaseAnswer, PurchaseSummary } from '../public';
import type { CheckoutLocale, CheckoutStrings } from '../strings';
import { fill, formatMoney } from './format';

/** What was bought: built-in confirmation and summary block of the thank-you page. */
export function Purchase({
  summary,
  strings,
  locale,
}: {
  summary: PurchaseSummary;
  strings: CheckoutStrings;
  locale: CheckoutLocale;
}) {
  const answers = (list: readonly PurchaseAnswer[]) =>
    list.map((a, i) => (
      <div class="ac-line" key={i}>
        <span>{a.label}</span>
        <span class="ac-value">{a.value}</span>
      </div>
    ));
  const several = new Set(summary.participants.map((p) => p.item)).size > 1;
  return (
    <div class="ac-purchase">
      <div class="ac-purchase-head">
        <span class="ac-section-title">{strings.purchaseTitle}</span>
        <span class={`ac-status ac-status-${summary.status}`}>
          {strings.purchaseStatus[summary.status]}
        </span>
      </div>
      <div class="ac-card">
        {summary.order_number !== null ? (
          <div class="ac-line">
            <span>{fill(strings.orderNumber, { number: '' }).trim()}</span>
            <span class="ac-value">{summary.order_number}</span>
          </div>
        ) : null}
        {summary.items.map((item, i) => (
          <div class="ac-line" key={i}>
            <span class="ac-item-name">{item.name}</span>
            <span class="ac-value">× {item.quantity}</span>
          </div>
        ))}
        {answers(summary.answers)}
        <div class="ac-line ac-total">
          <span>{strings.total}</span>
          <span>
            {formatMoney(
              summary.total_minor,
              summary.currency,
              formatLocale(locale, navigator.languages),
            )}
          </span>
        </div>
      </div>
      {summary.participants.length > 0 ? (
        <>
          <div class="ac-section-title">
            {summary.participants_title || strings.participantsTitle}
          </div>
          <div class="ac-card">
            {summary.participants.map((person, i) => (
              <div class="ac-purchase-person" key={i}>
                <div class="ac-item-name">
                  {fill(strings.participantNumber, { n: i + 1 })}
                  {several && person.item !== '' ? (
                    <span class="ac-muted"> · {person.item}</span>
                  ) : null}
                </div>
                {answers(person.answers)}
              </div>
            ))}
          </div>
        </>
      ) : null}
    </div>
  );
}
