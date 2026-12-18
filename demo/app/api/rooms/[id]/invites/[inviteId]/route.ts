import { route } from "../../../../../../lib/http";
import { getInvite, revokeInvite } from "../../../../../../lib/store";

export const GET = route(({ userId, params }) => [
  200,
  getInvite(userId, params.id, params.inviteId),
]);

export const DELETE = route(({ userId, params }) => [
  200,
  revokeInvite(userId, params.id, params.inviteId),
]);
