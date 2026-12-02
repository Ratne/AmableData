import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { login } from '../helpers/harness';
import { createEmailMcpHarness } from '../mcp/email-helpers';
import { sampleDoc } from './helpers';

const endpoint = '/api/v2/t/acme/email/preview';
const workspaceAsset = 'https://assets.example.test/m/acme/01TESTIMAGEAAAAAAAAAAAAAAA.png';
const otherWorkspaceAsset = 'https://assets.example.test/m/other/01TESTIMAGEAAAAAAAAAAAAAAA.png';
const externalAsset = 'https://images.example.test/test.png';
const text = (value: string) => ({ type: 'text', text: value });
const image = (src: string) => ({ type: 'image', attrs: { src, alt: 'Logo' } });

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(() => {
      throw new Error('Email preview must stay local');
    }),
  );
});

afterEach(() => {
  try {
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});

it('renders inline documents, templates and the effective content of broadcasts', async () => {
  const { h, creator, world } = await createEmailMcpHarness();
  const owner = await login(h, creator.email);
  const body = {
    type: 'doc' as const,
    content: [
      { type: 'emailPreheader', attrs: { text: 'News for {{ contact.first_name }}' } },
      { type: 'paragraph', content: [text('Welcome to the workspace')] },
    ],
  };
  const template = await world.op('templates.create', {
    name: 'Welcome',
    subject: 'Template subject',
    body,
    createdBy: creator.id,
  });
  const broadcast = await world.op('broadcasts.create', {
    name: 'Announcement',
    template_id: template.id,
    subject: 'Broadcast subject',
    createdBy: creator.id,
    track_opens: true,
  });
  const idempotency = { 'idempotency-key': 'email-preview-fixture' };
  expect(await owner.request('POST', endpoint, { template_id: template.id }, idempotency)).toMatchObject({
    status: 200,
    body: {
      ok: true,
      subject: 'Template subject',
      text: expect.stringContaining('Welcome'),
      html: null,
    },
  });
  expect(await owner.request('POST', endpoint, { broadcast_id: broadcast.id }, idempotency)).toMatchObject({
    status: 200,
    body: { ok: true, subject: 'Broadcast subject', html: null },
  });
  const contactId = world.contact({ given: 'Ada' });
  const inline = await owner.post(endpoint, {
    subject: 'Hello {{ contact.first_name }}',
    contact_id: contactId,
    body,
    parts: ['html'],
  });
  expect(inline).toMatchObject({
    status: 200,
    body: {
      ok: true,
      subject: 'Hello Ada',
      preheader: 'News for Ada',
      text: null,
      html: expect.stringContaining('Welcome'),
      contact_id: contactId,
    },
  });
  expect(inline.body.html_bytes).toBe(new TextEncoder().encode(String(inline.body.html)).length);
  expect(world.queue).toEqual([]);
  expect(world.provider.sent).toEqual([]);
});

it('reports positioned Liquid errors and does not render private fields for a restricted key', async () => {
  const { connect, h, creator, world } = await createEmailMcpHarness();
  const owner = await login(h, creator.email);
  await owner.post('/api/v2/t/acme/customFields/contacts', {
    key: 'secret_reference',
    label: 'Sensitive fixture',
    type: 'TEXT',
    sensitive: true,
  });
  const contact = await owner.post('/api/v2/t/acme/contacts', {
    given_name: 'Ada',
    custom_fields: { secret_reference: 'SYNTHETIC-PRIVATE-1234' },
  });
  expect(contact.status).toBe(201);
  const call = await connect(['broadcasts:read', 'contacts:read']);
  const contents = {
    subject: '{{ contact.custom.secret_reference }} {{ contact.typo }}',
    body: sampleDoc(),
    contact_id: contact.body.id,
    parts: ['text', 'html'],
  };
  const masked = await call('preview_email', { body: contents });
  expect(masked).toMatchObject({
    isError: false,
    data: { ok: true, unknown: ['contact.typo'], subject: expect.stringMatching(/^\*+1234$/) },
  });
  expect(JSON.stringify(masked)).not.toContain('SYNTHETIC-PRIVATE');
  const broken = await call('preview_email', {
    body: { ...contents, subject: '{{ contact.first_name | no_such_filter }}' },
  });
  expect(broken).toMatchObject({
    isError: false,
    data: {
      ok: false,
      issues: expect.arrayContaining([
        expect.objectContaining({ code: 'invalid_liquid', part: 'subject', line: 1, column: 1 }),
      ]),
    },
  });
  const limited = await connect(['broadcasts:read']);
  const denied = await limited('preview_email', { body: contents });
  expect(denied).toMatchObject({
    isError: true,
    data: { status: 403, error: 'forbidden', missing: ['contacts:read'] },
  });
  expect(world.queue).toEqual([]);
  expect(world.provider.sent).toEqual([]);
});

it('blocks external resources in the existing Liquid HTML preview only for restricted agent credentials', async () => {
  const { h, creator, connect, world } = await createEmailMcpHarness();
  h.env.EDGE_ORIGIN = 'https://assets.example.test';
  const template = `<img src="${workspaceAsset}"><img src="${otherWorkspaceAsset}"><img src="${externalAsset}">`;
  const body = { template, format: 'html' };
  const operation = { id: 'email.post_liquid_preview', body };
  const call = await connect(['broadcasts:read', 'contacts:read']);
  const restricted = await call('call_operation', operation);
  expect(restricted).toMatchObject({
    isError: false,
    data: { ok: true, output: `<img src="${workspaceAsset}">` },
  });
  const owner = await login(h, creator.email);
  expect(await owner.post('/api/v2/t/acme/liquid/preview', body)).toMatchObject({
    status: 200,
    body: { ok: true, output: template },
  });
  expect(world.queue).toEqual([]);
  expect(world.provider.sent).toEqual([]);
});

it('keeps content and layout while excluding unverified style functions from restricted previews', async () => {
  const { connect, h, creator } = await createEmailMcpHarness();
  const template =
    '<p style="width: 200px; color: rgb(20, 30, 40); background: unverified(example)">Preview fixture</p>';
  const body = { template, format: 'html' };
  const call = await connect(['broadcasts:read', 'contacts:read']);
  const result = await call('call_operation', { id: 'email.post_liquid_preview', body });
  expect(result).toMatchObject({
    isError: false,
    data: {
      ok: true,
      output: '<p style="width: 200px; color: rgb(20, 30, 40)">Preview fixture</p>',
    },
  });
  const owner = await login(h, creator.email);
  expect(await owner.post('/api/v2/t/acme/liquid/preview', body)).toMatchObject({
    status: 200,
    body: { ok: true, output: template },
  });
});

it('removes external images after Liquid renders the full email and keeps workspace assets', async () => {
  const { h, connect, world } = await createEmailMcpHarness();
  h.env.EDGE_ORIGIN = 'https://assets.example.test';
  const contact = world.crm.op('contacts.create', { given_name: 'Ada', website: externalAsset });
  const body = {
    type: 'doc',
    content: [
      image(workspaceAsset),
      image(otherWorkspaceAsset),
      image('{{ contact.website }}'),
      { type: 'liquidRaw', attrs: { code: `<img src="${externalAsset}">` } },
    ],
  };
  const call = await connect(['broadcasts:read', 'contacts:read']);
  const result = await call('preview_email', {
    body: { subject: 'Hello', body, parts: ['html'], contact_id: contact.id },
  });
  expect(result).toMatchObject({
    isError: false,
    data: {
      ok: true,
      html: expect.stringContaining(workspaceAsset),
      issues: expect.arrayContaining([
        expect.objectContaining({ code: 'external_resource_blocked' }),
      ]),
    },
  });
  expect(result.data.html).not.toContain(externalAsset);
  expect(result.data.html).not.toContain(otherWorkspaceAsset);
  expect(world.queue).toEqual([]);
  expect(world.provider.sent).toEqual([]);
});
