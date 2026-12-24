// The fields of the forms in the HTML of a page load, one object of name to value per form: what a sign-in form sends of the page, such
// as a hidden CSRF token. Two forms of a page can hold a token of the same name, so each form keeps its own; the first object holds the
// inputs before the first form. A plain reading of the <form> and <input> tags, the same one that each output does at run time with the
// helper below: an input without a name is skipped, the first input of a name in a form wins, and only the entities that a page writes
// into an attribute are read.

const INPUT_TAG = /<input\b[^>]*>/giu;
const FORM_START = /<form\b/iu;
// A decimal entity, a hexadecimal one, or a named one: one group each, handed to the function of replaceAll in this order.
const ENTITY =
  /&(?:#(?<decimal>\d+)|#x(?<hex>[0-9a-f]+)|(?<named>amp|lt|gt|quot|apos));/giu;
const NAMED: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};
const DECIMAL = 10;
const HEX = 16;
const LAST_CODE_POINT = 0x10_ff_ff;
const FIRST_SURROGATE = 0xd8_00;
const LAST_SURROGATE = 0xdf_ff;

// A number past the last character, or half of one, is no character.
const isCharacter = (code: number): boolean =>
  code <= LAST_CODE_POINT && (code < FIRST_SURROGATE || code > LAST_SURROGATE);

const decoded = (text: string): string =>
  text.replaceAll(
    ENTITY,
    (whole, decimal?: string, hex?: string, named?: string): string => {
      if (named !== undefined) {
        return NAMED[named.toLowerCase()] ?? whole;
      }
      const code =
        decimal === undefined
          ? Number.parseInt(hex ?? "", HEX)
          : Number.parseInt(decimal, DECIMAL);
      // What is no character stays as it is written.
      return isCharacter(code) ? String.fromCodePoint(code) : whole;
    }
  );

// The value of the attribute `name` of a tag: in double quotes, in single quotes or bare.
const attributeOf = (tag: string, name: string): string | undefined => {
  const found = new RegExp(
    String.raw`\s${name}\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))`,
    "iu"
  ).exec(tag);
  return found === null ? undefined : (found[1] ?? found[2] ?? found[3]);
};

const inputsIn = (form: string): Record<string, string> => {
  const inputs = new Map<string, string>();
  for (const [tag] of form.matchAll(INPUT_TAG)) {
    const name = attributeOf(tag, "name");
    if (name !== undefined && !inputs.has(decoded(name))) {
      inputs.set(decoded(name), decoded(attributeOf(tag, "value") ?? ""));
    }
  }
  return Object.fromEntries(inputs);
};

/** The inputs of the page `html` by name, one object per form, after the inputs before the first form. One empty object for a text that is no page. */
export const pageInputs = (html: string | null): Record<string, string>[] =>
  (html ?? "").split(FORM_START).map(inputsIn);

/**
 * inputsOf() of a script: pageInputs() above, for TypeScript with `isTyped`, else for the JavaScript of a collection. A script reads the page
 * that its page load got with it, so that the next step sends what the form of that page holds.
 */
export const inputsOfHelper = (isTyped: boolean): string[] => {
  const typed = (type: string): string => (isTyped ? type : "");
  return [
    "// The fields of each form of a page by name, read as QADaddy read the recorded page: the first input of each name in a form wins.",
    `function inputsOf(html${typed(": unknown")})${typed(": Record<string, string>[]")} {`,
    `  const named${typed(": Record<string, string>")} = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };`,
    `  const decoded = (text${typed(": string")}) => text.replace(/&(?:#(\\d+)|#x([0-9a-f]+)|(amp|lt|gt|quot|apos));/giu, (whole${typed(": string")}, decimal${typed("?: string")}, hex${typed("?: string")}, name${typed("?: string")}) => {`,
    "    if (name !== undefined) return named[name.toLowerCase()] ?? whole;",
    "    const code = decimal === undefined ? Number.parseInt(hex ?? '', 16) : Number.parseInt(decimal, 10);",
    "    // A number past the last character, or half of one, stays as it is written.",
    "    return code <= 0x10ffff && (code < 0xd800 || code > 0xdfff) ? String.fromCodePoint(code) : whole;",
    "  });",
    `  const attribute = (tag${typed(": string")}, name${typed(": string")}) => {`,
    String.raw`    const found = new RegExp('\\s' + name + '\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\'|([^\\s"\'>]+))', 'iu').exec(tag);`,
    "    return found === null ? undefined : (found[1] ?? found[2] ?? found[3]);",
    "  };",
    "  return String(html ?? '').split(/<form\\b/iu).map((form) => {",
    `    const inputs = new Map${typed("<string, string>")}();`,
    "    for (const [tag] of form.matchAll(/<input\\b[^>]*>/giu)) {",
    "      const name = attribute(tag, 'name');",
    "      if (name !== undefined && !inputs.has(decoded(name))) inputs.set(decoded(name), decoded(attribute(tag, 'value') ?? ''));",
    "    }",
    "    return Object.fromEntries(inputs);",
    "  });",
    "}",
  ];
};

/** inputs_of of a bash script: pageInputs() above in jq. It reads a page on stdin and prints the fields of each form as JSON. */
export const INPUTS_OF_BASH = [
  "# Prints the fields of each form of the page on stdin as JSON, read as QADaddy read the recorded page: the first input of each name in a form wins.",
  "inputs_of() {",
  "  jq -Rsc '",
  String.raw`    def attribute($name): [capture("\\s" + $name + "\\s*=\\s*(?:\"(?<a>[^\"]*)\"|\u0027(?<b>[^\u0027]*)\u0027|(?<c>[^\\s\"\u0027>]+))"; "i")] | if length == 0 then null else .[0] | .a // .b // .c end;`,
  "    def hex: ascii_downcase | explode | reduce .[] as $c (0; . * 16 + if $c >= 97 then $c - 87 else $c - 48 end);",
  "    # A number past the last character, or half of one, stays as it is written.",
  String.raw`    def decoded: gsub("(?<w>&(?:#(?<d>[0-9]+)|#x(?<h>[0-9a-f]+)|(?<n>amp|lt|gt|quot|apos));)"; if .n then {"amp": "&", "lt": "<", "gt": ">", "quot": "\"", "apos": "\u0027"}[.n | ascii_downcase] else (if .d then .d | tonumber else .h | hex end) as $code | if $code <= 1114111 and ($code < 55296 or $code > 57343) then [$code] | implode else .w end end; "i");`,
  String.raw`    [splits("<form\\b"; "i")] | map(reduce scan("<input\\b[^>]*>"; "i") as $tag ({}; ($tag | attribute("name")) as $name | if $name == null then . else ($name | decoded) as $key | if has($key) then . else . + {($key): ($tag | attribute("value") // "" | decoded)} end end))`,
  "  '",
  "}",
];
