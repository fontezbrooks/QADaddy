// A server whose certificate nobody trusts, for the tests of the command line tool.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer } from "node:https";
import path from "node:path";

import {
  closeServer,
  listening,
  portOf,
} from "../../extension/test/helpers.ts";

/** A server with a certificate of its own, made for this run by openssl. Nobody trusts it unless told to. */
export const ownCertificate = async (folder: string) => {
  const [key, cert] = [
    path.join(folder, "key.pem"),
    path.join(folder, "cert.pem"),
  ];
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-days",
      "2",
      "-subj",
      "/CN=localhost",
      "-addext",
      "subjectAltName=DNS:localhost,IP:127.0.0.1",
      "-keyout",
      key,
      "-out",
      cert,
    ],
    { stdio: "ignore" }
  );
  const server = createServer(
    { key: readFileSync(key), cert: readFileSync(cert) },
    (_request, response) => response.end("{}")
  );
  await listening(server);
  return {
    base: `https://localhost:${portOf(server)}`,
    cert,
    stop: () => closeServer(server),
  };
};
