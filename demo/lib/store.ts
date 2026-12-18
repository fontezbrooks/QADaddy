// Data access. Every function takes the signed-in user's id and only sees that user's rows,
// so another user's asset or room is "not found". The one exception is reading a room, which a
// user who accepted an invite to it can also do.

import { randomUUID } from "node:crypto";

import { and, eq, isNull, sql } from "drizzle-orm";

import { getDb } from "./db";
import { assets, invites, roomAssets, rooms } from "./schema";
import type { AssetType } from "./schema";
import { HttpError } from "./validation";
import type { AssetInput } from "./validation";

type AssetRow = typeof assets.$inferSelect;
type RoomRow = typeof rooms.$inferSelect;
type InviteRow = typeof invites.$inferSelect;

export interface Room {
  id: string;
  name: string;
  assetIds: string[];
  createdAt: string;
}

const INSERT_ORDER = sql`rowid`;

const toAsset = (row: AssetRow) => {
  const { id, type, name, timezone, url, durationSeconds, createdAt } = row;
  if (type === "clock") {
    return { id, type, name, timezone, createdAt };
  }
  if (type === "ip_stream") {
    return { id, type, name, url, createdAt };
  }
  return { id, type, name, url, durationSeconds, createdAt };
};

export type Asset = ReturnType<typeof toAsset>;

const toRoom = (row: RoomRow): Room => {
  const members = getDb()
    .select({ assetId: roomAssets.assetId })
    .from(roomAssets)
    .where(eq(roomAssets.roomId, row.id))
    .orderBy(roomAssets.id)
    .all();
  return {
    id: row.id,
    name: row.name,
    assetIds: members.map((member) => member.assetId),
    createdAt: row.createdAt,
  };
};

const findAssetRow = (userId: string, id: string): AssetRow => {
  const row = getDb()
    .select()
    .from(assets)
    .where(and(eq(assets.id, id), eq(assets.userId, userId)))
    .get();
  if (!row) {
    throw new HttpError(404, `Asset not found: ${id}`);
  }
  return row;
};

const findRoomRow = (userId: string, id: string): RoomRow => {
  const row = getDb()
    .select()
    .from(rooms)
    .where(and(eq(rooms.id, id), eq(rooms.userId, userId)))
    .get();
  if (!row) {
    throw new HttpError(404, `Room not found: ${id}`);
  }
  return row;
};

/** The room for a read: the owner's, or that of a user who accepted an invite to it that is still there. */
const findReadableRoomRow = (userId: string, id: string): RoomRow => {
  const row = getDb().select().from(rooms).where(eq(rooms.id, id)).get();
  const isGuest = () =>
    getDb()
      .select({ id: invites.id })
      .from(invites)
      .where(and(eq(invites.roomId, id), eq(invites.acceptedBy, userId)))
      .get() !== undefined;
  if (!row || (row.userId !== userId && !isGuest())) {
    throw new HttpError(404, `Room not found: ${id}`);
  }
  return row;
};

/** An invite is found under its own room only. */
const findInviteRow = (roomId: string, id: string): InviteRow => {
  const row = getDb()
    .select()
    .from(invites)
    .where(and(eq(invites.id, id), eq(invites.roomId, roomId)))
    .get();
  if (!row) {
    throw new HttpError(404, `Invite not found: ${id}`);
  }
  return row;
};

// ---------- assets ----------

export const listAssets = (userId: string, type?: AssetType): Asset[] => {
  const owned = eq(assets.userId, userId);
  const where = type ? and(owned, eq(assets.type, type)) : owned;
  return getDb()
    .select()
    .from(assets)
    .where(where)
    .orderBy(INSERT_ORDER)
    .all()
    .map(toAsset);
};

export const createAsset = (userId: string, input: AssetInput): Asset => {
  const row = {
    id: randomUUID(),
    userId,
    ...input,
    createdAt: new Date().toISOString(),
  };
  getDb().insert(assets).values(row).run();
  return toAsset(row);
};

export const getAsset = (userId: string, id: string): Asset =>
  toAsset(findAssetRow(userId, id));

/** Also removes the asset from every room (foreign key cascade). */
export const deleteAsset = (userId: string, id: string): { id: string } => {
  const row = findAssetRow(userId, id);
  getDb().delete(assets).where(eq(assets.id, row.id)).run();
  return { id: row.id };
};

// ---------- rooms ----------

export const listRooms = (userId: string): Room[] => {
  // ponytail: one extra query per room for its asset ids; join and group if a user ever has many rooms.
  return getDb()
    .select()
    .from(rooms)
    .where(eq(rooms.userId, userId))
    .orderBy(INSERT_ORDER)
    .all()
    .map(toRoom);
};

export const createRoom = (userId: string, name: string): Room => {
  const row = {
    id: randomUUID(),
    userId,
    name,
    createdAt: new Date().toISOString(),
  };
  getDb().insert(rooms).values(row).run();
  return { id: row.id, name, assetIds: [], createdAt: row.createdAt };
};

/** The owner's own room. Every write starts here. */
export const getRoom = (userId: string, id: string): Room =>
  toRoom(findRoomRow(userId, id));

/** The room for its owner or a guest. */
export const readRoom = (userId: string, id: string): Room =>
  toRoom(findReadableRoomRow(userId, id));

/** For the owner only: a guest who accepted an invite reads the room and changes nothing. */
export const renameRoom = (userId: string, id: string, name: string): Room => {
  const row = findRoomRow(userId, id);
  getDb().update(rooms).set({ name }).where(eq(rooms.id, row.id)).run();
  return toRoom({ ...row, name });
};

/** The assets themselves are kept. */
export const deleteRoom = (userId: string, id: string): { id: string } => {
  const row = findRoomRow(userId, id);
  getDb().delete(rooms).where(eq(rooms.id, row.id)).run();
  return { id: row.id };
};

/** For the owner or a guest. */
export const listRoomAssets = (userId: string, roomId: string): Asset[] => {
  const room = findReadableRoomRow(userId, roomId);
  return getDb()
    .select({ asset: assets })
    .from(roomAssets)
    .innerJoin(assets, eq(assets.id, roomAssets.assetId))
    .where(eq(roomAssets.roomId, room.id))
    .orderBy(roomAssets.id)
    .all()
    .map((row) => toAsset(row.asset));
};

export const addAssetToRoom = (
  userId: string,
  roomId: string,
  assetId: string
): Room => {
  const room = getRoom(userId, roomId);
  const asset = findAssetRow(userId, assetId);
  if (room.assetIds.includes(asset.id)) {
    throw new HttpError(409, `Asset ${asset.id} is already in room ${room.id}`);
  }
  getDb()
    .insert(roomAssets)
    .values({ roomId: room.id, assetId: asset.id })
    .run();
  return { ...room, assetIds: [...room.assetIds, asset.id] };
};

export const removeAssetFromRoom = (
  userId: string,
  roomId: string,
  assetId: string
): Room => {
  const room = getRoom(userId, roomId);
  if (!room.assetIds.includes(assetId)) {
    throw new HttpError(404, `Asset ${assetId} is not in room ${room.id}`);
  }
  getDb()
    .delete(roomAssets)
    .where(and(eq(roomAssets.roomId, room.id), eq(roomAssets.assetId, assetId)))
    .run();
  return { ...room, assetIds: room.assetIds.filter((id) => id !== assetId) };
};

// ---------- invites: sharing a room ----------

/** Who accepted an invite stays on the server: the owner sees only when. */
const toInvite = ({ id, roomId, acceptedAt, createdAt }: InviteRow) => ({
  id,
  roomId,
  acceptedAt,
  createdAt,
});

export type Invite = ReturnType<typeof toInvite>;

export const listInvites = (userId: string, roomId: string): Invite[] => {
  const room = findRoomRow(userId, roomId);
  return getDb()
    .select()
    .from(invites)
    .where(eq(invites.roomId, room.id))
    .orderBy(INSERT_ORDER)
    .all()
    .map(toInvite);
};

export const createInvite = (userId: string, roomId: string): Invite => {
  const room = findRoomRow(userId, roomId);
  const row = {
    id: randomUUID(),
    roomId: room.id,
    acceptedBy: null,
    acceptedAt: null,
    createdAt: new Date().toISOString(),
  };
  getDb().insert(invites).values(row).run();
  return toInvite(row);
};

export const getInvite = (userId: string, roomId: string, id: string): Invite =>
  toInvite(findInviteRow(findRoomRow(userId, roomId).id, id));

/** Also ends the access of the user who accepted it. */
export const revokeInvite = (
  userId: string,
  roomId: string,
  id: string
): { id: string } => {
  const row = findInviteRow(findRoomRow(userId, roomId).id, id);
  getDb().delete(invites).where(eq(invites.id, row.id)).run();
  return { id: row.id };
};

/** For a user who is not the owner and has the invite's id. An invite is accepted once. */
export const acceptInvite = (
  userId: string,
  roomId: string,
  id: string
): Invite => {
  const row = findInviteRow(roomId, id);
  const room = getDb()
    .select()
    .from(rooms)
    .where(eq(rooms.id, row.roomId))
    .get();
  if (room?.userId === userId) {
    throw new HttpError(
      409,
      `You own room ${row.roomId}. An invite is for another user.`
    );
  }
  const acceptedAt = new Date().toISOString();
  // Only an invite nobody has accepted is changed, so a second accept changes no row.
  const { changes } = getDb()
    .update(invites)
    .set({ acceptedBy: userId, acceptedAt })
    .where(and(eq(invites.id, row.id), isNull(invites.acceptedBy)))
    .run();
  if (changes === 0) {
    throw new HttpError(409, `Invite ${row.id} was already accepted`);
  }
  return toInvite({ ...row, acceptedAt });
};
