import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { migrate } from './migrate.mjs';
import { importOutline } from './import-outline.mjs';

test('migration replay and private draft course import preserve existing records', async () => {
  const db = new PGlite();
  // PGlite exposes simple-query mode for multi-statement migration files.
  const client = { query: (sql, args) => !args && sql.includes(';') ? db.exec(sql) : db.query(sql, args) };
  try {
    await migrate(client);
    await migrate(client);
    const outline = JSON.parse(await readFile(new URL('../../db/academy/digital-life-mastery.json', import.meta.url)));
    const owner = { id: 'qa-academy-owner', role: 'admin', status: 'active', accountStatus: 'active' };
    const id = await importOutline(client, owner, outline);
    assert.deepEqual((await db.query('SELECT status, visibility, estimated_minutes FROM academy.courses WHERE id=$1', [id])).rows,
      [{ status: 'draft', visibility: 'private', estimated_minutes: 1200 }]);
    const modules = await db.query('SELECT position,title FROM academy.modules WHERE course_id=$1 ORDER BY position', [id]);
    assert.deepEqual(modules.rows.map(row => row.title), outline.modules.map(([title]) => title));
    await assert.rejects(importOutline(client, owner, outline), { code: '23505' });
    await assert.rejects(importOutline(client, { ...owner, role: 'student' }, outline), /active tutor/);
    assert.equal((await db.query('SELECT * FROM academy.audit_events')).rows.length, 1);
    assert.equal((await db.query('SELECT * FROM academy.enrollments')).rows.length, 0);
  } finally {
    await db.close();
  }
});
