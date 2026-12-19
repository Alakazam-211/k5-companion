// A folded run of K2 notices (noticeGroups.ts decides which): one row in
// the notice look that opens to show its members (K2 Design,
// thread-notice-groups, rule 8 for the phone).
//
//   - Full width, today's notice look: "K2 · system" between hairline
//     rules, the words 15px in the secondary colour. The count is weight
//     500 in the primary colour, the names bold, and neither a name nor
//     "and N more" breaks inside. At most two balanced lines.
//   - The head (the desktop's, 0.47.7): the chip on the left, a hairline,
//     then when they happened, oldest to newest ("9:10 – 10:45 AM"), a
//     chevron and Show / Hide. A long time wraps before the range; it never
//     pushes Show off.
//   - One button (at least 44pt): aria-expanded, aria-controls (the
//     members' group, with the same label). No hold menu: Copy and Save to
//     stash stay on the members.
//   - Open: the members, drawn as today's rows, indented 14px behind a 1px
//     guide rule.
//   - Unread members: the 6px accent dot on the count.

import { memo, type ReactNode } from "react";
import { systemNoticeLabel } from "./systemNotice";
import { useZenScope } from "./zenScope";
import { productNameOf } from "../lib/serverBrand";
import { NOTICE_TIME_CLASS, NOTICE_TIME_STYLE, NoticeChip, SYSTEM_NOTICE_TONE } from "./ThreadSystemNotice";
import { spanText, type SystemSpan } from "./systemWhen";
import { groupAriaLabel, type GroupWords } from "./noticeGroups";
import { zenTextPx } from "./zenFont";

/** Apple's smallest hit area. */
const HIT_PX = 44;
/** The members' indent past the guide rule. */
export const GROUP_INDENT_PX = 14;

function Chevron({ open }: { open: boolean }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={12}
      height={12}
      fill="none"
      stroke="currentColor"
      strokeWidth={2.25}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="zen-notice-group-chev"
      style={{ flex: "0 0 auto", transform: open ? "rotate(180deg)" : undefined }}
    >
      <path d="m6 9 6 6 6-6" />
    </svg>
  );
}

export const ThreadNoticeGroup = memo(function ThreadNoticeGroup({
  groupId,
  words,
  span,
  open,
  unread,
  onToggle,
  children,
}: {
  /** The first member's row key: stable while the group grows. */
  groupId: string;
  words: GroupWords;
  /** When its notices happened, oldest to newest; null when not known. */
  span: SystemSpan | null;
  open: boolean;
  /** It holds unread notices: the dot on the count. */
  unread: boolean;
  onToggle: (groupId: string) => void;
  /** The member rows (drawn only while open). */
  children?: ReactNode;
}) {
  const tone = SYSTEM_NOTICE_TONE.info;
  const label = systemNoticeLabel(productNameOf(useZenScope()));
  const kids = `notice-group-${groupId}`;
  return (
    <>
      <button
        type="button"
        data-testid="thread-notice-group"
        aria-expanded={open}
        aria-controls={kids}
        aria-label={groupAriaLabel(words, open, unread, spanText(span, " to "))}
        onClick={() => onToggle(groupId)}
        className="zen-notice-group flex flex-col items-center text-center w-full min-w-0 rounded-box"
        style={{
          minHeight: HIT_PX,
          gap: 6,
          padding: "4px 8px 6px",
          color: "var(--color-text-secondary)",
        }}
      >
        <span className="flex items-center w-full min-w-0" style={{ gap: 8 }} aria-hidden="true">
          <span className="flex shrink-0">
            <NoticeChip label={label} kind="info" />
          </span>
          <span className="flex-1 min-w-2 h-px" style={{ background: tone.rule }} />
          <span
            className={`${NOTICE_TIME_CLASS} inline-flex items-center min-w-0`}
            style={{ ...NOTICE_TIME_STYLE, gap: 8 }}
            data-testid="thread-notice-group-meta"
          >
            {span ? (
              <span className="min-w-0 text-right" data-testid="thread-notice-group-time">
                {span.day ? `${span.day} ` : null}
                <span className="inline-block">
                  <span className="whitespace-nowrap">{span.to ? `${span.from} –` : span.from}</span>
                  {span.to ? " " : null}
                  {span.to ? <span className="whitespace-nowrap">{span.to}</span> : null}
                </span>
              </span>
            ) : null}
            <span className="inline-flex items-center shrink-0 whitespace-nowrap" style={{ gap: 3 }}>
              <Chevron open={open} />
              <span data-testid="thread-notice-group-verb">{open ? "Hide" : "Show"}</span>
            </span>
          </span>
        </span>
        <span
          className="zen-notice-group-words max-w-full min-w-0 px-1"
          aria-hidden="true"
          data-testid="thread-notice-group-words"
          style={{ fontSize: zenTextPx(15), lineHeight: 1.4 }}
        >
          {unread ? (
            <span
              data-testid="thread-notice-group-unread"
              className="inline-block rounded-circle align-middle"
              style={{ width: 6, height: 6, margin: "0 6px 2px 0", background: "var(--color-accent)" }}
            />
          ) : null}
          <span style={{ fontWeight: 500, color: "var(--color-text-primary)" }} data-testid="thread-notice-group-count">
            {words.count}
          </span>
          {words.by ? ` by ${words.by}` : null}
          {words.names.length ? ": " : null}
          {words.names.map((name, i) => (
            <span key={`${i}-${name}`}>
              {i === 0 ? null : i === words.names.length - 1 && !words.more ? " and " : ", "}
              <strong className="whitespace-nowrap">{name}</strong>
            </span>
          ))}
          {words.more ? <span className="whitespace-nowrap"> and {words.more} more</span> : null}
        </span>
      </button>
      <div
        id={kids}
        role="group"
        aria-label={words.label}
        hidden={!open}
        data-testid="thread-notice-group-members"
        className="flex-col min-w-0"
        style={{
          display: open ? "flex" : "none",
          marginTop: open ? 6 : 0,
          marginBottom: open ? 2 : 0,
          paddingLeft: GROUP_INDENT_PX,
          borderLeft: "1px solid var(--color-border)",
        }}
      >
        {open ? children : null}
      </div>
    </>
  );
});
