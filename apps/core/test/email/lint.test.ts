import { lintEmailDocument } from '@amable/email-render';
import { expect, it } from 'vitest';
import { sampleDoc } from './helpers';

it('accepts the email fixture used by the REST and delivery tests', () => {
  expect(lintEmailDocument(sampleDoc(), { subject: 'Hi' })).toEqual([]);
});
