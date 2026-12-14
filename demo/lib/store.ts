// Data access. Every function takes the signed-in user's id and only sees that user's rows,
// so another user's asset or room is "not found".
import { randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { getDb } from './db';
import { assets, roomAssets, rooms, type AssetType } from './schema';
import { HttpError, type AssetInput } from './validation';

type AssetRow = typeof assets.$inferSelect;
type RoomRow = typeof rooms.$inferSelect;

export interface Room {
  id: string;
  name: string;
  assetIds: string[];
  createdAt: string;
}

const INSERT_ORDER = sql`rowid`;

function toAsset(row: AssetRow) {
  const { id, type, name, timezone, url, durationSeconds, createdAt } = row;
  if (type === 'clock') return { id, type, name, timezone, createdAt };
  if (type === 'ip_stream') return { id, type, name, url, createdAt };
  return { id, type, name, url, durationSeconds, createdAt };
}

export type Asset = ReturnType<typeof toAsset>;

function toRoom(row: RoomRow): Room {
  const members = getDb()
    .select({ assetId: roomAssets.assetId })
    .from(roomAssets)
    .where(eq(roomAssets.roomId, row.id))
    .orderBy(roomAssets.id)
    .all();
  return { id: row.id, name: row.name, assetIds: members.map((member) => member.assetId), createdAt: row.createdAt };
}

function findAssetRow(userId: string, id: string): AssetRow {
  const row = getDb().select().from(assets).where(and(eq(assets.id, id), eq(assets.userId, userId))).get();
  if (!row) throw new HttpError(404, `Asset not found: ${id}`);
  return row;
}

function findRoomRow(userId: string, id: string): RoomRow {
  const row = getDb().select().from(rooms).where(and(eq(rooms.id, id), eq(rooms.userId, userId))).get();
  if (!row) throw new HttpError(404, `Room not found: ${id}`);
  return row;
}

// ---------- assets ----------

export function listAssets(userId: string, type?: AssetType): Asset[] {
  const owned = eq(assets.userId, userId);
  const where = type ? and(owned, eq(assets.type, type)) : owned;
  return getDb().select().from(assets).where(where).orderBy(INSERT_ORDER).all().map(toAsset);
}

export function createAsset(userId: string, input: AssetInput): Asset {
  const row = { id: randomUUID(), userId, ...input, createdAt: new Date().toISOString() };
  getDb().insert(assets).values(row).run();
  return toAsset(row);
}

export const getAsset = (userId: string, id: string): Asset => toAsset(findAssetRow(userId, id));

/** Also removes the asset from every room (foreign key cascade). */
export function deleteAsset(userId: string, id: string): { id: string } {
  const row = findAssetRow(userId, id);
  getDb().delete(assets).where(eq(assets.id, row.id)).run();
  return { id: row.id };
}

// ---------- rooms ----------

export function listRooms(userId: string): Room[] {
  // ponytail: one extra query per room for its asset ids; join and group if a user ever has many rooms.
  return getDb().select().from(rooms).where(eq(rooms.userId, userId)).orderBy(INSERT_ORDER).all().map(toRoom);
}

export function createRoom(userId: string, name: string): Room {
  const row = { id: randomUUID(), userId, name, createdAt: new Date().toISOString() };
  getDb().insert(rooms).values(row).run();
  return { id: row.id, name, assetIds: [], createdAt: row.createdAt };
}

export const getRoom = (userId: string, id: string): Room => toRoom(findRoomRow(userId, id));

/** The assets themselves are kept. */
export function deleteRoom(userId: string, id: string): { id: string } {
  const row = findRoomRow(userId, id);
  getDb().delete(rooms).where(eq(rooms.id, row.id)).run();
  return { id: row.id };
}

export function listRoomAssets(userId: string, roomId: string): Asset[] {
  const room = findRoomRow(userId, roomId);
  return getDb()
    .select({ asset: assets })
    .from(roomAssets)
    .innerJoin(assets, eq(assets.id, roomAssets.assetId))
    .where(eq(roomAssets.roomId, room.id))
    .orderBy(roomAssets.id)
    .all()
    .map((row) => toAsset(row.asset));
}

export function addAssetToRoom(userId: string, roomId: string, assetId: string): Room {
  const room = getRoom(userId, roomId);
  const asset = findAssetRow(userId, assetId);
  if (room.assetIds.includes(asset.id)) {
    throw new HttpError(409, `Asset ${asset.id} is already in room ${room.id}`);
  }
  getDb().insert(roomAssets).values({ roomId: room.id, assetId: asset.id }).run();
  return { ...room, assetIds: [...room.assetIds, asset.id] };
}

export function removeAssetFromRoom(userId: string, roomId: string, assetId: string): Room {
  const room = getRoom(userId, roomId);
  if (!room.assetIds.includes(assetId)) {
    throw new HttpError(404, `Asset ${assetId} is not in room ${room.id}`);
  }
  getDb().delete(roomAssets).where(and(eq(roomAssets.roomId, room.id), eq(roomAssets.assetId, assetId))).run();
  return { ...room, assetIds: room.assetIds.filter((id) => id !== assetId) };
}
