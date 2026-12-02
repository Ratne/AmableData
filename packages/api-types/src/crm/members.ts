import { z } from 'zod';
import { idSchema, pageOf, pageQuerySchema } from './common';

export const membersQuerySchema = pageQuerySchema.extend({
  limit: z.coerce.number().int().min(1).max(50).default(50),
});

export const membersResponseSchema = pageOf(
  z.object({
    id: idSchema,
    name: z.string().nullable(),
    role: z.string(),
    email: z.string().optional().describe('Present only with users:manage.'),
  }),
);
