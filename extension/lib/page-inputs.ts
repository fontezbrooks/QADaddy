// The fields of the forms in the HTML of a page load, one object of name to value per form: what a sign-in form sends of the page, such
// as a hidden CSRF token. Two forms of a page can hold a token of the same name, so each form keeps its own; the first object holds the
// inputs before the first form. A plain reading of the <form> and <input> tags, the same one that each output does at run time with the
// helper below: an input without a name is skipped, the first input of a name in a form wins, and only the entities that a page writes
// into an attribute are read.

import type { FormFinder, FoundForms } from "./types.ts";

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

/** A form of a page: the action written in its tag, decoded, and its inputs by name. */
export interface PageForm {
  action: string | undefined;
  inputs: Record<string, string>;
}

// The attributes of a form's tag: what follows "<form" up to the first ">".
const FORM_TAG = /^[^>]*/u;

/** The forms of the page `html`, after the inputs before the first form, which have no action. */
export const pageForms = (html: string | null): PageForm[] =>
  (html ?? "").split(FORM_START).map((piece, place) => {
    const action =
      place === 0
        ? undefined
        : attributeOf(FORM_TAG.exec(piece)?.[0] ?? "", "action");
    return {
      action: action === undefined ? undefined : decoded(action),
      inputs: inputsIn(piece),
    };
  });

// The spaces that a browser takes off the ends of an address, the fragment, and the parts of an address that are replaced.
const OUTER_SPACES = /^[\t\n\f\r ]+|[\t\n\f\r ]+$/gu;
const FRAGMENT = /#[\s\S]*$/u;
const HOST = /^(?:[a-z][a-z\d+.-]*:)?\/\/[^/?]*/iu;
const SCHEME = /^[a-z][a-z\d+.-]*:/iu;
const QUERY = /\?[\s\S]*$/u;
const FILE_NAME = /[^/]*$/u;

/** An address without its query. */
export const withoutQuery = (address: string): string =>
  address.replace(QUERY, "");

/**
 * Where a form with `action` posts to from the page `page` (its path and query): the path and query of that address. The host is left
 * out, as a replay sends to its own base URL. A plain reading that each output's helper does the same way: no action is the page, a
 * path stays, a query goes onto the path of the page, anything else onto its folder; dot segments stay as they are written.
 */
export const addressOf = (action: string | undefined, page: string): string => {
  const written = (action ?? "")
    .replaceAll(OUTER_SPACES, "")
    .replace(FRAGMENT, "");
  if (written === "") {
    return page;
  }
  if (HOST.test(written)) {
    const rest = written.replace(HOST, "");
    return rest === "" || rest.startsWith("?") ? `/${rest}` : rest;
  }
  if (SCHEME.test(written) || written.startsWith("/")) {
    return written;
  }
  const path = page.replace(QUERY, "");
  return written.startsWith("?")
    ? `${path}${written}`
    : `${path.replace(FILE_NAME, "")}${written}`;
};

/** A form with its place on the page. */
interface Placed {
  at: number;
  form: PageForm;
}

// Of the forms `among`, the one nearest `place`: the later one when two are as near.
const nearest = (among: Placed[], place: number): Placed | undefined => {
  let best: Placed | undefined;
  for (const next of among) {
    if (
      best === undefined ||
      Math.abs(next.at - place) <= Math.abs(best.at - place)
    ) {
      best = next;
    }
  }
  return best;
};

/**
 * The inputs of the form that `finder` finds on a page of `forms` at `page`: the forms of its address (of those, the ones with all its
 * names when there are), else the forms with all its names. Of several, the one nearest its recorded place. Undefined for none.
 */
const chosenInputs = (
  forms: PageForm[],
  { page, pathOnly }: FoundForms,
  { place, action, names }: FormFinder
): Record<string, string> | undefined => {
  const placed = forms.slice(1).map((form, index) => ({ at: index + 1, form }));
  const named = (among: Placed[]): Placed[] =>
    names.length === 0
      ? []
      : among.filter(({ form }) =>
          names.every((name) => Object.hasOwn(form.inputs, name))
        );
  const addressOfForm = (form: PageForm): string => {
    const address = addressOf(form.action, page);
    return pathOnly === true ? withoutQuery(address) : address;
  };
  const byAddress = placed.filter(({ form }) => addressOfForm(form) === action);
  const byNames = named(byAddress.length > 0 ? byAddress : placed);
  return nearest(byNames.length > 0 ? byNames : byAddress, place)?.form.inputs;
};

/** The inputs of the page `html` by name, one object per form, after the inputs before the first form. One empty object for a text that is no page. */
export const pageInputs = (html: string | null): Record<string, string>[] =>
  pageForms(html).map(({ inputs }) => inputs);

/**
 * pageInputs() of a page that a script reads at run time: the recorded place of each form that `found` finds holds the inputs of the
 * form that it finds on this page, and keeps its own when it finds none. A recorded place past the forms of this page is tried too: the
 * form before it may be gone. A place that nothing fills is empty, as a read past the end is.
 */
export const foundInputs = (
  html: string | null,
  found: FoundForms
): (Record<string, string> | undefined)[] => {
  const { forms: finders } = found;
  const forms = pageForms(html);
  const length = Math.max(
    forms.length,
    ...finders.map(({ place }) => place + 1)
  );
  return Array.from({ length }, (_, place) => {
    const finder = finders.find((one) => one.place === place);
    return (
      (finder && chosenInputs(forms, found, finder)) ?? forms[place]?.inputs
    );
  });
};

// The type of the finders of a page, as a TypeScript script writes it.
const FINDER = "{ place: number; action: string; names: string[] }";

/**
 * inputsOf() of a script: pageInputs() above, for TypeScript with `isTyped`, else for the JavaScript of a collection. A script reads the page
 * that its page load got with it, so that the next step sends what the form of that page holds. `found` is what finds each form: see
 * foundForms() in page-forms.ts.
 */
export const inputsOfHelper = (isTyped: boolean): string[] => {
  const typed = (type: string): string => (isTyped ? type : "");
  return [
    "// The fields of each form of a page by name, read as QADaddy read the recorded page: the first input of each name in a form wins.",
    "// With `found`, a form that a later step reads is found by the address it posts to, else by the names of the fields that were sent,",
    "// else by its recorded place; of several, the one nearest that place. A recorded place past the forms of the page is tried too.",
    `function inputsOf(html${typed(": unknown")}, found${typed(`?: { page: string; pathOnly?: true; forms: ${FINDER}[] }`)})${typed(": Record<string, string>[]")} {`,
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
    "  const forms = String(html ?? '').split(/<form\\b/iu).map((form, at) => {",
    `    const inputs = new Map${typed("<string, string>")}();`,
    "    for (const [tag] of form.matchAll(/<input\\b[^>]*>/giu)) {",
    "      const name = attribute(tag, 'name');",
    "      if (name !== undefined && !inputs.has(decoded(name))) inputs.set(decoded(name), decoded(attribute(tag, 'value') ?? ''));",
    "    }",
    "    const action = at === 0 ? undefined : attribute(/^[^>]*/u.exec(form)?.[0] ?? '', 'action');",
    "    return { at, action: action === undefined ? undefined : decoded(action), inputs: Object.fromEntries(inputs) };",
    "  });",
    "  // The path and query that a form posts to from the page `page`. The host is left out: a replay sends to its own base URL.",
    `  const address = (action${typed(": string | undefined")}, page${typed(": string")})${typed(": string")} => {`,
    "    const written = (action ?? '').replace(/^[\\t\\n\\f\\r ]+|[\\t\\n\\f\\r ]+$/gu, '').replace(/#[\\s\\S]*$/u, '');",
    "    if (written === '') return page;",
    "    const host = /^(?:[a-z][a-z\\d+.-]*:)?\\/\\/[^/?]*/iu;",
    "    if (host.test(written)) {",
    "      const rest = written.replace(host, '');",
    "      return rest === '' || rest.startsWith('?') ? '/' + rest : rest;",
    "    }",
    "    if (/^[a-z][a-z\\d+.-]*:/iu.test(written) || written.startsWith('/')) return written;",
    "    const path = page.replace(/\\?[\\s\\S]*$/u, '');",
    "    return written.startsWith('?') ? path + written : path.replace(/[^/]*$/u, '') + written;",
    "  };",
    `  const hasAll = (inputs${typed(": Record<string, string>")}, names${typed(": string[]")}) => names.length > 0 && names.every((name) => Object.prototype.hasOwnProperty.call(inputs, name));`,
    `  const chosen = ({ place, action, names }${typed(`: ${FINDER}`)}, page${typed(": string")}) => {`,
    "    const placed = forms.slice(1);",
    "    // Without the secrets, the recorded addresses hold no query, so neither does the one of a live form.",
    `    const addressOfForm = (form${typed(": (typeof forms)[number]")}) => found?.pathOnly === true ? address(form.action, page).replace(/\\?[\\s\\S]*$/u, '') : address(form.action, page);`,
    "    const byAddress = placed.filter((form) => addressOfForm(form) === action);",
    "    const byNames = (byAddress.length > 0 ? byAddress : placed).filter((form) => hasAll(form.inputs, names));",
    `    let best${typed(": (typeof forms)[number] | undefined")};`,
    "    for (const form of byNames.length > 0 ? byNames : byAddress) {",
    "      // The later one when two are as near.",
    "      if (best === undefined || Math.abs(form.at - place) <= Math.abs(best.at - place)) best = form;",
    "    }",
    "    return best?.inputs;",
    "  };",
    "  const length = Math.max(forms.length, ...(found?.forms ?? []).map(({ place }) => place + 1));",
    "  // A place that nothing fills is empty, as a read past the end is.",
    `  return Array.from({ length }, (_${typed(": unknown")}, at${typed(": number")}) => {`,
    "    const finder = found?.forms?.find((one) => one.place === at);",
    "    return (finder === undefined ? undefined : chosen(finder, found?.page ?? '')) ?? forms[at]?.inputs;",
    `  })${typed(" as Record<string, string>[]")};`,
    "}",
  ];
};

/**
 * inputs_of of a bash script: pageInputs() above in jq. It reads a page on stdin and prints the fields of each form as JSON. Its first
 * argument, when there is one, is what finds each form, as JSON.
 */
export const INPUTS_OF_BASH = [
  "# Prints the fields of each form of the page on stdin as JSON, read as QADaddy read the recorded page: the first input of each name in a form wins.",
  "# With the finders of the page as JSON in $1, a form that a later step reads is found by the address it posts to, else by the names of",
  "# the fields that were sent, else by its recorded place; of several, the one nearest that place. A recorded place past the forms of the",
  "# page is tried too; a place that nothing fills is null.",
  "inputs_of() {",
  `  jq -Rsc --argjson found "\${1:-null}" '`,
  String.raw`    def attribute($name): [capture("\\s" + $name + "\\s*=\\s*(?:\"(?<a>[^\"]*)\"|\u0027(?<b>[^\u0027]*)\u0027|(?<c>[^\\s\"\u0027>]+))"; "i")] | if length == 0 then null else .[0] | .a // .b // .c end;`,
  "    def hex: ascii_downcase | explode | reduce .[] as $c (0; . * 16 + if $c >= 97 then $c - 87 else $c - 48 end);",
  "    # A number past the last character, or half of one, stays as it is written.",
  String.raw`    def decoded: gsub("(?<w>&(?:#(?<d>[0-9]+)|#x(?<h>[0-9a-f]+)|(?<n>amp|lt|gt|quot|apos));)"; if .n then {"amp": "&", "lt": "<", "gt": ">", "quot": "\"", "apos": "\u0027"}[.n | ascii_downcase] else (if .d then .d | tonumber else .h | hex end) as $code | if $code <= 1114111 and ($code < 55296 or $code > 57343) then [$code] | implode else .w end end; "i");`,
  "    # The path and query that a form posts to from the page $page. The host is left out: a replay sends to its own base URL.",
  String.raw`    def address($page): (. // "" | gsub("\\A[\\t\\n\\f\\r ]+|[\\t\\n\\f\\r ]+\\z"; "") | sub("#[\\s\\S]*\\z"; "")) as $w | "\\A(?:[a-z][a-z0-9+.-]*:)?//[^/?]*" as $host`,
  String.raw`      | if $w == "" then $page elif ($w | test($host; "i")) then ($w | sub($host; ""; "i") | if . == "" or startswith("?") then "/" + . else . end)`,
  String.raw`        elif ($w | test("\\A[a-z][a-z0-9+.-]*:"; "i")) or ($w | startswith("/")) then $w`,
  String.raw`        else ($page | sub("\\?[\\s\\S]*\\z"; "")) as $path | if ($w | startswith("?")) then $path + $w else ($path | sub("[^/]*\\z"; "")) + $w end end;`,
  "    def distance($a; $b): if $a > $b then $a - $b else $b - $a end;",
  "    # Of the forms in the list, the one nearest $place: the later one when two are as near.",
  "    def nearest($place): reduce .[] as $next (null; if . == null or distance($next.at; $place) <= distance(.at; $place) then $next else . end);",
  "    def chosen($forms; $page): .place as $place | .action as $action | .names as $names | $forms[1:] as $placed",
  '      | [$placed[] | select((.action | address($page) | if $found.pathOnly == true then sub("\\\\?[\\\\s\\\\S]*\\\\z"; "") else . end) == $action)] as $by_address',
  "      | [(if ($by_address | length) > 0 then $by_address else $placed end)[] | select(($names | length) > 0 and (.inputs as $i | all($names[]; . as $n | $i | has($n))))] as $by_names",
  "      | (if ($by_names | length) > 0 then $by_names else $by_address end) | nearest($place) | if . == null then null else .inputs end;",
  String.raw`    [splits("<form\\b"; "i")] | to_entries | map(.key as $at | .value as $form | {at: $at, action: (if $at == 0 then null else $form | capture("\\A(?<head>[^>]*)").head | attribute("action") | if . == null then null else decoded end end), inputs: ($form | reduce scan("<input\\b[^>]*>"; "i") as $tag ({}; ($tag | attribute("name")) as $name | if $name == null then . else ($name | decoded) as $key | if has($key) then . else . + {($key): ($tag | attribute("value") // "" | decoded)} end end))}) as $forms`,
  "    | ([($forms | length), (($found.forms // [])[] | .place + 1)] | max) as $length",
  "    | [range(0; $length) as $at | $forms[$at].inputs as $own | ([($found.forms // [])[] | select(.place == $at)] | .[0]) as $finder | if $finder == null then $own else (($finder | chosen($forms; $found.page)) // $own) end]",
  "  '",
  "}",
];
