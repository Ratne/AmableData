import type { CheckoutAvailability, PublicCheckoutConfig, PublicCheckoutItem } from '../public';
import { maxQuantity } from '../rules';
import type { CheckoutStrings } from '../strings';
import {
  pricedUnits,
  quantityOf,
  steppedQuantity,
  typedQuantity,
  unitsTotal,
  type Selection,
} from './cart';
import { everyLabel, fill, formatInstant, seatsText } from './format';

export function Items({
  config,
  selection,
  availability,
  onChange,
  money,
  strings,
  locale,
}: {
  config: PublicCheckoutConfig;
  selection: Selection;
  availability: CheckoutAvailability | null;
  onChange: (change: (prev: Selection) => Selection) => void;
  money: (minor: number) => string;
  strings: CheckoutStrings;
  locale: string;
}) {
  const pickOne = config.settings.item_selection === 'one';
  const pickAny = config.settings.item_selection === 'any';

  const priceOf = (item: PublicCheckoutItem) => {
    const quantity = quantityOf(selection, item);
    const units = pricedUnits(item, quantity);
    const total = money(unitsTotal(units));
    const r = item.recurring;
    return (
      <span class="ac-price">
        {r === null ? total : `${total} ${everyLabel(strings, r.interval, r.interval_count)}`}
        {quantity > 1 ? (
          <span class="ac-units">
            {units.map((u) => `${String(u.quantity)} × ${money(u.unit_price_minor)}`).join(' + ')}
          </span>
        ) : null}
      </span>
    );
  };

  /** Why the option cannot be bought now; empty: it can. */
  const closedText = (item: PublicCheckoutItem): string => {
    const state = availability?.items.find((i) => i.id === item.id)?.state ?? 'open';
    if (state === 'sold_out') return strings.soldOut;
    if (state === 'after') return item.sales.after_message || strings.salesClosed;
    if (state !== 'before') return '';
    if (item.sales.before_message !== '') return item.sales.before_message;
    const at = item.sales.opens_at;
    return at === null
      ? strings.salesClosed
      : fill(strings.onSaleFrom, { date: formatInstant(at, config.sales.timezone, locale) });
  };

  return (
    <section class="ac-section">
      {pickOne && config.items.length > 1 ? (
        <div class="ac-section-title">{strings.chooseOne}</div>
      ) : null}
      {pickAny ? <div class="ac-section-title">{strings.chooseAny}</div> : null}
      <div class="ac-items" role={pickOne ? 'radiogroup' : undefined}>
        {config.items.map((item) => {
          const on = selection.items.includes(item.id);
          const closed = closedText(item);
          const left = availability?.items.find((i) => i.id === item.id)?.left ?? null;
          const quantity = quantityOf(selection, item);
          const setQuantity = (n: number) =>
            onChange((prev) => ({ ...prev, quantities: { ...prev.quantities, [item.id]: n } }));
          const stepper =
            config.settings.allow_quantity && on && maxQuantity(item) > item.min_quantity;
          const body = (
            <>
              {pickOne ? (
                <input
                  type="radio"
                  name="ac-item"
                  checked={on}
                  disabled={closed !== ''}
                  onChange={() => onChange((prev) => ({ ...prev, items: [item.id] }))}
                />
              ) : pickAny ? (
                <input
                  type="checkbox"
                  checked={on}
                  disabled={closed !== ''}
                  onChange={(e) => {
                    const checked = (e.target as HTMLInputElement).checked;
                    onChange((prev) => ({
                      ...prev,
                      items: checked
                        ? config.items
                            .map((i) => i.id)
                            .filter((id) => id === item.id || prev.items.includes(id))
                        : prev.items.filter((id) => id !== item.id),
                    }));
                  }}
                />
              ) : null}
              {item.image_url !== '' ? (
                <img class="ac-thumb" src={item.image_url} alt="" loading="lazy" />
              ) : null}
              <div class="ac-item-body">
                <span class="ac-item-name">{item.name}</span>
                {item.description !== '' ? (
                  <span class="ac-item-desc">{item.description}</span>
                ) : null}
                {item.recurring !== null && item.recurring.trial_days > 0 ? (
                  <span class="ac-ok">{fill(strings.trial, { n: item.recurring.trial_days })}</span>
                ) : null}
                {item.recurring !== null && item.recurring.setup_fee_minor > 0 ? (
                  <span class="ac-muted">
                    {strings.setupFee}: {money(item.recurring.setup_fee_minor)}
                  </span>
                ) : null}
                {closed !== '' ? (
                  <span class="ac-muted">{closed}</span>
                ) : on && left !== null && quantity > left ? (
                  <span class="ac-warn" role="status">
                    {strings.notEnoughSeats} {seatsText(strings, left)}.
                  </span>
                ) : left !== null ? (
                  <span class="ac-warn">{seatsText(strings, left)}</span>
                ) : null}
              </div>
              {stepper ? (
                <Stepper
                  item={item}
                  quantity={quantity}
                  left={left}
                  strings={strings}
                  onChange={setQuantity}
                />
              ) : null}
              {priceOf(item)}
            </>
          );
          const classes = `ac-item${on && (pickOne || pickAny) ? ' ac-item-on' : ''}${closed !== '' ? ' ac-item-off' : ''}${stepper ? ' ac-item-qty' : ''}`;
          return pickOne || pickAny ? (
            <label key={item.id} class={classes}>
              {body}
            </label>
          ) : (
            <div key={item.id} class={classes}>
              {body}
            </div>
          );
        })}
      </div>
    </section>
  );
}

function Stepper({
  item,
  quantity,
  left,
  strings,
  onChange,
}: {
  item: PublicCheckoutItem;
  quantity: number;
  left: number | null;
  strings: CheckoutStrings;
  onChange: (quantity: number) => void;
}) {
  const step = (direction: 1 | -1, label: string, sign: string) => {
    const next = steppedQuantity(item, quantity, direction, left);
    return (
      <button
        type="button"
        aria-label={label}
        disabled={next === quantity}
        onClick={(e) => {
          e.preventDefault();
          onChange(next);
        }}
      >
        {sign}
      </button>
    );
  };
  return (
    <span class="ac-stepper">
      {step(-1, strings.quantityLess, '−')}
      <input
        class="ac-qty"
        type="text"
        inputMode="numeric"
        aria-label={`${strings.quantity}: ${item.name}`}
        value={quantity}
        onClick={(e) => e.preventDefault()}
        onKeyDown={(e) => {
          // Enter confirms the quantity, it does not send the order.
          if (e.key === 'Enter') {
            e.preventDefault();
            (e.target as HTMLInputElement).blur();
          }
        }}
        onChange={(e) => {
          const input = e.target as HTMLInputElement;
          const next = typedQuantity(item, input.value, left);
          input.value = String(next);
          onChange(next);
        }}
      />
      {step(1, strings.quantityMore, '+')}
    </span>
  );
}
