import { readJsonBody, route } from '../../../lib/http';
import { createRoom, listRooms } from '../../../lib/store';
import { requireName } from '../../../lib/validation';

export const GET = route(({ userId }) => [200, listRooms(userId)]);

export const POST = route(async ({ userId, request }) => {
  const body = await readJsonBody(request);
  return [201, createRoom(userId, requireName(body.name))];
});
