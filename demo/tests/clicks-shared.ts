// What the tests of the recorded clicks share.

import { get, listOf, parse } from "../../extension/test/helpers.ts";

// a few reads of the recorder, which runs every 100 ms
export const SETTLE_MS = 400;

// ---------- small pages ----------

export const PAGES: Record<string, (url: URL) => string> = {
  "/links": (
    url
  ) => `<h1>Page ${url.searchParams.get("n")}</h1><a href="/links?n=${Number(url.searchParams.get("n")) + 1}">Next of ${url.searchParams.get("n")}</a>
    <button onclick="history.pushState(null, '', '/moved')">Move</button><button>Stay</button>`,
  "/frame": () =>
    '<button>Outside</button><iframe title="Payment" srcdoc="<button>Inside</button>"></iframe>',
  "/shadow":
    () => `<open-box></open-box><closed-box style="display:block;width:200px;height:40px"></closed-box><script>
    document.querySelector('open-box').attachShadow({ mode: 'open' }).innerHTML = '<label>Nick <input name="nick"></label><label><input type="checkbox"> News</label><button>Open inner</button>';
    document.querySelector('closed-box').attachShadow({ mode: 'closed' }).innerHTML = '<button style="width:200px;height:40px">Closed inner</button>';</script>`,
  "/leave": (url) =>
    `<a href="${url.searchParams.get("to")}">Pay elsewhere</a>`,
  "/search": () =>
    `<label>Search <input name="q" oninput="fetch(\`/api/search?q=\${this.value}\`)"></label><button onclick="fetch(\`/api/buy\`, { method: \`POST\` })">Buy</button>`,
  "/passwords":
    () => `<label>Plain <input name="a1" type="password"></label><button onclick="document.querySelector('[name=a1]').type = 'text'">Show</button>
    <label>Second <input name="a2" autocomplete="current-password"></label><label>Third <input name="userPassword"></label><label>Other <input name="other"></label>`,
  "/inner-password": () => `<sign-in></sign-in><script>
    const form = document.querySelector('sign-in').attachShadow({ mode: 'open' });
    form.innerHTML = '<pass-field></pass-field><button>Show</button>';
    const inner = form.querySelector('pass-field').attachShadow({ mode: 'open' });
    inner.innerHTML = '<label>Plain <input name="a1" type="password"></label>';
    form.querySelector('button').onclick = () => { inner.querySelector('input').type = 'text'; };</script>`,
  "/parts": () =>
    '<button>Go<span hidden> away</span></button><b id=":r1:">Delete it</b><button aria-labelledby=":r1:" data-testid="labelled">x</button>',
  "/names":
    () => `<button aria-label="Close">x</button><span id="t">Delete it</span><button aria-labelledby="t">x</button><button><img alt="Print" width="20" height="20"></button>
    <input type="submit" value="Send"><input placeholder="City"><a href="#a"> Two
    words </a><div onclick="0">Card</div><div onclick="0" title="Star"><svg width="20" height="20"><rect width="20" height="20"/></svg></div><details><summary>More</summary></details>
    <label><input type="radio" name="size" value="s"> Small</label><textarea aria-label="Notes"></textarea><p contenteditable title="Letter">Dear Ann</p>`,
};

/** The actions in a saved file. */
export const savedActions = (file: string): unknown[] =>
  listOf(get(parse(file), "log", "_QADaddy", "actions"), "the saved actions");
