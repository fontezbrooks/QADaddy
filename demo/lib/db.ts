import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";

import * as schema from "./schema";

const DEFAULT_DATABASE_FILE = "demo.db";
const MIGRATIONS_FOLDER = "drizzle";

export type Db = BetterSQLite3Database<typeof schema>;

// Kept on globalThis so a dev-server reload reuses the open connection.
const cache = globalThis as { demoDb?: Db };

const open = (): Db => {
  // Relative paths are relative to the folder the server is started in (demo/).
  const file = process.env.DATABASE_FILE ?? DEFAULT_DATABASE_FILE;
  try {
    const sqlite = new Database(file);
    sqlite.pragma("foreign_keys = ON");
    const db = drizzle(sqlite, { schema });
    // Creates or updates the tables from the SQL files in drizzle/. Does nothing when up to date.
    migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
    return db;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Could not open database file ${file}: ${reason}. Fix or delete it.`,
      { cause: error }
    );
  }
};

/** The database, opened and migrated on first use (so `next build` never touches it). */
export const getDb = (): Db => {
  cache.demoDb ??= open();
  return cache.demoDb;
};
