import { readJsonBody, route } from "../../../lib/http";
import { createAsset, listAssets } from "../../../lib/store";
import { parseAsset, requireAssetType } from "../../../lib/validation";

export const GET = route(({ userId, request }) => {
  const type = new URL(request.url).searchParams.get("type");
  return [
    200,
    listAssets(userId, type === null ? undefined : requireAssetType(type)),
  ];
});

export const POST = route(async ({ userId, request }) => [
  201,
  createAsset(userId, parseAsset(await readJsonBody(request))),
]);
