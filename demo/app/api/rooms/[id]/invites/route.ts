import { route } from "../../../../../lib/http";
import { createInvite, listInvites } from "../../../../../lib/store";

export const GET = route(({ userId, params }) => [
  200,
  listInvites(userId, params.id),
]);

// No body: an invite is for the room in the path.
export const POST = route(({ userId, params }) => [
  201,
  createInvite(userId, params.id),
]);
