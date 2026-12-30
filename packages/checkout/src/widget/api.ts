import { TEST_PARAM } from '../gateway';
import type {
  AddressSuggestion,
  CheckoutAvailability,
  CompleteResult,
  LeadPayloadInput,
  OfferActionResult,
  OfferState,
  PublicCheckoutConfig,
  PurchaseSummary,
  Quote,
  SelectionInput,
  SessionPayloadInput,
  SessionResult,
} from '../public';
import type { CheckoutLocale, CheckoutStrings } from '../strings';
import type { WidgetStrings } from '@amable/forms/strings';

/** HTTP client of the edge checkout routes (same origin as the script). */

export interface ApiFailure {
  readonly status: number;
  readonly error: string;
  readonly message: string;
  readonly details: ReadonlyArray<{ path: string; message: string }>;
}

export type ApiResult<T> = { ok: true; value: T } | { ok: false; failure: ApiFailure };

export interface CheckoutWidgetStrings {
  checkout: CheckoutStrings;
  forms: WidgetStrings;
}

async function call<T>(url: string, body?: unknown): Promise<ApiResult<T>> {
  try {
    const response = await fetch(url, {
      method: body === undefined ? 'GET' : 'POST',
      credentials: 'omit',
      headers: {
        accept: 'application/json',
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const parsed = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (response.ok) return { ok: true, value: parsed as T };
    return {
      ok: false,
      failure: {
        status: response.status,
        error: typeof parsed['error'] === 'string' ? parsed['error'] : 'error',
        message: typeof parsed['message'] === 'string' ? parsed['message'] : '',
        details: Array.isArray(parsed['details'])
          ? (parsed['details'] as ApiFailure['details'])
          : [],
      },
    };
  } catch {
    return { ok: false, failure: { status: 0, error: 'network', message: '', details: [] } };
  }
}

/** Raised when the widget needs new strings: browsers keep the old answer for an hour. */
const STRINGS_VERSION = 2;

export class CheckoutApi {
  constructor(
    readonly base: string,
    readonly tenant: string,
    /** Token of the private test link; empty: the live checkout. */
    readonly test = '',
  ) {}

  private withTest<T extends object>(body: T): T & { test?: string } {
    return this.test === '' ? body : { ...body, test: this.test };
  }

  private testQuery(): string {
    return this.test === '' ? '' : `?${TEST_PARAM}=${encodeURIComponent(this.test)}`;
  }

  private url(path: string): string {
    return `${this.base}/c/${encodeURIComponent(this.tenant)}/${path}`;
  }

  private checkoutUrl(id: string, path: string): string {
    return this.url(`${encodeURIComponent(id)}/${path}`);
  }

  config(id: string): Promise<ApiResult<PublicCheckoutConfig>> {
    return call(this.checkoutUrl(id, `config${this.testQuery()}`));
  }

  /** `token`: purchase being paid, whose seats are still the buyer's. */
  availability(id: string, token = ''): Promise<ApiResult<CheckoutAvailability>> {
    return token === ''
      ? call(this.checkoutUrl(id, `availability${this.testQuery()}`))
      : call(this.checkoutUrl(id, 'availability'), this.withTest({ token }));
  }

  /** Purchase of the thank-you page, read with its own token. */
  summary(token: string): Promise<ApiResult<PurchaseSummary>> {
    return call(this.url('session/summary'), { token });
  }

  strings(locale: CheckoutLocale): Promise<ApiResult<CheckoutWidgetStrings>> {
    return call(
      this.url(`strings?locale=${encodeURIComponent(locale)}&v=${String(STRINGS_VERSION)}`),
    );
  }

  quote(
    id: string,
    selection: SelectionInput,
    promoCode: string,
    paymentMethod: 'card' | 'bank_transfer',
  ): Promise<ApiResult<Quote>> {
    return call(
      this.checkoutUrl(id, 'quote'),
      this.withTest({ selection, promo_code: promoCode, payment_method: paymentMethod }),
    );
  }

  session(id: string, payload: SessionPayloadInput): Promise<ApiResult<SessionResult>> {
    return call(this.checkoutUrl(id, 'session'), this.withTest(payload));
  }

  /** Abandoned cart: the buyer typed the email. Fire and forget. */
  lead(id: string, payload: LeadPayloadInput): Promise<ApiResult<{ ok: true }>> {
    return call(this.checkoutUrl(id, 'lead'), payload);
  }

  address(
    id: string,
    q: string,
    country: string,
    lang: string,
  ): Promise<ApiResult<{ data: AddressSuggestion[]; attribution?: string | null }>> {
    return call(this.checkoutUrl(id, 'address'), this.withTest({ q, country, lang }));
  }

  complete(token: string): Promise<ApiResult<CompleteResult>> {
    return call(this.url('session/complete'), { token });
  }

  offer(token: string): Promise<ApiResult<OfferState>> {
    return call(this.url('session/offer'), { token });
  }

  /** `returnUrl`: where Stripe Checkout comes back after paying the offer (Managed Payments). */
  offerAction(
    action: 'accept' | 'confirm' | 'decline',
    token: string,
    offerKey: string,
    returnUrl = '',
  ): Promise<ApiResult<OfferActionResult>> {
    return call(this.url(`session/${action}`), {
      token,
      offer_key: offerKey,
      return_url: returnUrl,
    });
  }

  /** The offer page is being closed: the bank transfer summary email goes out now. */
  flush(token: string): void {
    try {
      navigator.sendBeacon(this.url('session/flush'), JSON.stringify({ token }));
    } catch {
      // best effort: the email still goes out after the idle time
    }
  }

  /** Hosted post-purchase offer page (offers without their own page). */
  offerPage(): string {
    return this.url('offer');
  }
}
