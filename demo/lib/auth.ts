import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { eq } from 'drizzle-orm';
import { getDb } from './db';
import * as schema from './schema';

// The seeded user. Local test credentials, printed in the README; not a secret.
export const DEMO_USER = { name: 'Demo User', email: 'demo@example.com', password: 'demo-password' };

// The cookie-signing secret and the site URL come from BETTER_AUTH_SECRET and BETTER_AUTH_URL.
// AUTH_RATE_LIMIT=off turns Better Auth's rate limit off, for tests that sign in many times.
function createAuth() {
  return betterAuth({
    database: drizzleAdapter(getDb(), { provider: 'sqlite', schema }),
    emailAndPassword: { enabled: true },
    ...(process.env.AUTH_RATE_LIMIT === 'off' ? { rateLimit: { enabled: false } } : {}),
    telemetry: { enabled: false },
  });
}

type Auth = ReturnType<typeof createAuth>;
const cache = globalThis as { demoAuth?: Auth };

export function getAuth(): Auth {
  cache.demoAuth ??= createAuth();
  return cache.demoAuth;
}

/** Creates the demo user on first start. Does nothing when it already exists. */
async function seedDemoUser(): Promise<void> {
  const existing = getDb().select({ id: schema.user.id }).from(schema.user).where(eq(schema.user.email, DEMO_USER.email)).get();
  if (existing) return;
  await getAuth().api.signUpEmail({ body: DEMO_USER });
}

/**
 * Called once when the server starts: opens the database (which applies migrations) and seeds the demo user.
 * A database that cannot be opened stops the server, so a damaged file is never served or overwritten.
 */
export async function prepareServer(): Promise<void> {
  try {
    await seedDemoUser();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
