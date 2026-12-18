import { route } from "../../../../../../lib/http";
import { removeAssetFromRoom } from "../../../../../../lib/store";

export const DELETE = route(({ userId, params }) => [
  200,
  removeAssetFromRoom(userId, params.id, params.assetId),
]);
