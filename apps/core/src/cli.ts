// Operator commands.
//
//   account:set-password --email <address>   set a new password for an account and sign it out everywhere
//
// The password is read from NEW_PASSWORD or stdin, never from the command line, so it does not end up in shell
// history or the process list.
import { core, createDb } from '@selly/db';
import { and, eq, isNull } from '@selly/db/orm';
import { loadConfig } from './config';
import { hashPassword, PASSWORD_MAX, PASSWORD_MIN } from './modules/auth/password';
import { normalizeEmail } from './modules/auth/service';

const USAGE = `Usage:
  account:set-password --email <address>     (password from NEW_PASSWORD or stdin)`;

function arg(name: string): string | undefined {
  const i = process.argv.findIndex((a) => a === name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function readPassword(): Promise<string> {
  if (process.env.NEW_PASSWORD) return process.env.NEW_PASSWORD;
  if (process.stdin.isTTY) throw new Error('Set NEW_PASSWORD or pipe the password on stdin.');
  let data = '';
  for await (const chunk of process.stdin) data += chunk;
  return data.replace(/\r?\n$/, '');
}

async function main() {
  const [command] = process.argv.slice(2);
  const email = arg('--email');
  if (command !== 'account:set-password' || !email) {
    console.error(USAGE);
    process.exit(2);
  }

  const config = loadConfig();
  const { db, close } = createDb(config.DATABASE_URL);
  try {
    const password = await readPassword();
    if (password.length < PASSWORD_MIN || password.length > PASSWORD_MAX)
      throw new Error(`The password must have ${PASSWORD_MIN} to ${PASSWORD_MAX} characters.`);
    const [account] = await db
      .select({ id: core.vendorAccounts.id })
      .from(core.vendorAccounts)
      .where(eq(core.vendorAccounts.email, normalizeEmail(email as string)));
    if (!account) throw new Error(`No account has the email "${email}".`);
    await db
      .update(core.vendorAccounts)
      .set({ passwordHash: await hashPassword(password) })
      .where(eq(core.vendorAccounts.id, account.id));
    await db
      .update(core.vendorSessions)
      .set({ revokedAt: new Date() })
      .where(
        and(eq(core.vendorSessions.accountId, account.id), isNull(core.vendorSessions.revokedAt)),
      );
    await db.insert(core.auditLog).values({
      actor: 'operator:cli',
      action: 'password.set',
      target: account.id,
    });
    console.log('Password changed. Every session of this account was ended.');
  } catch (err) {
    console.error((err as Error).message);
    process.exitCode = 1;
  } finally {
    await close();
  }
}

void main();
