import { randomBytes } from "node:crypto";

import { apiKey } from "@better-auth/api-key";
import { betterAuth } from "better-auth";
import type { BetterAuthPlugin } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { createAuthEndpoint, sessionMiddleware } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { eq } from "drizzle-orm";

import { getDb } from "./db";
import * as schema from "./schema";

// The seeded user. Local test credentials, printed in the README; not a secret.
export const DEMO_USER = {
  name: "Demo User",
  email: "demo@example.com",
  password: "demo-password",
};

/**
 * An API key: 64 hex characters by default. The plugin's own keys are letters only, and the
 * recorder links a value from a response to a later request only when it has a letter and a digit.
 */
const generateKey = ({
  length,
  prefix,
}: {
  length: number;
  prefix: string | undefined;
}): string =>
  `${prefix ?? ""}${randomBytes(Math.ceil(length / 2))
    .toString("hex")
    .slice(0, length)}`;

/**
 * Gives the caller a new session and deletes the one it came with, as Better Auth itself does when a
 * password is changed. Better Auth's own renewal (session.updateAge) moves the expiry and sends the
 * same cookie value again, which is no change at all to a script that kept the first cookie.
 * Server only: it has no URL. lib/http.ts calls it, and only when AUTH_ROTATE_SESSION=on.
 */
const sessionRotation = () =>
  ({
    id: "session-rotation",
    endpoints: {
      rotateSession: createAuthEndpoint(
        "/session-rotation/rotate",
        {
          method: "POST",
          use: [sessionMiddleware],
          metadata: { SERVER_ONLY: true },
        },
        async (ctx) => {
          const { session, user } = ctx.context.session;
          const fresh = await ctx.context.internalAdapter.createSession(
            user.id
          );
          await ctx.context.internalAdapter.deleteSession(session.token);
          await setSessionCookie(ctx, { session: fresh, user });
          return ctx.json({ token: fresh.token });
        }
      ),
    },
  }) satisfies BetterAuthPlugin;

// The cookie-signing secret and the site URL come from BETTER_AUTH_SECRET and BETTER_AUTH_URL.
// AUTH_RATE_LIMIT=off turns Better Auth's rate limit off, for tests that sign in many times.
const createAuth = () => {
  return betterAuth({
    database: drizzleAdapter(getDb(), { provider: "sqlite", schema }),
    emailAndPassword: { enabled: true },
    ...(process.env.AUTH_RATE_LIMIT === "off"
      ? { rateLimit: { enabled: false } }
      : {}),
    // Keys are made, listed and deleted with the session cookie, under /api/auth/api-key. lib/http.ts checks them.
    // The plugin's default of 10 requests a day for one key is off: this is a site to run scripts against.
    plugins: [
      apiKey({
        customKeyGenerator: generateKey,
        rateLimit: { enabled: false },
      }),
      sessionRotation(),
    ],
    telemetry: { enabled: false },
  });
};

type Auth = ReturnType<typeof createAuth>;
const cache = globalThis as { demoAuth?: Auth };

export const getAuth = (): Auth => {
  cache.demoAuth ??= createAuth();
  return cache.demoAuth;
};

/** Creates the demo user on first start. Does nothing when it already exists. */
const seedDemoUser = async (): Promise<void> => {
  const existing = getDb()
    .select({ id: schema.user.id })
    .from(schema.user)
    .where(eq(schema.user.email, DEMO_USER.email))
    .get();
  if (existing) {
    return;
  }
  await getAuth().api.signUpEmail({ body: DEMO_USER });
};

/**
 * Called once when the server starts: opens the database (which applies migrations) and seeds the demo user.
 * A database that cannot be opened stops the server, so a damaged file is never served or overwritten.
 */
export const prepareServer = async (): Promise<void> => {
  try {
    await seedDemoUser();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
};
