import { route } from "../../../../lib/http";
import { deleteRoom, readRoom } from "../../../../lib/store";

// Also for a user who accepted an invite to the room.
export const GET = route(({ userId, params }) => [
  200,
  readRoom(userId, params.id),
]);

export const DELETE = route(({ userId, params }) => [
  200,
  deleteRoom(userId, params.id),
]);
