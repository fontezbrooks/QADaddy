import { integer, real, sqliteTable, text, unique } from 'drizzle-orm/sqlite-core';

// ---------- Better Auth tables (field names are fixed by Better Auth) ----------

const timestamps = {
  createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
  updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull(),
};

export const user = sqliteTable('user', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  email: text('email').notNull().unique(),
  emailVerified: integer('email_verified', { mode: 'boolean' }).notNull().default(false),
  image: text('image'),
  ...timestamps,
});

const userId = () => text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' });

export const session = sqliteTable('session', {
  id: text('id').primaryKey(),
  expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull(),
  token: text('token').notNull().unique(),
  ipAddress: text('ip_address'),
  userAgent: text('user_agent'),
  userId: userId(),
  ...timestamps,
});

export const account = sqliteTable('account', {
  id: text('id').primaryKey(),
  accountId: text('account_id').notNull(),
  providerId: text('provider_id').notNull(),
  userId: userId(),
  accessToken: text('access_token'),
  refreshToken: text('refresh_token'),
  idToken: text('id_token'),
  accessTokenExpiresAt: integer('access_token_expires_at', { mode: 'timestamp_ms' }),
  refreshTokenExpiresAt: integer('refresh_token_expires_at', { mode: 'timestamp_ms' }),
  scope: text('scope'),
  password: text('password'),
  ...timestamps,
});

export const verification = sqliteTable('verification', {
  id: text('id').primaryKey(),
  identifier: text('identifier').notNull(),
  value: text('value').notNull(),
  expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull(),
  ...timestamps,
});

// ---------- demo tables: every asset and room belongs to one user ----------

export const ASSET_TYPES = ['clock', 'ip_stream', 'video'] as const;
export type AssetType = (typeof ASSET_TYPES)[number];

export const assets = sqliteTable('assets', {
  id: text('id').primaryKey(),
  userId: userId(),
  type: text('type', { enum: ASSET_TYPES }).notNull(),
  name: text('name').notNull(),
  timezone: text('timezone'),
  url: text('url'),
  durationSeconds: real('duration_seconds'),
  createdAt: text('created_at').notNull(),
});

export const rooms = sqliteTable('rooms', {
  id: text('id').primaryKey(),
  userId: userId(),
  name: text('name').notNull(),
  createdAt: text('created_at').notNull(),
});

// The integer id keeps the order assets were added in. Rows go when the room or the asset goes.
export const roomAssets = sqliteTable(
  'room_assets',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    roomId: text('room_id').notNull().references(() => rooms.id, { onDelete: 'cascade' }),
    assetId: text('asset_id').notNull().references(() => assets.id, { onDelete: 'cascade' }),
  },
  (table) => [unique().on(table.roomId, table.assetId)],
);
