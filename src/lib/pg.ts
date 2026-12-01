import { Pool, type QueryResultRow } from 'pg';

const globalForPg = globalThis as unknown as { pgPool?: Pool };

const createPool = () => {
  const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    connectionTimeoutMillis: 10_000,
  });
  // An idle client dropped by the server emits 'error' on the pool; unhandled, it kills the process.
  pool.on('error', (error) => console.error('Postgres idle client error:', error.message));
  return pool;
};

export const pgPool = globalForPg.pgPool || createPool();

if (process.env.NODE_ENV !== 'production') {
  globalForPg.pgPool = pgPool;
}

export async function pgQuery<T extends QueryResultRow = QueryResultRow>(text: string, params: unknown[] = []) {
  return pgPool.query<T>(text, params);
}
