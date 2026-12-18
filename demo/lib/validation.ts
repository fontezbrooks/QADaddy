import { ASSET_TYPES } from "./schema";
import type { AssetType } from "./schema";

const MAX_NAME_LENGTH = 100;
const MAX_URL_LENGTH = 2000;
const ALLOWED_URL_PROTOCOLS = ["http:", "https:", "rtsp:", "rtmp:"];

export class HttpError extends Error {
  override name = "HttpError";
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export type JsonObject = Record<string, unknown>;

export interface AssetInput {
  type: AssetType;
  name: string;
  timezone: string | null;
  url: string | null;
  durationSeconds: number | null;
}

export const requireName = (value: unknown): string => {
  if (typeof value !== "string" || value.trim() === "") {
    throw new HttpError(
      400,
      '"name" is required and must be a non-empty string'
    );
  }
  const name = value.trim();
  if (name.length > MAX_NAME_LENGTH) {
    throw new HttpError(
      400,
      `"name" must be at most ${MAX_NAME_LENGTH} characters`
    );
  }
  return name;
};

const requireTimezone = (value: unknown): string => {
  if (typeof value !== "string" || value === "") {
    throw new HttpError(
      400,
      '"timezone" is required for a clock, e.g. "America/Chicago"'
    );
  }
  try {
    Intl.DateTimeFormat("en-US", { timeZone: value });
  } catch {
    throw new HttpError(
      400,
      `"timezone" is not a known IANA time zone: ${value}`
    );
  }
  return value;
};

const requireUrl = (value: unknown): string => {
  if (
    typeof value !== "string" ||
    value.length > MAX_URL_LENGTH ||
    !URL.canParse(value)
  ) {
    throw new HttpError(400, '"url" is required and must be a valid URL');
  }
  if (!ALLOWED_URL_PROTOCOLS.includes(new URL(value).protocol)) {
    throw new HttpError(
      400,
      `"url" must start with one of: ${ALLOWED_URL_PROTOCOLS.join(", ")}`
    );
  }
  return value;
};

const optionalDuration = (value: unknown): number | null => {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new HttpError(400, '"durationSeconds" must be a positive number');
  }
  return value;
};

export const requireAssetType = (value: unknown): AssetType => {
  const type = ASSET_TYPES.find((candidate) => candidate === value);
  if (!type) {
    throw new HttpError(
      400,
      `"type" must be one of: ${ASSET_TYPES.join(", ")}`
    );
  }
  return type;
};

/** Picks and validates the fields of the asset's own type. Everything else in the body is ignored. */
export const parseAsset = (body: JsonObject): AssetInput => {
  const type = requireAssetType(body.type);
  return {
    type,
    name: requireName(body.name),
    timezone: type === "clock" ? requireTimezone(body.timezone) : null,
    url: type === "clock" ? null : requireUrl(body.url),
    durationSeconds:
      type === "video" ? optionalDuration(body.durationSeconds) : null,
  };
};

export const requireAssetId = (value: unknown): string => {
  if (typeof value !== "string" || value === "") {
    throw new HttpError(400, '"assetId" is required and must be a string');
  }
  return value;
};
