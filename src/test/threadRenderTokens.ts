// The Thread rendering corpus's token form (src/shared/thread-render-corpus.json):
// a drawn chat message (its DOM) read back as blocks and inline tokens, so a
// test can compare what the phone draws with what every client must draw.
// The rules are the corpus's own ($comment there), and the reader is the
// desktop's (`test-utils/thread-render-tokens.ts`):
//
//   Blocks: ["p", …], ["h", level, …], ["ul", items], ["ol", start, items],
//     ["task", [[checked, …], …]], ["quote", blocks], ["code", lang|null, text],
//     ["table", header, rows], ["hr"], ["reply", {n, part, from, firstLine}, blocks].
//   Inline: ["text", s], ["strong", …], ["em", …], ["del", …], ["code", s],
//     ["link", href, …], ["file", {path, line, col}, …], ["img", href, alt],
//     ["br"], ["mention", label, me].
//   Text: whitespace runs count as one space; whitespace at a block's start
//     or end or next to a br goes; adjacent text merges, then whitespace-only
//     text goes. Code text is kept as is; a block's final newline goes.
//   A list item is a list of blocks (inline content straight in the item is
//   one "p"); a task item is its checkbox state and inline tokens.

export type Token = unknown[];

const BLOCK_TAGS = new Set(["p", "h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "blockquote", "pre", "table", "hr", "div"]);
const SKIP_TAGS = new Set(["button", "input", "svg", "script", "style"]);

function tagOf(el: Element): string {
  return el.tagName.toLowerCase();
}

/** Inline tokens under `node` (not cleaned). */
function inlines(node: Node): Token[] {
  const out: Token[] = [];
  for (const child of Array.from(node.childNodes)) out.push(...inlineOf(child));
  return out;
}

function numberOrNull(v: string | null): number | null {
  if (v === null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function inlineOf(node: Node): Token[] {
  if (node.nodeType === 3) return [["text", node.nodeValue ?? ""]];
  if (node.nodeType !== 1) return [];
  const el = node as Element;
  const tag = tagOf(el);
  if (SKIP_TAGS.has(tag)) return [];
  if (tag === "br") return [["br"]];
  if (tag === "strong" || tag === "b") return [["strong", ...cleanInner(inlines(el))]];
  if (tag === "em" || tag === "i") return [["em", ...cleanInner(inlines(el))]];
  if (tag === "del" || tag === "s") return [["del", ...cleanInner(inlines(el))]];
  if (tag === "code") return [["code", el.textContent ?? ""]];
  if (el.hasAttribute("data-chat-image")) return [["img", el.getAttribute("data-chat-image") ?? "", el.getAttribute("data-chat-image-alt") ?? ""]];
  if (el.hasAttribute("data-chat-mention")) return [["mention", el.textContent ?? "", el.hasAttribute("data-mention-me")]];
  if (el.getAttribute("role") === "link" && el.hasAttribute("data-k2-file-path")) {
    return [
      [
        "file",
        {
          path: el.getAttribute("data-k2-file-path") ?? "",
          line: numberOrNull(el.getAttribute("data-k2-file-line")),
          col: numberOrNull(el.getAttribute("data-k2-file-col")),
        },
        ...cleanInner(inlines(el)),
      ],
    ];
  }
  if (tag === "a") {
    const href = el.getAttribute("href");
    return href ? [["link", href, ...cleanInner(inlines(el))]] : inlines(el);
  }
  // Anything else (a wrapper span, a candidate not confirmed) is transparent.
  return inlines(el);
}

function isText(t: Token): t is ["text", string] {
  return t[0] === "text";
}

/** Collapse whitespace, merge adjacent text, drop whitespace-only text. */
function cleanInner(tokens: Token[]): Token[] {
  const merged: Token[] = [];
  for (const t of tokens) {
    const tok: Token = isText(t) ? ["text", t[1].replace(/[ \t\n\r\f]+/g, " ")] : t;
    const last = merged[merged.length - 1];
    if (isText(tok) && last && isText(last)) last[1] = last[1] + tok[1];
    else merged.push(tok);
  }
  return merged.filter((t) => !(isText(t) && t[1].trim() === ""));
}

/** A block's inline tokens: cleaned, trimmed at its ends and around each br. */
export function cleanInline(tokens: Token[]): Token[] {
  const merged: Token[] = [];
  for (const t of tokens) {
    const tok: Token = isText(t) ? ["text", t[1].replace(/[ \t\n\r\f]+/g, " ")] : t;
    const last = merged[merged.length - 1];
    if (isText(tok) && last && isText(last)) last[1] = last[1] + tok[1];
    else merged.push(tok);
  }
  for (let i = 0; i < merged.length; i++) {
    const t = merged[i];
    if (!isText(t)) continue;
    const prev = merged[i - 1];
    const next = merged[i + 1];
    if (i === 0 || (prev && prev[0] === "br")) t[1] = t[1].replace(/^ /, "");
    if (i === merged.length - 1 || (next && next[0] === "br")) t[1] = t[1].replace(/ $/, "");
  }
  return merged.filter((t) => !(isText(t) && t[1].trim() === ""));
}

function checkboxOf(li: Element): HTMLInputElement | null {
  const direct = Array.from(li.children).find((c) => tagOf(c) === "input");
  if (direct) return direct as HTMLInputElement;
  const first = li.firstElementChild;
  if (first && tagOf(first) === "p") {
    const inP = Array.from(first.children).find((c) => tagOf(c) === "input");
    if (inP) return inP as HTMLInputElement;
  }
  return null;
}

function listBlock(el: Element): Token {
  const items = Array.from(el.children).filter((c) => tagOf(c) === "li");
  if (items.length > 0 && items.every((li) => checkboxOf(li)?.getAttribute("type") === "checkbox")) {
    return [
      "task",
      items.map((li) => {
        const box = checkboxOf(li)!;
        // A loose item wraps its words in a p: read through it.
        return [box.checked || box.hasAttribute("checked"), ...cleanInline(inlines(li))];
      }),
    ];
  }
  const blocksOfItems = items.map((li) => blocks(li));
  if (tagOf(el) === "ol") {
    const start = Number(el.getAttribute("start") ?? "1");
    return ["ol", Number.isFinite(start) ? start : 1, blocksOfItems];
  }
  return ["ul", blocksOfItems];
}

function cells(row: Element): Token[][] {
  return Array.from(row.children)
    .filter((c) => tagOf(c) === "th" || tagOf(c) === "td")
    .map((c) => cleanInline(inlines(c)));
}

function tableBlock(el: Element): Token {
  const rows = Array.from(el.querySelectorAll("tr"));
  const head = rows.find((r) => r.parentElement && tagOf(r.parentElement) === "thead");
  const body = rows.filter((r) => r !== head);
  return ["table", head ? cells(head) : [], body.map(cells)];
}

function codeBlock(pre: Element): Token {
  const code = pre.querySelector("code");
  const lang = /(?:^|\s)language-(\S+)/.exec(code?.getAttribute("class") ?? "")?.[1] ?? null;
  const text = (code ?? pre).textContent ?? "";
  return ["code", lang, text.endsWith("\n") ? text.slice(0, -1) : text];
}

function blockOf(el: Element): Token[] {
  const tag = tagOf(el);
  if (tag === "div") return blocks(el);
  if (tag === "p") {
    const kids = cleanInline(inlines(el));
    return kids.length ? [["p", ...kids]] : [];
  }
  if (/^h[1-6]$/.test(tag)) return [["h", Number(tag[1]), ...cleanInline(inlines(el))]];
  if (tag === "ul" || tag === "ol") return [listBlock(el)];
  if (tag === "blockquote") return [["quote", blocks(el)]];
  if (tag === "pre") return [codeBlock(el)];
  if (tag === "table") return [tableBlock(el)];
  if (tag === "hr") return [["hr"]];
  return [];
}

function isBlockElement(node: Node): node is Element {
  return node.nodeType === 1 && BLOCK_TAGS.has(tagOf(node as Element));
}

/** The blocks under `root`: block elements in order, and each run of inline
 *  content between them as one "p". */
export function blocks(root: Element): Token[] {
  const out: Token[] = [];
  let run: Token[] = [];
  const flush = (): void => {
    const kids = cleanInline(run);
    if (kids.length) out.push(["p", ...kids]);
    run = [];
  };
  for (const child of Array.from(root.childNodes)) {
    if (child.nodeType === 1 && SKIP_TAGS.has(tagOf(child as Element))) continue;
    if (isBlockElement(child)) {
      flush();
      out.push(...blockOf(child));
    } else {
      run.push(...inlineOf(child));
    }
  }
  flush();
  return out;
}

/** A bubble's message as the corpus's blocks: a reply's quote strip
 *  (`data-thread-reply-quote`) as a "reply" block around the body's blocks,
 *  else the body's blocks. */
export function bubbleBlocks(bubble: Element): Token[] {
  const body = bubble.querySelector(".chat-markdown");
  const inner = body ? blocks(body) : [];
  const strip = bubble.querySelector("[data-thread-reply-quote]");
  if (!strip) return inner;
  const seq = numberOrNull(strip.getAttribute("data-reply-seq"));
  const who = strip.querySelector("[data-reply-quote-who]")?.textContent ?? "";
  const part = / \(part\): $/.test(who);
  const from = who.replace(part ? / \(part\): $/ : /: $/, "");
  return [
    [
      "reply",
      { n: seq && seq > 0 ? seq : null, part, from, firstLine: strip.querySelector("[data-reply-quote-text]")?.getAttribute("data-reply-quote-line") ?? "" },
      inner,
    ],
  ];
}
