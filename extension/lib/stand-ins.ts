// Pure: finds the stand-ins that a saved file has in the place of its secrets. redact-text.ts makes them.

// Each kind of stand-in that standInFor() of redact-text.ts gives.
const STAND_INS =
  /qadaddy[-~:]redacted-\d+=?|\(redacted \d+\)|eyJyZWRhY3RlZCI6[\w-]+\.[\w-]+\.redacted|(?<!\d)9000000\d{5}(?!\d)/gu;
// The signs in them that an address or a form writes in another way, also when it is encoded twice.
const ENCODED_SIGN = /%(?:25)?(?<code>2[089]|3[AD]|7E)/giu;

/** The stand-ins in a text, each once, as standInFor() gave them. */
export const standInsIn = (text: string): string[] => [
  ...new Set(
    text
      .replaceAll("+", " ")
      .replaceAll(ENCODED_SIGN, (_sign, code: string) =>
        String.fromCodePoint(Number.parseInt(code, 16))
      )
      .match(STAND_INS)
  ),
];
