// A certificate that Node does not trust: then no call of a test gets through, and the error of Playwright does not say how to repair it.

import { once } from "node:events";
import { isIP } from "node:net";
import { connect } from "node:tls";

import { codeOf } from "./errors.ts";

// Not among them: one that has expired or is for another address. No setting of Node's trust changes that.
const NOT_TRUSTED = new Set([
  "UNABLE_TO_GET_ISSUER_CERT",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "CERT_UNTRUSTED",
]);
const ANSWER_MS = 5000;

/** Whether Node refuses the certificate of an address. Only says hello to it, with the check that every call of the test makes. */
const isNotTrusted = async (origin: string): Promise<boolean> => {
  if (!URL.canParse(origin) || new URL(origin).protocol !== "https:") {
    return false;
  }
  const { hostname, port } = new URL(origin);
  const host = hostname.replaceAll(/^\[|\]$/gu, "");
  const socket = connect({
    host,
    port: Number(port || 443),
    ...(isIP(host) ? {} : { servername: host }),
  });
  try {
    await once(socket, "secureConnect", {
      signal: AbortSignal.timeout(ANSWER_MS),
    });
    return false;
  } catch (error) {
    return NOT_TRUSTED.has(codeOf(error));
  } finally {
    socket.destroy();
  }
};

/** How this Node can be told to trust what the computer trusts. The variable is there since 22.19 and 24.6, the option since 22.15 and 23.8. */
const howToTrust = (): string => {
  const [major = 0, minor = 0] = process.versions.node.split(".").map(Number);
  const ownFile =
    "NODE_EXTRA_CA_CERTS=<file>, the certificate of your company or of the site as a .pem file";
  if (
    process.env.NODE_USE_SYSTEM_CA === "1" ||
    /--use-system-ca/u.test(process.env.NODE_OPTIONS ?? "")
  ) {
    return `The computer does not trust it either. Set ${ownFile}`;
  }
  const hasVariable =
    major > 24 || (major === 24 && minor >= 6) || (major === 22 && minor >= 19);
  if (hasVariable) {
    return `Set NODE_USE_SYSTEM_CA=1 and run it again: then Node trusts what the computer trusts. If that does not help, set ${ownFile}`;
  }
  return process.allowedNodeEnvironmentFlags.has("--use-system-ca")
    ? `Set NODE_OPTIONS=--use-system-ca and run it again: then Node trusts what the computer trusts. (Node 22.19, 24.6 and newer also know NODE_USE_SYSTEM_CA=1.) If that does not help, set ${ownFile}`
    : `Set ${ownFile}, and run it again. Or use Node 22.19, 24.6 or newer with NODE_USE_SYSTEM_CA=1: then Node trusts what the computer trusts`;
};

/** Says after a run that failed when one of the `origins` has a certificate that Node does not trust: then no call got through to it. */
export const explainCertificate = async (origins: string[]): Promise<void> => {
  const refused = await Promise.all(origins.map(isNotTrusted));
  for (const origin of origins.filter((_, index) => refused[index])) {
    console.error(
      `qadaddy: Node does not trust the certificate of ${new URL(origin).host}, so no call got through to it. A browser can trust it all the same, for example on a work computer whose company looks into web traffic. ${howToTrust()}.`
    );
  }
};
