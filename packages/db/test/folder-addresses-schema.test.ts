import { DatabaseSync } from 'node:sqlite';
import { expect, it } from 'vitest';
import { tenantMigrations } from '../src/migrations/tenant/index';
import { runMigrations } from '../src/runner/runner';
import { createNodeSqliteMigrationStore } from './node-sqlite-store';

it('keeps the workspace links of the pages that already had a domain (migration 0047)', async () => {
  const db = new DatabaseSync(':memory:');
  const store = createNodeSqliteMigrationStore(db, {
    migrationsTable: 'do_migrations',
    metaTable: 'tenant_meta',
  });
  await runMigrations(
    store,
    tenantMigrations.filter(({ id }) => id < 47),
  );
  const insert = db.prepare(
    `INSERT INTO page_pages (id, title, path, host, status, kind, draft, created_at, updated_at, deleted_at)
     VALUES (?, ?, ?, ?, ?, ?, '{}', 0, 0, ?)`,
  );
  for (const [id, path, host, status, kind, deleted] of [
    // `/p/<slug>/grazie` showed the first domain in alphabetical order.
    ['second', '/grazie', 'b.example', 'published', 'page', null],
    ['first', '/grazie', 'a.example', 'published', 'page', null],
    ['alone', '/uno', 'a.example', 'published', 'page', null],
    ['plain', '/due', null, 'published', 'page', null],
    ['draft', '/tre', 'a.example', 'draft', 'page', null],
    ['trash', '/quattro', 'a.example', 'published', 'page', 1],
    ['template', '/cinque', 'a.example', 'published', 'template', null],
  ] as const) {
    insert.run(id, id, path, host, status, kind, deleted);
  }
  await runMigrations(store, tenantMigrations);
  expect(db.prepare('SELECT host, path, page_id FROM page_redirects ORDER BY path').all()).toEqual([
    { host: '', path: '/grazie', page_id: 'first' },
    { host: '', path: '/uno', page_id: 'alone' },
  ]);
});
