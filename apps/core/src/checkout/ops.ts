import type { CrmContext } from '../crm/context';
import * as stripe from '../commerce/stripe/account';
import * as bank from './bank-transfer';
import * as charges from './charges';
import * as checkouts from './checkouts';
import * as confirmation from './confirmation';
import * as connections from './connections';
import * as details from './details';
import * as holds from './holds';
import * as leads from './leads';
import * as offers from './offers';
import * as participants from './participants';
import * as sessions from './sessions';
import * as testMode from './test-mode';

/**
 * Checkout operations of the TenantDb (merged into `crmOps`). Synchronous,
 * one transaction per call: Stripe requests and secret decryption run in the
 * worker around them (gateway.ts, stripe/api.ts, renewals.ts).
 */
export const checkoutOps = {
  'checkouts.list': checkouts.listCheckouts,
  'checkouts.get': checkouts.getCheckout,
  'checkouts.create': checkouts.createCheckout,
  'checkouts.update': checkouts.updateCheckout,
  'checkouts.delete': checkouts.deleteCheckout,
  'checkouts.duplicate': checkouts.duplicateCheckout,
  'checkouts.setTestLink': testMode.setTestLink,
  // integrations (server-side conversions of paid orders)
  'checkoutConnections.list': connections.listCheckoutConnections,
  'checkoutConnections.get': connections.getCheckoutConnection,
  'checkoutConnections.forWorker': connections.checkoutConnectionForWorker,
  'checkoutConnections.create': connections.createCheckoutConnection,
  'checkoutConnections.update': connections.updateCheckoutConnection,
  'checkoutConnections.delete': connections.deleteCheckoutConnection,
  'checkoutConnections.paidOrder': connections.paidCheckoutOrder,
  'checkoutConnections.recordDelivery': connections.recordCheckoutDelivery,
  'checkouts.participantColumns': participants.participantColumns,
  'checkouts.participantRows': participants.participantRows,
  // public purchase flow
  'checkout.public': sessions.checkoutPublic,
  'checkout.availability': sessions.checkoutAvailability,
  'checkout.quote': sessions.checkoutQuote,
  'checkout.prepare': sessions.prepareCheckoutSession,
  'checkout.attachIntent': sessions.attachCheckoutIntent,
  'checkout.releaseIntentLock': sessions.releaseCheckoutIntentLock,
  'checkout.settleIntent': sessions.settleCheckoutIntent,
  'checkout.settleFree': sessions.settleFreeSession,
  'checkout.settleBankTransfer': sessions.settleBankTransfer,
  'checkout.flushSummary': bank.flushSummary,
  'checkout.dueSummaries': bank.dueSummaries,
  'checkout.summaryFailed': bank.summaryFailed,
  'checkout.dueConfirmations': confirmation.dueConfirmations,
  'checkout.confirmationFailed': confirmation.confirmationFailed,
  'checkout.dueSeatHolds': holds.dueSeatHolds,
  'checkout.finishSeatHold': holds.finishSeatHold,
  'checkout.completion': sessions.checkoutCompletion,
  'checkout.summary': details.purchaseSummary,
  'checkout.orderTexts': details.orderTexts,
  'checkout.expireSessions': sessions.expireCheckoutSessions,
  'checkout.captureLead': leads.captureCheckoutLead,
  'checkout.abandonLeads': leads.abandonCheckoutLeads,
  'checkout.offerState': offers.offerState,
  'checkout.offerPrepare': offers.prepareOfferCharge,
  'checkout.offerSettle': offers.settleOfferCharge,
  'checkout.offerDecline': offers.declineOffer,
  'checkout.offerNext': offers.offerNext,
  // private test link
  'checkout.testPrepare': testMode.prepareTestPurchase,
  'checkout.testOpen': testMode.openTest,
  'checkout.testCompletion': testMode.testCompletion,
  'checkout.testSettle': testMode.settleTest,
  'checkout.testSummary': testMode.testSummary,
  // Stripe account, webhooks and automatic renewals
  'stripe.account': stripe.stripeAccount,
  'stripe.renewalAccount': stripe.stripeRenewalAccount,
  'stripe.testAccount': stripe.stripeTestAccount,
  'stripe.saveTestAccount': stripe.saveStripeTestAccount,
  'stripe.clearTestAccount': stripe.clearStripeTestAccount,
  'stripe.settings': stripe.stripeSettings,
  'stripe.saveAccount': stripe.saveStripeAccount,
  'stripe.clearAccount': stripe.clearStripeAccount,
  'stripe.setManaged': stripe.setManagedPayments,
  'stripe.paymentDomainResult': stripe.recordPaymentDomain,
  'stripe.event': charges.applyStripeEvent,
  'stripe.refundPlan': charges.stripeRefundPlan,
  'stripe.refundPartStart': charges.stripeRefundPartStart,
  'stripe.refundSync': charges.syncStripeRefund,
  'commerce.chargesDue': charges.chargesDue,
  'commerce.prepareRenewalAttempt': charges.prepareRenewalAttempt,
  'commerce.chargeResult': charges.chargeResult,
} satisfies Record<string, (ctx: CrmContext, input: never) => unknown>;

/** Ops after which an automatic charge may have been scheduled or moved. */
export function affectsChargeSchedule(op: string): boolean {
  return (
    op === 'commerce.chargeResult' ||
    op === 'commerce.chargesDue' ||
    op === 'stripe.event' ||
    // A bank transfer recorded by hand sends the confirmation email.
    op === 'payments.record' ||
    op.startsWith('checkout.')
  );
}
