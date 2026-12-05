import pg from 'pg';

let pool;

export function academyDatabase() {
  const connectionString = process.env.ACADEMY_DATABASE_URL;
  if (!connectionString) throw new AcademyError(503, 'Academy storage has not been configured.');
  if (!pool) {
    pool = new pg.Pool({ connectionString, max: 3, connectionTimeoutMillis: 5000, idleTimeoutMillis: 10000 });
    pool.on('error', () => console.error('Academy database connection interrupted.'));
  }
  return pool;
}

export class AcademyError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export async function transaction(db, operation) {
  const client = await db.connect();
  let discard = false;
  try {
    await client.query('BEGIN');
    const result = await operation(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch {
      discard = true;
    }
    throw error;
  } finally {
    client.release(discard);
  }
}
