// What the tests of the clean-up share: a recording that makes a room and an asset, and deletes both at its end.

import type { Entry } from "../lib/types.ts";
import { call } from "./unique-shared.ts";

export const ROOM = "11111111-1111-4111-8111-111111111111";
export const ASSET = "22222222-2222-4222-8222-222222222222";
export const NOTE = "33333333-3333-4333-8333-333333333333";
/** A record that was there before the recording. */
export const OLD = "99999999-9999-4999-8999-999999999999";
/** A marker in the place of a secret. */
export const TOKEN = "marker-token-123456";
export const SECOND_TOKEN = "marker-token-789012";

/** Two records, of which the room holds the asset. The steps 5 and 6 delete them. */
export const CHAIN: Entry[] = [
  call(1, "GET", "/rooms", {
    response: { data: [{ id: OLD, name: "Board room" }] },
  }),
  call(2, "POST", "/rooms", {
    body: { name: "Board room" },
    status: 201,
    response: { data: { id: ROOM, name: "Board room" } },
  }),
  call(3, "POST", "/assets", {
    body: { name: "Clock", roomId: ROOM },
    status: 201,
    response: { data: { id: ASSET, name: "Clock" } },
  }),
  call(4, "GET", `/rooms/${ROOM}`, {
    response: { data: { id: ROOM, name: "Board room" } },
  }),
  call(5, "DELETE", `/assets/${ASSET}`, { response: { data: { id: ASSET } } }),
  call(6, "DELETE", `/rooms/${ROOM}`, { response: { data: { id: ROOM } } }),
];
