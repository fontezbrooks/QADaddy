import { route } from "../../../../lib/http";
import { deleteAsset, getAsset } from "../../../../lib/store";

export const GET = route(({ userId, params }) => [
  200,
  getAsset(userId, params.id),
]);

export const DELETE = route(({ userId, params }) => [
  200,
  deleteAsset(userId, params.id),
]);
