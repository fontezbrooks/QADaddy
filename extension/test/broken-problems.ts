// Files that are no list of known accessibility problems. The command line tool and the written test must both refuse each of them, because the
// test also runs without the tool.

const listWith = (change: object): string =>
  JSON.stringify({
    problems: [
      { page: "/", rule: "label", place: "form input", count: 1 },
      { page: "/", rule: "label", place: "form input", count: 1, ...change },
    ],
  });

export const BROKEN_LISTS: [reason: string, text: string][] = [
  ["empty", ""],
  ["cut off", listWith({}).slice(0, 30)],
  ["nothing", "null"],
  ["another JSON", "[]"],
  ["no list", '{"problems":{}}'],
  ["an empty text in place of the list", '{"problems":""}'],
  ["a problem that is none", '{"problems":[null]}'],
  ["a problem without a field", '{"problems":[{}]}'],
  ["a problem without a page", listWith({ page: undefined })],
  ["a rule that is no text", listWith({ rule: 5 })],
  ["a place that is no text", listWith({ place: ["form"] })],
  ["no number", listWith({ count: null })],
  ["a number below one", listWith({ count: 0 })],
  ["half a place", listWith({ count: 1.5 })],
  ["a number as a text", listWith({ count: "1" })],
  ["another word than any", listWith({ count: "many" })],
];
