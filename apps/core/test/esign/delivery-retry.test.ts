import { expect, it } from 'vitest';
import type { EmailSendRequest } from '@amable/core';
import type { Env } from '../../src/env';
import { runEsignDue, type EsignCall } from '../../src/esign/runner';
import { hashSigningToken } from '../../src/esign/tokens';
import { configureSender, createMailWorld, TENANT_ID } from '../email/helpers';
import { signingToken, systemCall } from './helpers';

async function verifyAckRetry(retainPrevious: boolean) {
  const world = createMailWorld();
  await configureSender(world);
  const { crm, provider, queue } = world;
  world.deps.crm.esignDeliveryStates = async (deliveries) =>
    crm.op('esign.scheduledDeliveryStates', { deliveries: [...deliveries] });
  const template = crm.op('esign.templates.create', { data: { name: 'Receipt fixture' } });
  crm.op('esign.templates.setSource', {
    id: template.id,
    r2_key: 'fixture.pdf',
    filename: 'fixture.pdf',
    size: 1024,
    sha256: 'a'.repeat(64),
    pages: [{ width: 600, height: 800 }],
  });
  crm.op('esign.templates.setPageImage', {
    id: template.id,
    page: 0,
    image_key: 'fixture.png',
    image_type: 'image/png',
    source_sha256: 'a'.repeat(64),
  });
  crm.op('esign.templates.update', {
    id: template.id,
    data: {
      status: 'active',
      fields: [
        {
          id: 'sig',
          type: 'signature',
          party_id: 'first',
          page: 0,
          x: 0.1,
          y: 0.7,
          w: 0.3,
          h: 0.07,
        },
      ],
    },
  });
  const request = crm.op('esign.requests.create', {
    origin: 'api',
    template_id: template.id,
    expire_days: null,
    tenant: { id: TENANT_ID, slug: 'acme', name: 'Receipt fixture' },
    signers: [{ party_id: 'first', email: 'signer-ack@example.test' }],
  });
  let interrupted = false;
  const originalSecret = 'test-email-secret';
  const env = {
    EMAIL_TOKEN_SECRET: originalSecret,
    EDGE_ORIGIN: 'https://signing.example.test',
    EMAIL_SEND: {
      async send(email: EmailSendRequest) {
        queue.push(email);
      },
    },
  } as unknown as Env;
  const system = systemCall(crm);
  const call: EsignCall = (op, input) => {
    if (op === 'esign.markNotified' && !interrupted) {
      interrupted = true;
      throw new Error('test interruption after the queue accepted the invitation');
    }
    return system(op, input);
  };
  const due = () => runEsignDue(env, call, () => crm.clock.now);
  expect(await due()).toMatchObject({ failed: true });
  const original = queue[0]!;
  const originalToken = signingToken(original);
  const readSigner = () => crm.op('esign.requests.get', { id: request.id }).signers[0]!;
  expect(readSigner().sent_at).toBeNull();
  crm.op('contacts.update', {
    id: original.contactId,
    data: { emails: [{ email: 'new-primary@example.test' }] },
  });
  await world.drain();
  expect(provider.sent.map(({ to }) => to)).toEqual(['signer-ack@example.test']);
  if (retainPrevious) env.EMAIL_TOKEN_SECRET_PREVIOUS = originalSecret;
  env.EMAIL_TOKEN_SECRET = 'rotated-synthetic-key';
  crm.clock.now += 1_000;
  const signerId = request.signers[0]!.id;
  const signerFor = async (token: string) =>
    crm.op('esign.signer.view', {
      tokenHash: await hashSigningToken(token),
      tenantName: 'Receipt fixture',
      preferred: [],
    }).signer;
  if (!retainPrevious) {
    expect(await due()).toMatchObject({ failed: false, unavailableSigningTokens: 1 });
    expect(queue).toHaveLength(0);
    expect(provider.sent).toHaveLength(1);
    expect(readSigner().sent_at).toBeNull();
    expect(
      crm.op('esign.pinNotificationToken', {
        signerId,
        kind: 'invite',
        dueAt: Number(original.id.split('-').at(-1)),
        contactId: original.contactId,
        email: original.toEmail!,
        expectedTokenHash: await hashSigningToken(originalToken),
        tokenHash: await hashSigningToken('different-fixture-token'),
      }),
    ).toEqual({ pinned: false });
    expect((await signerFor(originalToken)).id).toBe(signerId);

    crm.op('esign.requests.remind', { id: request.id, signer_id: signerId });
    crm.clock.now += 1_000;
    expect(await due()).toMatchObject({ failed: false });
    expect(queue).toHaveLength(1);
    const intentional = queue[0]!;
    expect(intentional.id).not.toBe(original.id);
    expect(intentional.toEmail).toBe(original.toEmail);
    const intentionalToken = signingToken(intentional);
    expect(intentionalToken !== originalToken).toBe(true);
    expect((await signerFor(intentionalToken)).id).toBe(signerId);
    await world.drain();
    expect(provider.sent).toHaveLength(2);
    return;
  }
  expect(await due()).toMatchObject({ failed: false });
  const replay = queue[0]!;
  expect(replay.id).toBe(original.id);
  expect(signingToken(replay) === originalToken).toBe(true);
  expect(replay.toEmail).toBe(original.toEmail);
  expect((await signerFor(originalToken)).id).toBe(signerId);
  await world.drain();
  expect(provider.sent).toHaveLength(1);
  expect(
    crm
      .op('esign.requests.detail', { id: request.id })
      .events.filter(({ type }) => type === 'sent'),
  ).toHaveLength(1);

  const remind = { id: request.id, signer_id: request.signers[0]!.id };
  crm.op('esign.requests.remind', remind);
  crm.clock.now += 1_000;
  const supersede: EsignCall = (op, input) => {
    const result = system(op, input);
    if (op === 'esign.due') crm.op('esign.requests.remind', remind);
    return result;
  };
  expect(await runEsignDue(env, supersede, () => crm.clock.now)).toMatchObject({ failed: false });
  expect(queue).toHaveLength(0);
  crm.clock.now += 1_000;
  expect(await due()).toMatchObject({ failed: false });
  const reminder = queue[0]!;
  expect(reminder.id).toMatch(/^esign-reminder-/);
  expect(reminder.id).not.toBe(original.id);
  expect(signingToken(reminder) === originalToken).toBe(true);
  await world.drain();
  expect(provider.sent).toHaveLength(2);
}

it.each([
  { previous: 'authorized', retainPrevious: true },
  { previous: 'removed', retainPrevious: false },
])('recovers an acknowledgement loss with the previous secret $previous', ({ retainPrevious }) =>
  verifyAckRetry(retainPrevious),
);
