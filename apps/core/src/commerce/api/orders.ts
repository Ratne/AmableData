import { z, type OpenAPIHono } from '@hono/zod-openapi';
import {
  cancelOrderSchema,
  createOrderSchema,
  deletedResponseSchema,
  fattureInCloudDocumentSchema,
  idParamSchema,
  listFattureInCloudDocumentsQuerySchema,
  listOrdersQuerySchema,
  orderItemInputSchema,
  orderItemParamSchema,
  orderItemSchema,
  orderSchema,
  pageOf,
  releaseSeatsSchema,
  updateOrderSchema,
} from '@amable/api-types';
import type { AppEnv } from '../../middleware';
import { callCrm, crmRoute, json, jsonBody } from '../../crm/api/core';
import { audit } from '../../middleware';

const orderDocumentParamSchema = z.object({ id: z.string().min(1).max(64) });
const orderFattureInCloudDocumentParamSchema = z.object({
  id: z.string().min(1).max(64),
  documentId: z.string().min(1).max(64),
});
const retryFattureInCloudDocumentBody = z.strictObject({
  confirm_no_match: z.boolean().default(false),
  confirm_remote_correction: z.boolean().default(false),
});
const retryFattureInCloudDocumentResponse = z.object({ scheduled: z.literal(true) });

export function registerOrdersRoutes(app: OpenAPIHono<AppEnv>): void {
  const orders = ['Orders'];
  app.openapi(
    crmRoute('orders:read', {
      method: 'get',
      path: '/orders/{id}/fattureincloud-documents',
      tags: orders,
      summary: 'List Fatture in Cloud invoices and credit notes for an order',
      request: { params: orderDocumentParamSchema, query: listFattureInCloudDocumentsQuerySchema },
      responses: {
        200: json(pageOf(fattureInCloudDocumentSchema), 'Fatture in Cloud documents'),
      },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      return c.json(
        await callCrm(c, 'fattureincloud.orderDocuments', {
          orderId: id,
          ...c.req.valid('query'),
        }),
        200,
      );
    },
  );
  app.openapi(
    crmRoute('orders:read', {
      method: 'get',
      path: '/orders/{id}/fattureincloud-documents/{documentId}/pdf',
      tags: orders,
      summary: 'Download the private CRM copy of a Fatture in Cloud PDF',
      request: { params: orderFattureInCloudDocumentParamSchema },
      responses: {
        200: {
          description: 'Private PDF copy',
          content: {
            'application/pdf': {
              schema: z.string().openapi({ type: 'string', format: 'binary' }),
            },
          },
        },
      },
    }),
    async (c) => {
      const { id, documentId } = c.req.valid('param');
      const pdf = await callCrm(c, 'fattureincloud.orderPdf', {
        orderId: id,
        documentId,
      });
      const object = await c.env.FILES.get(pdf.key);
      if (object === null)
        return c.json({ error: 'not_found', message: 'PDF copy not found' }, 404);
      return new Response(object.body, {
        headers: {
          'content-type': 'application/pdf',
          'content-disposition': `attachment; filename="${pdf.filename}"`,
          'cache-control': 'private, no-store',
          'x-content-type-options': 'nosniff',
          'content-length': String(object.size),
        },
      });
    },
  );
  app.openapi(
    crmRoute('orders:write', {
      method: 'post',
      path: '/orders/{id}/fattureincloud-documents/{documentId}/retry',
      tags: orders,
      summary: 'Retry or reconcile a Fatture in Cloud document job',
      request: {
        params: orderFattureInCloudDocumentParamSchema,
        body: jsonBody(retryFattureInCloudDocumentBody),
      },
      responses: {
        200: json(retryFattureInCloudDocumentResponse, 'Document job scheduled'),
      },
    }),
    async (c) => {
      const { id, documentId } = c.req.valid('param');
      const { confirm_no_match, confirm_remote_correction } = c.req.valid('json');
      const result = await callCrm(c, 'fattureincloud.retryDocument', {
        orderId: id,
        documentId,
        confirmNoMatch: confirm_no_match,
        confirmRemoteCorrection: confirm_remote_correction,
      });
      await audit(c, 'fattureincloud.document.retry', {
        target: documentId,
        details: { confirm_no_match, confirm_remote_correction },
      });
      return c.json(result, 200);
    },
  );
  app.openapi(
    crmRoute('orders:write', {
      method: 'post',
      path: '/orders/{id}/fattureincloud-documents/{documentId}/refresh-sdi',
      tags: orders,
      summary: 'Refresh the SdI status of a Fatture in Cloud invoice',
      request: { params: orderFattureInCloudDocumentParamSchema },
      responses: {
        200: json(retryFattureInCloudDocumentResponse, 'SdI status refresh scheduled'),
      },
    }),
    async (c) => {
      const { id, documentId } = c.req.valid('param');
      const result = await callCrm(c, 'fattureincloud.refreshSdi', {
        orderId: id,
        documentId,
      });
      await audit(c, 'fattureincloud.document.sdi_refresh', { target: documentId });
      return c.json(result, 200);
    },
  );
  app.openapi(
    crmRoute('orders:read', {
      method: 'get',
      path: '/orders',
      tags: orders,
      summary: 'List orders, newest order date first',
      description:
        '`q` uses the full-text index (number, contact, items, SKUs, promo code, notes).',
      request: { query: listOrdersQuerySchema },
      responses: { 200: json(pageOf(orderSchema), 'A page of orders') },
    }),
    async (c) => c.json(await callCrm(c, 'orders.list', c.req.valid('query')), 200),
  );
  app.openapi(
    crmRoute('orders:write', {
      method: 'post',
      path: '/orders',
      tags: orders,
      summary: 'Create an order (manual or API; no checkout)',
      description:
        'Totals are computed server-side in integer minor units. Unless `status` is `draft`, the order is finalized: promo redemption recorded, invoice issued, `order.created` emitted.',
      request: { body: jsonBody(createOrderSchema) },
      responses: { 201: json(orderSchema, 'The order') },
    }),
    async (c) => c.json(await callCrm(c, 'orders.create', c.req.valid('json')), 201),
  );
  app.openapi(
    crmRoute('orders:read', {
      method: 'get',
      path: '/orders/{id}',
      tags: orders,
      summary: 'Get an order',
      request: { params: idParamSchema },
      responses: { 200: json(orderSchema, 'The order') },
    }),
    async (c) => c.json(await callCrm(c, 'orders.get', c.req.valid('param')), 200),
  );
  app.openapi(
    crmRoute('orders:write', {
      method: 'patch',
      path: '/orders/{id}',
      tags: orders,
      summary:
        'Update an order (drafts: everything; finalized: notes, owner, company, due date, custom fields)',
      request: { params: idParamSchema, body: jsonBody(updateOrderSchema) },
      responses: { 200: json(orderSchema, 'The order') },
    }),
    async (c) =>
      c.json(
        await callCrm(c, 'orders.update', {
          id: c.req.valid('param').id,
          data: c.req.valid('json'),
        }),
        200,
      ),
  );
  app.openapi(
    crmRoute('orders:write', {
      method: 'delete',
      path: '/orders/{id}',
      tags: orders,
      summary: 'Delete a draft order (finalized orders are cancelled instead)',
      request: { params: idParamSchema },
      responses: { 200: json(deletedResponseSchema, 'Deleted') },
    }),
    async (c) => c.json(await callCrm(c, 'orders.delete', c.req.valid('param')), 200),
  );
  app.openapi(
    crmRoute('orders:write', {
      method: 'post',
      path: '/orders/{id}/finalize',
      tags: orders,
      summary: 'Finalize a draft: issue the invoice and emit order.created',
      request: { params: idParamSchema },
      responses: { 200: json(orderSchema, 'The order') },
    }),
    async (c) => c.json(await callCrm(c, 'orders.finalize', c.req.valid('param')), 200),
  );
  app.openapi(
    crmRoute('orders:write', {
      method: 'post',
      path: '/orders/{id}/cancel',
      tags: orders,
      summary: 'Cancel an order holding no money (voids the invoice, releases the promo code)',
      request: { params: idParamSchema, body: jsonBody(cancelOrderSchema) },
      responses: { 200: json(orderSchema, 'The order') },
    }),
    async (c) =>
      c.json(
        await callCrm(c, 'orders.cancel', {
          id: c.req.valid('param').id,
          data: c.req.valid('json'),
        }),
        200,
      ),
  );
  app.openapi(
    crmRoute('orders:write', {
      method: 'post',
      path: '/orders/{id}/seats',
      tags: orders,
      summary: 'Free seats of an order',
      description:
        'Gives seats back to the capacity of their product, for example after a partial refund. `released` is the total of the line, not an increment: 0 takes the seats back. A full refund or a cancellation already frees them all.',
      request: { params: idParamSchema, body: jsonBody(releaseSeatsSchema) },
      responses: { 200: json(orderSchema, 'The order') },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const data = c.req.valid('json');
      const order = await callCrm(c, 'orders.releaseSeats', { id, data });
      await audit(c, 'orders.seats_released', {
        target: id,
        details: {
          number: order.number,
          seats: data.items.map((item) => `${item.item_id}:${String(item.released)}`).join(','),
        },
      });
      return c.json(order, 200);
    },
  );
  app.openapi(
    crmRoute('orders:read', {
      method: 'get',
      path: '/orders/{id}/items',
      tags: orders,
      summary: 'Lines of an order',
      request: { params: idParamSchema },
      responses: { 200: json(z.object({ data: z.array(orderItemSchema) }), 'Order lines') },
    }),
    async (c) => c.json(await callCrm(c, 'orders.items', c.req.valid('param')), 200),
  );
  app.openapi(
    crmRoute('orders:write', {
      method: 'post',
      path: '/orders/{id}/items',
      tags: orders,
      summary: 'Add a line to a draft order',
      request: { params: idParamSchema, body: jsonBody(orderItemInputSchema) },
      responses: { 201: json(orderSchema, 'The re-priced order') },
    }),
    async (c) =>
      c.json(
        await callCrm(c, 'orders.addItem', {
          id: c.req.valid('param').id,
          data: c.req.valid('json'),
        }),
        201,
      ),
  );
  app.openapi(
    crmRoute('orders:write', {
      method: 'delete',
      path: '/orders/{id}/items/{itemId}',
      tags: orders,
      summary: 'Remove a line from a draft order',
      request: { params: orderItemParamSchema },
      responses: { 200: json(orderSchema, 'The re-priced order') },
    }),
    async (c) => c.json(await callCrm(c, 'orders.removeItem', c.req.valid('param')), 200),
  );
}
