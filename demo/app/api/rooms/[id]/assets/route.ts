import { readJsonBody, route } from "../../../../../lib/http";
import {
  addAssetToRoom,
  getRoom,
  listRoomAssets,
} from "../../../../../lib/store";
import { requireAssetId } from "../../../../../lib/validation";

export const GET = route(({ userId, params }) => [
  200,
  listRoomAssets(userId, params.id),
]);

export const POST = route(async ({ userId, params, request }) => {
  getRoom(userId, params.id); // an unknown room is a 404 even when the body is also wrong
  const body = await readJsonBody(request);
  return [201, addAssetToRoom(userId, params.id, requireAssetId(body.assetId))];
});
