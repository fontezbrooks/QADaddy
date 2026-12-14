'use client';

import { useEffect, useState, type FormEvent } from 'react';

type AssetType = 'clock' | 'ip_stream' | 'video';

type Asset = {
  id: string;
  type: AssetType;
  name: string;
  timezone?: string;
  url?: string;
  durationSeconds?: number | null;
};

type Room = { id: string; name: string; assetIds: string[] };
type Message = { text: string; isError: boolean };
/** Runs one UI action, shows the result, then reloads the lists. */
type Run = (successText: string, action: () => Promise<unknown>) => Promise<void>;

const TYPE_LABELS: Record<AssetType, string> = { clock: 'Clock', ip_stream: 'IP stream', video: 'Video' };

const FORBIDDEN = 403;

// The session's CSRF token, asked for before the first write and kept while the page is open.
let csrfToken: Promise<string> | undefined;

function getCsrfToken(): Promise<string> {
  csrfToken ??= api<{ csrfToken: string }>('GET', '/api/csrf').then((data) => data.csrfToken);
  // A failed request is not kept: the next write asks again.
  csrfToken.catch(() => { csrfToken = undefined; });
  return csrfToken;
}

// Same-origin fetch: the browser sends the HttpOnly session cookie by itself. Every write to the
// demo's own API also sends the CSRF token; Better Auth's routes check the Origin header instead.
async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  const isWrite = method !== 'GET' && !path.startsWith('/api/auth/');
  const response = await fetch(path, {
    method,
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(isWrite ? { 'X-CSRF-Token': await getCsrfToken() } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  // The token went stale (signed in again in another tab): the next write asks for the new one.
  if (isWrite && response.status === FORBIDDEN) csrfToken = undefined;
  const json = await response.json().catch(() => null);
  if (!response.ok) throw new Error(json?.error ?? json?.message ?? `Request failed (${response.status})`);
  return json?.data;
}

const errorText = (error: unknown): string => (error instanceof Error ? error.message : 'Something went wrong');

function assetDetail(asset: Asset): string {
  if (asset.type === 'clock') return asset.timezone ?? '';
  return asset.durationSeconds ? `${asset.url} (${asset.durationSeconds}s)` : (asset.url ?? '');
}

function AssetLabel({ asset }: { asset: Asset }) {
  return (
    <span>
      <span className="tag">{TYPE_LABELS[asset.type]}</span> {asset.name}
      <span className="detail">{assetDetail(asset)}</span>
      <span className="id">{asset.id}</span>
    </span>
  );
}

function AssetForm({ run }: { run: Run }) {
  const [type, setType] = useState<AssetType>('clock');

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const { durationSeconds, ...fields } = Object.fromEntries(new FormData(form));
    const body = durationSeconds ? { ...fields, durationSeconds: Number(durationSeconds) } : fields;
    run(`Created ${fields.name}`, async () => {
      await api('POST', '/api/assets', body);
      // Keep the type and its fields so several assets of one kind are quick to add.
      const nameInput = form.elements.namedItem('name');
      if (nameInput instanceof HTMLInputElement) nameInput.value = '';
    });
  }

  // Only the fields of the chosen type are rendered, so only they are validated and sent.
  return (
    <form onSubmit={handleSubmit}>
      <label>Type
        <select name="type" value={type} onChange={(event) => setType(event.target.value as AssetType)}>
          {Object.entries(TYPE_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </label>
      <label>Name <input name="name" required maxLength={100} placeholder="Lobby clock" /></label>
      {type === 'clock' && <label>Time zone <input name="timezone" required defaultValue="America/Chicago" /></label>}
      {type !== 'clock' && <label>URL <input name="url" type="url" required placeholder="rtsp://10.0.0.5/stream1" /></label>}
      {type === 'video' && <label>Duration in seconds (optional) <input name="durationSeconds" type="number" min="1" step="any" /></label>}
      <button>Create asset</button>
    </form>
  );
}

function RoomForm({ run }: { run: Run }) {
  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const body = Object.fromEntries(new FormData(form));
    run(`Created ${body.name}`, async () => {
      await api('POST', '/api/rooms', body);
      form.reset();
    });
  }

  return (
    <form onSubmit={handleSubmit}>
      <label>Name <input name="name" required maxLength={100} placeholder="Boardroom" /></label>
      <button>Create room</button>
    </form>
  );
}

function RoomCard({ room, assets, run }: { room: Room; assets: Asset[]; run: Run }) {
  const [pickedId, setPickedId] = useState('');
  const inRoom = room.assetIds.flatMap((id) => assets.find((asset) => asset.id === id) ?? []);
  const available = assets.filter((asset) => !room.assetIds.includes(asset.id));
  const picked = available.find((asset) => asset.id === pickedId) ?? available[0];
  const addToRoom = (asset: Asset) => api('POST', `/api/rooms/${room.id}/assets`, { assetId: asset.id });
  const emptyPickerText = assets.length ? 'Every asset is in this room.' : 'Create an asset to add it here.';

  return (
    <li className="card">
      <div className="row">
        <span>
          <h3>{room.name}</h3>
          <span className="id">{room.id}</span>
        </span>
        <button type="button" className="danger" onClick={() => run(`Deleted ${room.name}`, () => api('DELETE', `/api/rooms/${room.id}`))}>Delete room</button>
      </div>
      {inRoom.length === 0 && <p className="empty">No assets in this room yet.</p>}
      {inRoom.length > 0 && (
        <ul>
          {inRoom.map((asset) => (
            <li key={asset.id} className="row">
              <AssetLabel asset={asset} />
              <button type="button" onClick={() => run(`Removed ${asset.name} from ${room.name}`, () => api('DELETE', `/api/rooms/${room.id}/assets/${asset.id}`))}>Remove</button>
            </li>
          ))}
        </ul>
      )}
      {!picked && <p className="empty">{emptyPickerText}</p>}
      {picked && (
        <div className="row">
          <select aria-label={`Asset to add to ${room.name}`} value={picked.id} onChange={(event) => setPickedId(event.target.value)}>
            {available.map((asset) => <option key={asset.id} value={asset.id}>{TYPE_LABELS[asset.type]}: {asset.name}</option>)}
          </select>
          <button type="button" onClick={() => run(`Added to ${room.name}`, () => addToRoom(picked))}>Add</button>
          <button
            type="button"
            onClick={() => run(`Added ${available.length} assets to ${room.name}`, async () => {
              for (const asset of available) await addToRoom(asset);
            })}
          >
            Add all
          </button>
        </div>
      )}
    </li>
  );
}

export function Dashboard({ email }: { email: string }) {
  const [assets, setAssets] = useState<Asset[]>([]);
  const [rooms, setRooms] = useState<Room[]>([]);
  const [message, setMessage] = useState<Message>({ text: '', isError: false });

  async function refresh() {
    try {
      const [nextAssets, nextRooms] = await Promise.all([api<Asset[]>('GET', '/api/assets'), api<Room[]>('GET', '/api/rooms')]);
      setAssets(nextAssets);
      setRooms(nextRooms);
    } catch (error) {
      setMessage({ text: errorText(error), isError: true });
    }
  }

  // Errors from the API are shown, never swallowed.
  const run: Run = async (successText, action) => {
    try {
      await action();
      setMessage({ text: successText, isError: false });
    } catch (error) {
      setMessage({ text: errorText(error), isError: true });
    }
    await refresh();
  };

  async function signOut() {
    try {
      await api('POST', '/api/auth/sign-out', {});
      window.location.assign('/sign-in');
    } catch (error) {
      setMessage({ text: errorText(error), isError: true });
    }
  }

  // Load the lists once when the page opens.
  useEffect(() => {
    refresh();
  }, []);

  return (
    <main>
      <div className="row">
        <h1>Assets and Rooms</h1>
        <span>{email} <button type="button" onClick={signOut}>Sign out</button></span>
      </div>
      <p className="lede">Demo target for the Network Chain Recorder. Every action below is a JSON API call; ids come from the server.</p>
      <p className={message.isError ? 'message error' : 'message'} role="status" aria-live="polite">{message.text}</p>

      <div className="columns">
        <section aria-labelledby="assets-heading">
          <h2 id="assets-heading">Assets</h2>
          <AssetForm run={run} />
          <ul>
            {assets.length === 0 && <li className="empty">No assets yet.</li>}
            {assets.map((asset) => (
              <li key={asset.id} className="card row">
                <AssetLabel asset={asset} />
                <button type="button" className="danger" onClick={() => run(`Deleted ${asset.name}`, () => api('DELETE', `/api/assets/${asset.id}`))}>Delete</button>
              </li>
            ))}
          </ul>
        </section>

        <section aria-labelledby="rooms-heading">
          <h2 id="rooms-heading">Rooms</h2>
          <RoomForm run={run} />
          <ul>
            {rooms.length === 0 && <li className="empty">No rooms yet.</li>}
            {rooms.map((room) => <RoomCard key={room.id} room={room} assets={assets} run={run} />)}
          </ul>
        </section>
      </div>
    </main>
  );
}
