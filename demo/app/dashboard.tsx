"use client";

import { useEffect, useState } from "react";
import type { FormEvent } from "react";

import { renameRoom } from "./actions";

type AssetType = "clock" | "ip_stream" | "video";

interface Asset {
  id: string;
  type: AssetType;
  name: string;
  timezone?: string;
  url?: string;
  durationSeconds?: number | null;
}

interface Room {
  id: string;
  name: string;
  assetIds: string[];
}
/** A key as the list shows it: `start` is its first characters. The key itself is only in the answer that creates it. */
interface ApiKey {
  id: string;
  name: string | null;
  start: string | null;
}
/** An invite to one room. `acceptedAt` is set once another user has accepted it. */
interface Invite {
  id: string;
  acceptedAt: string | null;
}
interface Message {
  text: string;
  isError: boolean;
}
type OnError = (error: unknown) => void;
/** Runs one UI action, shows the result, then reloads the lists. */
type Run = (
  successText: string,
  action: () => Promise<unknown>
) => Promise<void>;

const TYPE_LABELS: Record<AssetType, string> = {
  clock: "Clock",
  ip_stream: "IP stream",
  video: "Video",
};

const FORBIDDEN = 403;

// The session's CSRF token, asked for before the first write and kept while the page is open.
let csrfToken: Promise<string> | undefined;

const getCsrfToken = (): Promise<string> => {
  csrfToken ??= api<{ csrfToken: string }>("GET", "/api/csrf").then(
    (data) => data.csrfToken
  );
  // A failed request is not kept: the next write asks again.
  csrfToken.catch(() => {
    csrfToken = undefined;
  });
  return csrfToken;
};

// Set while "Use this key" is ticked: the calls to the demo's own API then send it in place of the cookie.
let apiKey: string | undefined;

// Same-origin fetch: the browser sends the HttpOnly session cookie by itself. Every write to the
// demo's own API also sends the CSRF token; Better Auth's routes check the Origin header instead.
// With an API key the cookie is left out, and so is the token: a key needs none.
const api = async <T,>(
  method: string,
  path: string,
  body?: unknown
): Promise<T> => {
  const isAuthRoute = path.startsWith("/api/auth/");
  const key = isAuthRoute ? undefined : apiKey;
  const needsToken = method !== "GET" && !isAuthRoute && key === undefined;
  const response = await fetch(path, {
    method,
    credentials: key === undefined ? "same-origin" : "omit",
    headers: {
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...(needsToken ? { "X-CSRF-Token": await getCsrfToken() } : {}),
      ...(key === undefined ? {} : { "X-Api-Key": key }),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  // The token went stale (signed in again in another tab): the next write asks for the new one.
  if (needsToken && response.status === FORBIDDEN) {
    csrfToken = undefined;
  }
  const json = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(
      json?.error ?? json?.message ?? `Request failed (${response.status})`
    );
  }
  // Better Auth answers with the value itself; the demo's own API wraps it in { data }.
  return isAuthRoute ? json : json?.data;
};

const errorText = (error: unknown): string =>
  error instanceof Error ? error.message : "Something went wrong";

const assetDetail = (asset: Asset): string => {
  if (asset.type === "clock") {
    return asset.timezone ?? "";
  }
  return asset.durationSeconds
    ? `${asset.url} (${asset.durationSeconds}s)`
    : (asset.url ?? "");
};

const AssetLabel = ({ asset }: { asset: Asset }) => (
  <span>
    <span className="tag">{TYPE_LABELS[asset.type]}</span> {asset.name}
    <span className="detail">{assetDetail(asset)}</span>
    <span className="id">{asset.id}</span>
  </span>
);

const AssetForm = ({ run }: { run: Run }) => {
  const [type, setType] = useState<AssetType>("clock");

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const { durationSeconds, ...fields } = Object.fromEntries(
      new FormData(form)
    );
    const body = durationSeconds
      ? { ...fields, durationSeconds: Number(durationSeconds) }
      : fields;
    run(`Created ${fields.name}`, async () => {
      await api("POST", "/api/assets", body);
      // Keep the type and its fields so several assets of one kind are quick to add.
      const nameInput = form.elements.namedItem("name");
      if (nameInput instanceof HTMLInputElement) {
        nameInput.value = "";
      }
    });
  };

  // Only the fields of the chosen type are rendered, so only they are validated and sent.
  return (
    <form onSubmit={handleSubmit}>
      <label>
        Type
        <select
          name="type"
          value={type}
          onChange={(event) => setType(event.target.value as AssetType)}
        >
          {Object.entries(TYPE_LABELS).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <label>
        Name{" "}
        <input name="name" required maxLength={100} placeholder="Lobby clock" />
      </label>
      {type === "clock" && (
        <label>
          Time zone{" "}
          <input name="timezone" required defaultValue="America/Chicago" />
        </label>
      )}
      {type !== "clock" && (
        <label>
          URL{" "}
          <input
            name="url"
            type="url"
            required
            placeholder="rtsp://10.0.0.5/stream1"
          />
        </label>
      )}
      {type === "video" && (
        <label>
          Duration in seconds (optional){" "}
          <input name="durationSeconds" type="number" min="1" step="any" />
        </label>
      )}
      <button type="submit">Create asset</button>
    </form>
  );
};

const RoomForm = ({ run }: { run: Run }) => {
  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const body = Object.fromEntries(new FormData(form));
    run(`Created ${body.name}`, async () => {
      await api("POST", "/api/rooms", body);
      form.reset();
    });
  };

  return (
    <form onSubmit={handleSubmit}>
      <label>
        Name{" "}
        <input name="name" required maxLength={100} placeholder="Boardroom" />
      </label>
      <button type="submit">Create room</button>
    </form>
  );
};

/** Sharing one room: make an invite, check whether it was accepted, and revoke it. */
const RoomInvites = ({
  room,
  run,
  onError,
}: {
  room: Room;
  run: Run;
  onError: OnError;
}) => {
  const [invites, setInvites] = useState<Invite[]>([]);
  const path = `/api/rooms/${room.id}/invites`;

  const load = async () => {
    try {
      setInvites(await api<Invite[]>("GET", path));
    } catch (error) {
      onError(error);
    }
  };

  const create = () =>
    run(`Created an invite to ${room.name}`, async () => {
      const created = await api<Invite>("POST", path);
      setInvites((current) => [...current, created]);
    });

  // Reads the one invite by its id: the owner sees here that it was accepted.
  const check = (invite: Invite) =>
    run(`Checked an invite to ${room.name}`, async () => {
      const fresh = await api<Invite>("GET", `${path}/${invite.id}`);
      setInvites((current) =>
        current.map((item) => (item.id === fresh.id ? fresh : item))
      );
    });

  const revoke = (invite: Invite) =>
    run(`Revoked an invite to ${room.name}`, async () => {
      await api("DELETE", `${path}/${invite.id}`);
      setInvites((current) => current.filter((item) => item.id !== invite.id));
    });

  // Closed until asked for, and the list is loaded when it opens: the page makes no invite call by itself.
  return (
    <details
      className="invites"
      onToggle={(event) => {
        if (event.currentTarget.open) {
          load();
        }
      }}
    >
      <summary>Share this room</summary>
      <p className="detail">
        An invite lets one other user read this room. Give them the room id and
        the invite id.
      </p>
      <button type="button" onClick={create}>
        Create invite
      </button>
      <ul>
        {invites.length === 0 && <li className="empty">No invites yet.</li>}
        {invites.map((invite) => (
          <li key={invite.id} className="row">
            <span>
              {invite.acceptedAt
                ? `Accepted ${invite.acceptedAt}`
                : "Not accepted yet"}
              <span className="id">{invite.id}</span>
            </span>
            <span>
              <button type="button" onClick={() => check(invite)}>
                Check
              </button>{" "}
              <button
                type="button"
                className="danger"
                onClick={() => revoke(invite)}
              >
                Revoke
              </button>
            </span>
          </li>
        ))}
      </ul>
    </details>
  );
};

/**
 * Renaming one room. The only thing on the page that is not a JSON API call: the form calls a
 * Next.js Server Action, which the browser sends as a POST to the page's own URL.
 */
const RoomRename = ({ room, run }: { room: Room; run: Run }) => {
  const rename = (formData: FormData) =>
    run(`Renamed ${room.name}`, async () => {
      const result = await renameRoom(room.id, formData);
      if ("error" in result) {
        throw new Error(result.error);
      }
    });

  // Closed until asked for, like the share block.
  return (
    <details className="rename">
      <summary>Rename this room</summary>
      <form action={rename}>
        <label>
          New name{" "}
          <input
            name="name"
            required
            maxLength={100}
            defaultValue={room.name}
          />
        </label>
        <button type="submit">Rename room</button>
      </form>
    </details>
  );
};

const RoomCard = ({
  room,
  assets,
  run,
  onError,
}: {
  room: Room;
  assets: Asset[];
  run: Run;
  onError: OnError;
}) => {
  const [pickedId, setPickedId] = useState("");
  const inRoom = room.assetIds.flatMap(
    (id) => assets.find((asset) => asset.id === id) ?? []
  );
  const available = assets.filter((asset) => !room.assetIds.includes(asset.id));
  const picked =
    available.find((asset) => asset.id === pickedId) ?? available[0];
  const addToRoom = (asset: Asset) =>
    api("POST", `/api/rooms/${room.id}/assets`, { assetId: asset.id });
  const emptyPickerText = assets.length
    ? "Every asset is in this room."
    : "Create an asset to add it here.";

  return (
    <li className="card">
      <div className="row">
        <span>
          <h3>{room.name}</h3>
          <span className="id">{room.id}</span>
        </span>
        <button
          type="button"
          className="danger"
          onClick={() =>
            run(`Deleted ${room.name}`, () =>
              api("DELETE", `/api/rooms/${room.id}`)
            )
          }
        >
          Delete room
        </button>
      </div>
      {inRoom.length === 0 && (
        <p className="empty">No assets in this room yet.</p>
      )}
      {inRoom.length > 0 && (
        <ul>
          {inRoom.map((asset) => (
            <li key={asset.id} className="row">
              <AssetLabel asset={asset} />
              <button
                type="button"
                onClick={() =>
                  run(`Removed ${asset.name} from ${room.name}`, () =>
                    api("DELETE", `/api/rooms/${room.id}/assets/${asset.id}`)
                  )
                }
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
      {!picked && <p className="empty">{emptyPickerText}</p>}
      {picked && (
        <div className="row">
          <select
            aria-label={`Asset to add to ${room.name}`}
            value={picked.id}
            onChange={(event) => setPickedId(event.target.value)}
          >
            {available.map((asset) => (
              <option key={asset.id} value={asset.id}>
                {TYPE_LABELS[asset.type]}: {asset.name}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() =>
              run(`Added to ${room.name}`, () => addToRoom(picked))
            }
          >
            Add
          </button>
          <button
            type="button"
            onClick={() =>
              run(
                `Added ${available.length} assets to ${room.name}`,
                // One after the other, so that the room keeps their order.
                () => Array.fromAsync(available, addToRoom)
              )
            }
          >
            Add all
          </button>
        </div>
      )}
      <RoomRename room={room} run={run} />
      <RoomInvites room={room} run={run} onError={onError} />
    </li>
  );
};

/** Settings: make a key, see it once, use it for this page's calls, and revoke it. */
const ApiKeys = ({ run, onError }: { run: Run; onError: OnError }) => {
  const [keys, setKeys] = useState<ApiKey[]>([]);
  const [created, setCreated] = useState<{ id: string; key: string } | null>(
    null
  );
  const [isUsingKey, setIsUsingKey] = useState(false);

  const loadKeys = async () => {
    const result = await api<{ apiKeys: ApiKey[] }>(
      "GET",
      "/api/auth/api-key/list"
    );
    return setKeys(result.apiKeys);
  };

  // Ticked: every call to the demo's own API sends the key and no cookie. `run` then reloads the lists that way.
  const switchKey = (key: string | undefined) => {
    apiKey = key;
    setIsUsingKey(key !== undefined);
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const { name } = Object.fromEntries(new FormData(form));
    run(`Created the key ${name}`, async () => {
      switchKey(undefined);
      setCreated(
        await api<{ id: string; key: string }>(
          "POST",
          "/api/auth/api-key/create",
          { name }
        )
      );
      form.reset();
      await loadKeys();
    });
  };

  const revoke = (key: ApiKey) => {
    run(`Revoked the key ${key.name ?? key.id}`, async () => {
      if (key.id === created?.id) {
        switchKey(undefined);
        setCreated(null);
      }
      await api("POST", "/api/auth/api-key/delete", { keyId: key.id });
      await loadKeys();
    });
  };

  // Closed until asked for, and the list is loaded when it opens: the page makes no key call by itself.
  return (
    <details
      className="keys"
      onToggle={(event) => {
        if (event.currentTarget.open) {
          loadKeys().catch(onError);
        }
      }}
    >
      <summary>Settings: API keys</summary>
      <p className="detail">
        A key stands in for your sign-in: send it in the X-Api-Key header, with
        no cookie and no CSRF token.
      </p>
      <form onSubmit={handleSubmit}>
        <label>
          Name{" "}
          <input
            name="name"
            required
            maxLength={32}
            placeholder="Replay script"
          />
        </label>
        <button type="submit">Create key</button>
      </form>
      {created && (
        <div className="card">
          <p>Copy this key now. It is not shown again.</p>
          <code className="key">{created.key}</code>
          <label className="check">
            <input
              type="checkbox"
              checked={isUsingKey}
              onChange={(event) =>
                run(
                  event.target.checked
                    ? "This page now calls the API with the key"
                    : "This page calls the API with the session cookie again",
                  () =>
                    Promise.resolve(
                      switchKey(event.target.checked ? created.key : undefined)
                    )
                )
              }
            />
            Use this key, not the session cookie, for the calls on this page
          </label>
        </div>
      )}
      <ul>
        {keys.length === 0 && <li className="empty">No API keys yet.</li>}
        {keys.map((key) => (
          <li key={key.id} className="card row">
            <span>
              {key.name} <span className="id">{key.start}…</span>
            </span>
            <button
              type="button"
              className="danger"
              onClick={() => revoke(key)}
            >
              Revoke
            </button>
          </li>
        ))}
      </ul>
    </details>
  );
};

const loadLists = async (): Promise<{ assets: Asset[]; rooms: Room[] }> => {
  const [assets, rooms] = await Promise.all([
    api<Asset[]>("GET", "/api/assets"),
    api<Room[]>("GET", "/api/rooms"),
  ]);
  return { assets, rooms };
};

export const Dashboard = ({ email }: { email: string }) => {
  const [assets, setAssets] = useState<Asset[]>([]);
  const [rooms, setRooms] = useState<Room[]>([]);
  const [message, setMessage] = useState<Message>({ text: "", isError: false });

  const showError: OnError = (error) =>
    setMessage({ text: errorText(error), isError: true });

  const refresh = async () => {
    try {
      const lists = await loadLists();
      setAssets(lists.assets);
      setRooms(lists.rooms);
    } catch (error) {
      showError(error);
    }
  };

  // Errors from the API are shown, never swallowed.
  const run: Run = async (successText, action) => {
    try {
      await action();
      setMessage({ text: successText, isError: false });
    } catch (error) {
      showError(error);
    }
    await refresh();
  };

  const signOut = async () => {
    try {
      await api("POST", "/api/auth/sign-out", {});
      window.location.assign("/sign-in");
    } catch (error) {
      showError(error);
    }
  };

  // Load the lists once when the page opens.
  useEffect(() => {
    const loadFirst = async () => {
      try {
        const lists = await loadLists();
        setAssets(lists.assets);
        setRooms(lists.rooms);
      } catch (error) {
        setMessage({ text: errorText(error), isError: true });
      }
    };
    loadFirst();
  }, []);

  return (
    <main>
      <div className="row">
        <h1>Assets and Rooms</h1>
        <span>
          {email}{" "}
          <button type="button" onClick={signOut}>
            Sign out
          </button>
        </span>
      </div>
      <p className="lede">
        Demo target for QADaddy. Every action below is a JSON API call, except
        renaming a room, which is a Server Action; ids come from the server.
      </p>
      <output
        className={message.isError ? "message error" : "message"}
        aria-live="polite"
      >
        {message.text}
      </output>

      <div className="columns">
        <section aria-labelledby="assets-heading">
          <h2 id="assets-heading">Assets</h2>
          <AssetForm run={run} />
          <ul>
            {assets.length === 0 && <li className="empty">No assets yet.</li>}
            {assets.map((asset) => (
              <li key={asset.id} className="card row">
                <AssetLabel asset={asset} />
                <button
                  type="button"
                  className="danger"
                  onClick={() =>
                    run(`Deleted ${asset.name}`, () =>
                      api("DELETE", `/api/assets/${asset.id}`)
                    )
                  }
                >
                  Delete
                </button>
              </li>
            ))}
          </ul>
        </section>

        <section aria-labelledby="rooms-heading">
          <h2 id="rooms-heading">Rooms</h2>
          <RoomForm run={run} />
          <ul>
            {rooms.length === 0 && <li className="empty">No rooms yet.</li>}
            {rooms.map((room) => (
              <RoomCard
                key={room.id}
                room={room}
                assets={assets}
                run={run}
                onError={showError}
              />
            ))}
          </ul>
        </section>
      </div>

      <ApiKeys run={run} onError={showError} />
    </main>
  );
};
