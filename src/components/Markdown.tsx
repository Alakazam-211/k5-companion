import { useMemo, type MouseEvent, type ReactNode } from "react";
import ReactMarkdown, { type Options } from "react-markdown";
import { openExternal } from "../lib/openExternal";
import {
  classifyHref,
  fileRefFromHref,
  looksLikeFileRef,
} from "../zen/chatLinks";

// Desktop `@/components/Markdown/Markdown`: strip javascript/data/vbscript.
// http(s)/mailto/tel open in the system browser (native on iOS). A file
// path mention calls onFileLink so the overlay can open it in the file stage.
// Every body it draws (chats, tickets, the file viewer) also gets the
// desktop's two list steps: task boxes drawn as the app's own box
// (`markTaskBoxes`), and each numbered list sized to its own widest number
// (`sizeOrderedLists`). The rules that read them are in styles/index.css.

export function safeUrlTransform(url: string): string {
  const lower = url.trim().toLowerCase();
  if (
    lower.startsWith("javascript:") ||
    lower.startsWith("data:") ||
    lower.startsWith("vbscript:")
  ) {
    return "";
  }
  return url;
}

function MarkdownLink({
  href,
  children,
  onFileLink,
}: {
  href?: string;
  children?: ReactNode;
  onFileLink?: (ref: string) => void;
}) {
  const kind = classifyHref(href);
  const onClick = (e: MouseEvent<HTMLAnchorElement>) => {
    if (!href || kind === "none") return;
    e.preventDefault();
    e.stopPropagation();
    if (kind === "web") void openExternal(href);
    else if (kind === "file") onFileLink?.(fileRefFromHref(href));
  };
  if (kind === "none") {
    return <span>{children}</span>;
  }
  return (
    <a
      href={href}
      onClick={onClick}
      rel="noopener noreferrer"
      data-testid={kind === "web" ? "chat-web-link" : "chat-file-link"}
    >
      {children}
    </a>
  );
}

function MarkdownCode({
  className,
  children,
  onFileLink,
}: {
  className?: string;
  children?: ReactNode;
  onFileLink?: (ref: string) => void;
}) {
  const text = String(children ?? "");
  const inlineFile =
    !className && looksLikeFileRef(text) && typeof onFileLink === "function";
  if (inlineFile) {
    return (
      <button
        type="button"
        className="chat-file-ref"
        data-testid="chat-file-ref"
        onClick={() => onFileLink(text.trim())}
      >
        {children}
      </button>
    );
  }
  return <code className={className}>{children}</code>;
}

/** The bit of a hast node these steps read and write. */
interface HastNode {
  type?: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
}

/** The class a markdown task box (`- [x]`) wears; index.css draws it. */
export const TASK_BOX_CLASS = "k2-task-box";

/** A rehype step that marks every task box (GFM's `<input type=checkbox>`)
 *  with TASK_BOX_CLASS and `data-k2-task`, so index.css draws it as the
 *  app's own box (filled like the primary button when checked) instead of
 *  the system's box in the system accent. It stays disabled: nothing here
 *  can change the text it came from. The space GFM puts after the box goes
 *  (the box's own margin is the gap), so an item's words start exactly
 *  where its wrapped lines do, in any font. */
export function markTaskBoxes(): (tree: HastNode) => void {
  const walk = (node: HastNode): void => {
    const kids = node.children ?? [];
    kids.forEach((child, i) => {
      const p = child.properties;
      if (child.type === "element" && child.tagName === "input" && p && p.type === "checkbox") {
        const own = Array.isArray(p.className) ? (p.className as unknown[]) : [];
        p.className = [...own.filter((c) => c !== TASK_BOX_CLASS), TASK_BOX_CLASS];
        p.dataK2Task = "";
        p.disabled = true;
        const next = kids[i + 1];
        if (next?.type === "text" && typeof next.value === "string") next.value = next.value.replace(/^[ \t]+/, "");
      }
      walk(child);
    });
  };
  return walk;
}

/** The widest number an ordered list shows, in characters (a minus sign
 *  counts as one): its start, or its last item, `start + count - 1` (going
 *  down when `reversed`). 1-9: 1, 8-11: 2, 98-101: 3. */
export function orderedListDigits(start: number, count: number, reversed = false): number {
  const first = Number.isFinite(start) ? Math.trunc(start) : 1;
  const n = Math.max(count, 1);
  const last = reversed ? first - (n - 1) : first + (n - 1);
  return Math.max(String(first).length, String(last).length);
}

/** A rehype step that writes each numbered list's widest number as
 *  `--md-ol-digits` on it, which index.css turns into the list's left room:
 *  exactly what its own markers need. A fixed room clipped "10." (the
 *  bubble cuts its sides) or left 1-3 far in. A nested list counts only its
 *  own items. */
export function sizeOrderedLists(): (tree: HastNode) => void {
  const walk = (node: HastNode): void => {
    if (node.type === "element" && node.tagName === "ol") {
      const p = (node.properties ??= {});
      const start = typeof p.start === "number" ? p.start : Number(p.start ?? 1);
      const items = (node.children ?? []).filter((c) => c.type === "element" && c.tagName === "li").length;
      const reversed = p.reversed === true || p.reversed === "";
      const own = typeof p.style === "string" && p.style.trim() ? `${p.style.trim().replace(/;$/, "")}; ` : "";
      p.style = `${own}--md-ol-digits: ${orderedListDigits(start, items, reversed)}`;
    }
    for (const child of node.children ?? []) walk(child);
  };
  return walk;
}

/** Run after the caller's own steps (which may add or move nodes). */
const LIST_STEPS = [markTaskBoxes, sizeOrderedLists] as const;

export default function Markdown({
  onFileLink,
  components,
  rehypePlugins,
  ...props
}: Options & { onFileLink?: (ref: string) => void }) {
  // Kept while the caller's list is the same array, so a re-render does
  // not hand ReactMarkdown a new plugin list.
  const steps = useMemo<Options["rehypePlugins"]>(() => [...(rehypePlugins ?? []), ...LIST_STEPS], [rehypePlugins]);
  return (
    <ReactMarkdown
      urlTransform={safeUrlTransform}
      rehypePlugins={steps}
      components={{
        a: (p) => (
          <MarkdownLink href={p.href} onFileLink={onFileLink}>
            {p.children}
          </MarkdownLink>
        ),
        code: (p) => (
          <MarkdownCode className={p.className} onFileLink={onFileLink}>
            {p.children}
          </MarkdownCode>
        ),
        ...components,
      }}
      {...props}
    />
  );
}
