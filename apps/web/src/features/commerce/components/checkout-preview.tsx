import type { Product } from '@amable/api-types';
import type {
  CheckoutAvailability,
  CheckoutStrings,
  CheckoutDefinition,
  PublicCheckoutConfig,
  PublicCheckoutItem,
  CheckoutLocale,
} from '@amable/checkout';
import { CHECKOUT_STRINGS, quantityRulesOf } from '@amable/checkout';
import { CHECKOUT_WIDGET_BUNDLE } from '@amable/checkout/bundle';
import { WIDGET_STRINGS, type WidgetStrings } from '@amable/forms/strings';
import { useEffect, useRef, useState } from 'react';
import { useI18n } from '../../../i18n';
import { sanitizePreviewHtml } from '../../forms/components/preview';

interface WidgetApi {
  mount(
    el: HTMLElement,
    config: PublicCheckoutConfig,
    options: {
      preview: boolean;
      strings: CheckoutStrings;
      fieldStrings: WidgetStrings;
      availability: CheckoutAvailability;
    },
  ): void;
}

declare global {
  interface Window {
    amableCheckout?: WidgetApi;
  }
}

let loading: Promise<WidgetApi> | null = null;

/** The real embed bundle, loaded once as a blob script (allowed by the SPA's 'strict-dynamic' CSP). */
function loadWidget(): Promise<WidgetApi> {
  if (window.amableCheckout !== undefined) return Promise.resolve(window.amableCheckout);
  loading ??= new Promise<WidgetApi>((resolve, reject) => {
    const url = URL.createObjectURL(
      new Blob([CHECKOUT_WIDGET_BUNDLE], { type: 'text/javascript' }),
    );
    const script = document.createElement('script');
    script.src = url;
    script.async = true;
    script.onload = () => {
      URL.revokeObjectURL(url);
      if (window.amableCheckout !== undefined) resolve(window.amableCheckout);
      else reject(new Error('widget unavailable'));
    };
    script.onerror = () => reject(new Error('widget unavailable'));
    document.head.appendChild(script);
  }).catch((error: unknown) => {
    loading = null;
    throw error;
  });
  return loading;
}

/** The preview is always on sale: a closed checkout can still be designed. */
const OPEN = { opens_at: null, closes_at: null, before_message: '', after_message: '' };

/**
 * What the public endpoint would answer, built from the unsaved definition and
 * the catalog (list prices: taxes and promo codes only apply on the real page).
 */
export function previewCheckoutConfig(
  id: string,
  name: string,
  tenant: string,
  currency: string,
  definition: CheckoutDefinition,
  products: readonly Product[],
): PublicCheckoutConfig {
  const productById = new Map(products.map((p) => [p.id, p]));
  const planById = new Map(
    products.flatMap((p) => p.plans.map((plan) => [plan.id, { plan, product: p }] as const)),
  );
  const items = definition.items.flatMap((item): PublicCheckoutItem[] => {
    const rules = {
      ...quantityRulesOf(item, definition.participants),
      price_tiers: item.price_tiers,
      sales: OPEN,
    };
    if (item.kind === 'product') {
      const product = productById.get(item.ref_id);
      if (product === undefined) return [];
      return [
        {
          id: item.id,
          kind: 'product' as const,
          name: item.label || product.name,
          description: item.description,
          image_url: item.image_url,
          unit_price_minor: item.price_minor ?? product.price_minor,
          quantity: item.quantity,
          preselected: item.preselected,
          recurring: null,
          ...rules,
        },
      ];
    }
    const entry = planById.get(item.ref_id);
    if (entry === undefined) return [];
    return [
      {
        id: item.id,
        kind: 'plan' as const,
        name: item.label || `${entry.product.name} — ${entry.plan.name}`,
        description: item.description,
        image_url: item.image_url,
        unit_price_minor: item.price_minor ?? entry.plan.price_minor,
        quantity: item.quantity,
        preselected: item.preselected,
        recurring: {
          interval: entry.plan.interval,
          interval_count: entry.plan.interval_count,
          trial_days: entry.plan.trial_days,
          setup_fee_minor: entry.plan.setup_fee_minor,
        },
        ...rules,
      },
    ];
  });
  const bumps = definition.bumps.flatMap((bump) => {
    const product = productById.get(bump.product_id);
    if (product === undefined) return [];
    const price = bump.price_minor ?? product.price_minor;
    return [
      {
        id: bump.id,
        title: bump.title,
        description: bump.description,
        image_url: bump.image_url,
        skin: bump.skin,
        position: bump.position,
        color: bump.color,
        checked: bump.checked,
        unit_price_minor: price,
        regular_price_minor: product.price_minor > price ? product.price_minor : null,
        quantity: bump.quantity,
      },
    ];
  });
  const {
    allowed_domains: _domains,
    first_offer: firstOffer,
    offer_window_minutes: _window,
    sales,
    seats,
    confirmation_email: _email,
    ...settings
  } = definition.settings;
  void _domains;
  void _window;
  void _email;
  return {
    id,
    name,
    tenant,
    currency,
    items,
    bumps,
    fields: definition.fields.map((f) =>
      f.kind === 'html' ? { ...f, html: sanitizePreviewHtml(f.html) } : f,
    ),
    participants: definition.participants,
    contact: definition.contact,
    settings,
    sales: {
      ...OPEN,
      timezone: sales.timezone,
      sold_out_message: sales.sold_out_message,
      hold_minutes: definition.items.some(
        (i) => i.kind === 'product' && (productById.get(i.ref_id)?.capacity ?? null) !== null,
      )
        ? seats.hold_minutes
        : null,
    },
    live: false,
    test: false,
    style: definition.style,
    offers_enabled: firstOffer !== '',
    payments: {
      card: definition.payments.card,
      bank_transfer:
        definition.payments.bank_transfer.enabled &&
        definition.payments.bank_transfer.account_id !== '',
      card_flow: 'element',
      stripe_methods: definition.payments.stripe_methods,
    },
    stripe_publishable_key: null,
  };
}

/** Seats left as the page shows them, from the capacity of the products. */
export function previewAvailability(
  definition: CheckoutDefinition,
  products: readonly Product[],
): CheckoutAvailability {
  const { show, low_threshold } = definition.settings.seats;
  return {
    state: 'open',
    sold_out_bumps: [],
    items: definition.items.map((item) => {
      const product =
        item.kind === 'product' ? products.find((p) => p.id === item.ref_id) : undefined;
      if (product === undefined || product.capacity === null)
        return { id: item.id, state: 'open', left: null };
      const left = Math.max(
        0,
        product.capacity - (product.seats_sold ?? 0) - (product.seats_held ?? 0),
      );
      const shown = show === 'always' || (show === 'low' && left <= low_threshold);
      return {
        id: item.id,
        state: left < item.min_quantity ? 'sold_out' : 'open',
        left: shown ? left : null,
      };
    }),
  };
}

/** Live preview: the embed widget itself, mounted in preview mode (no network, no payment). */
export function CheckoutPreview({
  config,
  availability,
}: {
  config: PublicCheckoutConfig;
  availability: CheckoutAvailability;
}) {
  const { t, locale } = useI18n();
  const host = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(false);
  const serialized = JSON.stringify({ config, availability });

  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void loadWidget()
        .then((widget) => {
          if (!cancelled && host.current !== null) {
            const shown = JSON.parse(serialized) as {
              config: PublicCheckoutConfig;
              availability: CheckoutAvailability;
            };
            widget.mount(host.current, shown.config, {
              preview: true,
              availability: shown.availability,
              strings: CHECKOUT_STRINGS[locale as CheckoutLocale],
              fieldStrings: WIDGET_STRINGS[locale],
            });
          }
        })
        .catch(() => setFailed(true));
    }, 150);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [serialized]);

  if (failed)
    return <p className="text-sm text-muted-foreground">{t('checkout.preview.unavailable')}</p>;
  return <div ref={host} className="min-h-40" />;
}
