import { route } from '../../../../lib/http';
import { deleteRoom, getRoom } from '../../../../lib/store';

export const GET = route(({ userId, params }) => [200, getRoom(userId, params.id)]);

export const DELETE = route(({ userId, params }) => [200, deleteRoom(userId, params.id)]);
