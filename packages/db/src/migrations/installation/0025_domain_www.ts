import type { Migration } from '../types';

/**
 * A first-level domain comes with its `www.` in the same row: state of the
 * `www.` hostname (`pending` | `verified` | `failed`) and its last problem.
 */
export const m0025DomainWww: Migration = {
  id: 25,
  name: 'domain_www',
  statements: [
    `ALTER TABLE domains ADD COLUMN www_status TEXT NOT NULL DEFAULT 'pending'`,
    `ALTER TABLE domains ADD COLUMN www_error TEXT`,
  ],
};
