// Runs the SQL read on stdin against the database given as argument, then exits; for the demo seed scripts
// (demo-shop.mts, demo-shop-en.mts), so they need no psql. Dev and demo only.
//   node scripts/run-sql.mjs postgres://... < file.sql
import pg from 'pg';

let sql = '';
for await (const chunk of process.stdin) sql += chunk;
const client = new pg.Client({ connectionString: process.argv[2] });
await client.connect();
try {
  // One simple query: several statements, run in one implicit transaction, stopping at the first error.
  await client.query(sql);
} finally {
  await client.end();
}
