import { route } from "../../../../../../../lib/http";
import { acceptInvite } from "../../../../../../../lib/store";

// The one invite call for a user who does not own the room.
export const POST = route(({ userId, params }) => [
  200,
  acceptInvite(userId, params.id, params.inviteId),
]);
