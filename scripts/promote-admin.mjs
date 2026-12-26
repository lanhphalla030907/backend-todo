#!/usr/bin/env node
/**
 * Grants or revokes the ADMIN role for an existing user by email.
 *
 * Usage:
 *   npm run admin:promote -- user@example.com
 *   npm run admin:demote -- user@example.com
 */
import 'dotenv/config';
import pg from 'pg';

const [, , action, email] = process.argv;

if ((action !== 'promote' && action !== 'demote') || !email) {
  console.error('Usage: node scripts/promote-admin.mjs <promote|demote> <email>');
  process.exit(1);
}

const client = new pg.Client({ connectionString: process.env.DATABASE_URL });

try {
  await client.connect();
  const normalizedEmail = email.trim().toLowerCase();
  const role = action === 'promote' ? 'ADMIN' : 'USER';
  const result = await client.query(
    `UPDATE "users" SET "role" = $1::"Role" WHERE "email" = $2 RETURNING "email", "role"`,
    [role, normalizedEmail],
  );

  if (result.rowCount === 0) {
    console.error(`No user found with email ${normalizedEmail}`);
    process.exitCode = 1;
    return;
  }

  console.log(`Updated ${result.rows[0].email} to ${result.rows[0].role}`);
} finally {
  await client.end();
}
