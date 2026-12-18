"use server";

// The demo's one Server Action. Everything else on the page is a JSON API call under /api.
// An action is reachable by a plain POST, so it checks the session and the owner itself.
// It does not ask for the X-CSRF-Token of the JSON API: Next.js refuses an action whose Origin
// header is not the site's own host, and the session cookie is SameSite=Lax.
import { headers } from "next/headers";

import { getAuth } from "../lib/auth";
import { renameRoom as renameOwnRoom } from "../lib/store";
import { HttpError, requireName } from "../lib/validation";

export type RenameResult = { name: string } | { error: string };

/**
 * Renames a room of the signed-in user. Anyone else, a guest of the room included, is told the
 * room was not found. Returns `{ error }` for what the user can fix; anything else is thrown.
 */
export const renameRoom = async (
  roomId: unknown,
  formData: unknown
): Promise<RenameResult> => {
  try {
    const session = await getAuth().api.getSession({
      headers: await headers(),
    });
    if (!session) {
      throw new HttpError(401, "Not signed in. Sign in at /sign-in.");
    }
    const name = requireName(
      formData instanceof FormData ? formData.get("name") : undefined
    );
    // An id that is not a string names no room.
    const id =
      typeof roomId === "string" ? roomId : (JSON.stringify(roomId) ?? "");
    return { name: renameOwnRoom(session.user.id, id, name).name };
  } catch (error) {
    if (error instanceof HttpError) {
      return { error: error.message };
    }
    throw error;
  }
};
