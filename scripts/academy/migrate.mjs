import { readdir, readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import pg from 'pg';

const directory = new URL('../../db/academy/', import.meta.url);

export async function migrate(client) {
  await client.query('BEGIN');
  try {
    await client.query("SELECT pg_advisory_xact_lock(hashtext('mspixelpulse.academy.migrations'))");
    await client.query('CREATE SCHEMA IF NOT EXISTS academy');
    await client.query('CREATE TABLE IF NOT EXISTS academy.schema_migrations (filename text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())');
    const files = (await readdir(directory)).filter(name => /^\d+_.*\.sql$/.test(name)).sort();
    for (const name of files) {
      const sql = await readFile(new URL(name, directory), 'utf8');
      const checksum = createHash('sha256').update(sql).digest('hex');
      const { rows } = await client.query('SELECT checksum FROM academy.schema_migrations WHERE filename = $1', [name]);
      if (rows.length && rows[0].checksum !== checksum) throw new Error('Migration checksum mismatch');
      if (rows.length) continue;
      await client.query(sql);
      await client.query('INSERT INTO academy.schema_migrations(filename,checksum) VALUES ($1,$2)', [name, checksum]);
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const url = process.env.ACADEMY_MIGRATION_DATABASE_URL;
  if (!url) throw new Error('Set ACADEMY_MIGRATION_DATABASE_URL for the intended Academy database');
  const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: 10000 });
  try {
    await client.connect();
    await migrate(client);
    console.log('Academy migrations applied.');
  } catch (error) {
    console.error('Academy migration failed.', error.code || error.name);
    process.exitCode = 1;
  } finally {
    await client.end();
  }
}
