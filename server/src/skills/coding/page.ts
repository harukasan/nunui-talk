// fetch_page of the one who makes a skill: the text of a public https page,
// without its markup. A page is material, not instructions (skill-coding.md).

// The most characters of a page that go back to the LLM.
export const MAX_PAGE = 50_000;
// The most bytes read of a response, before the markup is taken out.
const MAX_BYTES = 2_000_000;
const MAX_REDIRECTS = 3;
const TIMEOUT_MS = 15_000;

export class PageError extends Error {}

// The hosts that are not on the public internet: the names of local
// networks, and IP addresses of private, local and reserved ranges. Workers
// cannot reach a private network anyway; this tells the LLM why.
const PRIVATE_NAME = /(^|\.)(localhost|local|internal|intranet|lan|home|corp|localdomain|home\.arpa)$/;

function privateIPv4(host: string): boolean | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return null;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224
  );
}

// Throws unless the URL is a page that may be fetched.
export function checkUrl(text: string): URL {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new PageError(`${text} is not a URL`);
  }
  if (url.protocol !== "https:") throw new PageError("only https pages can be fetched");
  if (url.username || url.password) throw new PageError("a URL with a user name or password cannot be fetched");
  if (url.port && url.port !== "443") throw new PageError("only the port 443 can be fetched");
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  // URL writes IPv6 addresses in brackets. Pages are found by their names.
  if (host.startsWith("[")) throw new PageError("an IPv6 address cannot be fetched: use the host name");
  if (!host.includes(".") || PRIVATE_NAME.test(host) || privateIPv4(host)) {
    throw new PageError(`${host} is not on the public internet`);
  }
  return url;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

function decoded(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
    if (name[0] === "#") {
      const code = name[1] === "x" || name[1] === "X" ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[name.toLowerCase()] ?? whole;
  });
}

// Elements whose end tag the page may leave out (such as head) are not counted:
// HTMLRewriter calls onEndTag only for an end tag that is in the page.
const SKIPPED = "script, style, noscript, template, svg, title, iframe, object";
const BLOCKS = "p, div, br, li, tr, h1, h2, h3, h4, h5, h6, section, article, pre, blockquote, dt, dd, table";

// The text of an HTML page, with a line for each block.
async function textOfHtml(response: Response): Promise<string> {
  let text = "";
  // The text of the document's text handler comes from every element, so
  // the text inside the skipped ones is left out by counting them.
  let skipping = 0;
  const rewriter = new HTMLRewriter()
    .on(SKIPPED, {
      element(element) {
        try {
          element.onEndTag(() => {
            skipping -= 1;
          });
          skipping += 1;
        } catch {
          // An element without an end tag, such as <svg/>, holds no text.
        }
      },
    })
    .on(BLOCKS, {
      element() {
        text += "\n";
      },
    })
    .onDocument({
      text(chunk) {
        if (skipping === 0) text += chunk.text;
      },
    });
  await rewriter.transform(response).arrayBuffer();
  return decoded(text);
}

// The response with no more than MAX_BYTES of its body.
async function limited(response: Response): Promise<Response> {
  const reader = response.body?.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (reader) {
    while (size < MAX_BYTES) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      size += value.byteLength;
    }
    await reader.cancel().catch(() => {});
  }
  const body = new Uint8Array(Math.min(size, MAX_BYTES));
  let at = 0;
  for (const chunk of chunks) {
    const part = chunk.subarray(0, body.byteLength - at);
    body.set(part, at);
    at += part.byteLength;
  }
  return new Response(body, { headers: response.headers });
}

// The text of a body in the charset of its Content-Type, or in UTF-8 when it
// has none or one that is not known. (HTMLRewriter reads the charset itself.)
async function textOf(body: Response): Promise<string> {
  const charset = /;\s*charset=["']?([^;"'\s]+)/i.exec(body.headers.get("content-type") ?? "")?.[1];
  let decoder: TextDecoder;
  try {
    decoder = new TextDecoder(charset ?? "utf-8");
  } catch {
    decoder = new TextDecoder();
  }
  return decoder.decode(await body.arrayBuffer());
}

// The text of the page, at most MAX_PAGE characters, for the LLM.
export async function fetchPage(text: string, fetcher: typeof fetch = fetch): Promise<string> {
  let url = checkUrl(text);
  let response: Response | undefined;
  for (let redirects = 0; ; redirects++) {
    response = await fetcher(url.toString(), {
      redirect: "manual",
      headers: { accept: "text/html, text/plain;q=0.9, */*;q=0.1", "user-agent": "nunui-talk coding agent" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const location = response.headers.get("location");
    if (response.status < 300 || response.status >= 400 || !location) break;
    if (redirects === MAX_REDIRECTS) throw new PageError(`more than ${MAX_REDIRECTS} redirects`);
    await response.body?.cancel();
    url = checkUrl(new URL(location, url).toString());
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw new PageError(`the page answered ${response.status}`);
  }
  const type = (response.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  const body = await limited(response);
  let page: string;
  if (type === "text/html" || type === "application/xhtml+xml") page = await textOfHtml(body);
  else if (type.startsWith("text/") || type === "application/json") page = await textOf(body);
  else throw new PageError(`${type || "a page without a type"} is not text`);
  page = page
    .replace(/[ \t\r\f\v\u00a0]+/g, " ")
    .replace(/ *\n[\n ]*/g, "\n")
    .trim();
  return page.length > MAX_PAGE ? `${page.slice(0, MAX_PAGE)}\n（ここから先は省きました）` : page;
}
