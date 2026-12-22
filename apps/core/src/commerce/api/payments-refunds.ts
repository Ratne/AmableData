import type { OpenAPIHono } from '@hono/zod-openapi';
import {
  createPaymentSchema,
  createRefundResultSchema,
  createRefundSchema,
  idParamSchema,
  listPaymentsQuerySchema,
  listRefundsQuerySchema,
  pageOf,
  pageQuerySchema,
  paymentSchema,
  refundSchema,
  stripeRefundPendingSchema,
} from '@amable/api-types';
import { audit, type AppEnv } from '../../middleware';
import { callCrm, crmRoute, json, jsonBody } from '../../crm/api/core';
import { refundOnStripe } from '../stripe/refunds';

export function registerPaymentsRefundsRoutes(app: OpenAPIHono<AppEnv>): void {
  const money = ['Payments and refunds'];
  app.openapi(
    crmRoute('orders:read', {
      method: 'get',
      path: '/orders/{id}/payments',
      tags: money,
      summary: 'Payments of an order',
      request: { params: idParamSchema, query: pageQuerySchema },
      responses: { 200: json(pageOf(paymentSchema), 'Payments, newest first') },
    }),
    async (c) =>
      c.json(
        await callCrm(c, 'payments.list', {
          ...c.req.valid('query'),
          order_id: c.req.valid('param').id,
        }),
        200,
      ),
  );
  app.openapi(
    crmRoute('orders:write', {
      method: 'post',
      path: '/orders/{id}/payments',
      tags: money,
      summary: 'Record a payment (manual or API; idempotent by transaction_id or idempotency_key)',
      description:
        'Succeeded payments are bounded by the open balance and emit `payment.recorded` (+ `order.paid` when settled). `status: failed` records a declined charge, emits `payment.failed` and moves the subscription to past_due. For Fatture in Cloud billed orders, a successful payment without `transaction_id` requires a UUID `idempotency_key`; reuse the same key and request data when retrying.',
      request: { params: idParamSchema, body: jsonBody(createPaymentSchema) },
      responses: { 201: json(paymentSchema, 'The payment') },
    }),
    async (c) =>
      c.json(
        await callCrm(c, 'payments.record', {
          orderId: c.req.valid('param').id,
          data: c.req.valid('json'),
        }),
        201,
      ),
  );
  app.openapi(
    crmRoute('orders:read', {
      method: 'get',
      path: '/payments',
      tags: money,
      summary: 'List payments across orders',
      request: { query: listPaymentsQuerySchema },
      responses: { 200: json(pageOf(paymentSchema), 'Payments, newest first') },
    }),
    async (c) => c.json(await callCrm(c, 'payments.list', c.req.valid('query')), 200),
  );
  app.openapi(
    crmRoute('orders:read', {
      method: 'get',
      path: '/payments/{id}',
      tags: money,
      summary: 'Get a payment',
      request: { params: idParamSchema },
      responses: { 200: json(paymentSchema, 'The payment') },
    }),
    async (c) => c.json(await callCrm(c, 'payments.get', c.req.valid('param')), 200),
  );
  app.openapi(
    crmRoute('orders:read', {
      method: 'get',
      path: '/orders/{id}/refunds',
      tags: money,
      summary: 'Refunds of an order',
      request: { params: idParamSchema, query: pageQuerySchema },
      responses: { 200: json(pageOf(refundSchema), 'Refunds, newest first') },
    }),
    async (c) =>
      c.json(
        await callCrm(c, 'refunds.list', {
          ...c.req.valid('query'),
          order_id: c.req.valid('param').id,
        }),
        200,
      ),
  );
  app.openapi(
    crmRoute('orders:refund', {
      method: 'post',
      path: '/orders/{id}/refunds',
      tags: money,
      summary:
        'Record a full or partial refund; `stripe: true` requires an idempotency key and refunds the card',
      description:
        'Manual refunds on a Fatture in Cloud billed order and all Stripe refunds require a UUID `idempotency_key`. Reuse the same key and request data when retrying. Stripe refunds return 202 while pending; the CRM records the refund and creates credit notes only after Stripe reports success.',
      request: { params: idParamSchema, body: jsonBody(createRefundSchema) },
      responses: {
        201: json(createRefundResultSchema, 'The succeeded refund'),
        202: json(stripeRefundPendingSchema, 'Stripe accepted the refund, awaiting confirmation'),
      },
    }),
    async (c) => {
      const orderId = c.req.valid('param').id;
      const { stripe, ...data } = c.req.valid('json');
      if (stripe === true) {
        const result = await refundOnStripe(c, orderId, data);
        if (result.status === 'pending') {
          await audit(c, 'commerce.stripe_refund_pending', {
            target: orderId,
            details: {
              amount_minor: result.amount_minor,
              stripe_refund_ids: result.pending_refund_ids.join(','),
            },
          });
          return c.json(result, 202);
        }
        await audit(c, 'commerce.stripe_refunded', {
          target: orderId,
          details: { amount_minor: result.refund.amount_minor },
        });
        return c.json(result, 201);
      }
      return c.json(await callCrm(c, 'refunds.record', { orderId, data }), 201);
    },
  );
  app.openapi(
    crmRoute('orders:read', {
      method: 'get',
      path: '/refunds',
      tags: money,
      summary: 'List refunds across orders',
      request: { query: listRefundsQuerySchema },
      responses: { 200: json(pageOf(refundSchema), 'Refunds, newest first') },
    }),
    async (c) => c.json(await callCrm(c, 'refunds.list', c.req.valid('query')), 200),
  );
  app.openapi(
    crmRoute('orders:read', {
      method: 'get',
      path: '/refunds/{id}',
      tags: money,
      summary: 'Get a refund',
      request: { params: idParamSchema },
      responses: { 200: json(refundSchema, 'The refund') },
    }),
    async (c) => c.json(await callCrm(c, 'refunds.get', c.req.valid('param')), 200),
  );
}
