// How the answers of a failed test get from the process of Playwright to the one of `qadaddy run`: through a file in a folder of its own,
// encrypted with a key that only these two know. An answer can hold a token, and a process that is killed leaves its files behind.

import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  randomUUID,
} from "node:crypto";
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import nodePath from "node:path";

import type { NamedValue } from "../extension/lib/types.ts";

/** The variable that tells the process of Playwright where to write, and with which key. */
export const BOX = "QADADDY_ANSWERS";

/** A call that was answered, as it came over the line. */
export interface PlayedCall {
  method: string;
  url: string;
  status: number;
  headers: NamedValue[];
  /** In base64, and still compressed when the server did that. null when there was too much to keep. */
  body: string | null;
  size: number;
  /** False when the connection ended in the middle of the answer. */
  isWhole: boolean;
}
/** A try of a test, with what Playwright says of it. */
export interface PlayedTry {
  file: string;
  retry: number;
  repeat: number;
  status: string;
  errors: { message: string; stack: string }[];
  calls: PlayedCall[];
}

export interface Box {
  /** The value of the variable. */
  address: string;
  read: () => PlayedTry[];
  remove: () => void;
}

const CIPHER = "aes-256-gcm";
const KEY_BYTES = 32;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;

const open = (sealed: Buffer, key: Buffer): PlayedTry[] => {
  const nonce = sealed.subarray(0, NONCE_BYTES);
  const tag = sealed.subarray(NONCE_BYTES, NONCE_BYTES + TAG_BYTES);
  const decipher = createDecipheriv(CIPHER, key, nonce);
  decipher.setAuthTag(tag);
  const text = Buffer.concat([
    decipher.update(sealed.subarray(NONCE_BYTES + TAG_BYTES)),
    decipher.final(),
  ]);
  return JSON.parse(text.toString());
};

/** Makes the folder for one run. */
export const makeBox = (): Box => {
  const folder = mkdtempSync(nodePath.join(tmpdir(), "qadaddy-"));
  const key = randomBytes(KEY_BYTES);
  return {
    address: `${key.toString("hex")}:${folder}`,
    read: () =>
      readdirSync(folder).flatMap((name) =>
        open(readFileSync(nodePath.join(folder, name)), key)
      ),
    remove: () => {
      try {
        rmSync(folder, { recursive: true, force: true });
      } catch {
        // What is left there nobody can read.
      }
    },
  };
};

/** Writes the tries into the box at `address`. Each process of Playwright writes a file of its own. */
export const putInBox = (address: string, tries: PlayedTry[]): void => {
  const [key = "", ...folder] = address.split(":");
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv(CIPHER, Buffer.from(key, "hex"), nonce);
  const text = Buffer.concat([
    cipher.update(JSON.stringify(tries)),
    cipher.final(),
  ]);
  writeFileSync(
    nodePath.join(folder.join(":"), randomUUID()),
    Buffer.concat([nonce, cipher.getAuthTag(), text])
  );
};
