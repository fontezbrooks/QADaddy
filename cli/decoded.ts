// Pure: a text with its escapes read, and where each sign of it stood. A secret can be written in many ways (percent-encoded, as JSON, as HTML,
// one inside the other), and this finds it in all of them without a list of the ways.

/** A text and, for each of its signs, where it begins and ends in the text it was made from. */
export interface Layer {
  text: string;
  starts: number[] | null;
  ends: number[] | null;
}

const ESCAPE =
  /(?:%[0-9a-f]{2})+|\\u[0-9a-f]{4}|\\x[0-9a-f]{2}|\\["'`$\\/bfnrt]|&(?:#\d{1,7}|#x[0-9a-f]{1,6}|amp|lt|gt|quot|apos);/giu;
const ENTITIES = new Map([
  ["&amp;", "&"],
  ["&lt;", "<"],
  ["&gt;", ">"],
  ["&quot;", '"'],
  ["&apos;", "'"],
]);
const CONTROLS = new Map([
  ["b", "\b"],
  ["f", "\f"],
  ["n", "\n"],
  ["r", "\r"],
  ["t", "\t"],
]);
const PERCENT_LENGTH = 3;
const MAX_CODE_POINT = 0x10_ff_ff;
// An address inside an address inside an address.
const MAX_LAYERS = 5;

/** A sign that was read, and how long it was written. */
type Sign = [sign: string, length: number];

const percentSigns = (escape: string): Sign[] => {
  const bytes = Buffer.from(escape.replaceAll("%", ""), "hex");
  try {
    const text = new TextDecoder("utf-8", {
      fatal: true,
      ignoreBOM: true,
    }).decode(bytes);
    return [...text].map((sign) => [
      sign,
      Buffer.byteLength(sign) * PERCENT_LENGTH,
    ]);
  } catch {
    // not UTF-8: one sign for each byte, as in older encodings
    return [...bytes.toString("latin1")].map((sign) => [sign, PERCENT_LENGTH]);
  }
};

const ofCode = (digits: string, base: number, escape: string): string => {
  const code = Number.parseInt(digits, base);
  return code <= MAX_CODE_POINT ? String.fromCodePoint(code) : escape;
};

const signsOf = (escape: string): Sign[] => {
  if (escape.startsWith("%")) {
    return percentSigns(escape);
  }
  const lower = escape.toLowerCase();
  if (lower.startsWith("&#x")) {
    return [[ofCode(escape.slice(3, -1), 16, escape), escape.length]];
  }
  if (lower.startsWith("&#")) {
    return [[ofCode(escape.slice(2, -1), 10, escape), escape.length]];
  }
  if (lower.startsWith("&")) {
    return [[ENTITIES.get(lower) ?? escape, escape.length]];
  }
  if (escape.length > 2) {
    return [[ofCode(escape.slice(2), 16, escape), escape.length]];
  }
  const sign = escape.slice(1);
  return [[CONTROLS.get(sign) ?? sign, escape.length]];
};

/** `layer` with its escapes read once, or null when it has none. */
const decode = ({ text, starts, ends }: Layer): Layer | null => {
  const pieces: string[] = [];
  const from: number[] = [];
  const to: number[] = [];
  const add = (sign: string, start: number, end: number): void => {
    pieces.push(sign);
    // a sign such as an emoji is two units of a string
    from.push(
      ...Array.from({ length: sign.length }, () => starts?.[start] ?? start)
    );
    to.push(
      ...Array.from({ length: sign.length }, () => ends?.[end - 1] ?? end)
    );
  };
  const addPlain = (start: number, end: number): void => {
    for (let at = start; at < end; at += 1) {
      add(text.charAt(at), at, at + 1);
    }
  };
  let done = 0;
  for (const { 0: escape, index } of text.matchAll(ESCAPE)) {
    addPlain(done, index);
    let at = index;
    for (const [sign, length] of signsOf(escape)) {
      add(sign, at, at + length);
      at += length;
    }
    done = index + escape.length;
  }
  if (done === 0) {
    return null;
  }
  addPlain(done, text.length);
  return { text: pieces.join(""), starts: from, ends: to };
};

/** `text` as it is, and then with its escapes read once, twice, until there are none. */
export const layersOf = (text: string): Layer[] => {
  const layers: Layer[] = [];
  let layer: Layer | null = { text, starts: null, ends: null };
  while (layer !== null && layers.length < MAX_LAYERS) {
    layers.push(layer);
    layer = decode(layer);
  }
  return layers;
};
