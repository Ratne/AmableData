import type { Migration } from '../types';

/**
 * Conditions of a form connection (`{ match, rules }` JSON, in clear: not a
 * secret). Additive: NULL means the connection runs for every submission, as before.
 */
export const t0039ConnectionConditions: Migration = {
  id: 39,
  name: 'connection_conditions',
  statements: [`ALTER TABLE form_connections ADD COLUMN conditions TEXT`],
};
