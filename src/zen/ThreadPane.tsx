import {
  memo,
  useCallback,
  useMemo,
  useEffect,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from "react";
import { PillCurve } from "./PillCurve";
import { SENDING_OPACITY, useDeliverBrighten } from "../kit/mobileChat/useDeliverBrighten";
import { WorkspaceAvatar } from "./WorkspaceAvatar";
import { chatRuns, pictureRows, receiptFor, receiptRow } from "./chatReceipt";
import {
  FEATURE_THREAD_DELIVERY_STATE,
  deliveryLines,
  resendPlan,
  resendTaken,
  useDeliveryThread,
  useResentLanded,
  useResentStore,
  type DeliveryLine,
} from "./deliveryState";
import { DeliveryAnnouncer, DeliveryStatus } from "./DeliveryStatus";
import {
  clearThreadSearchPaint,
  currentMatchIndex,
  findThreadMatches,
  markdownSearchText,
  messageBodies,
  paintThreadSearch,
  searchableQuery,
  searchRanges,
} from "./threadSearch";
import { useThreadSearch, type ThreadSearchMatch } from "./threadSearchStore";
import { otherSenderCount, senderLabel, senderPicture, THREAD_PICTURE_GAP, THREAD_PICTURE_PX, useThreadPicturesOn, type SenderPicture } from "./threadPictures";
import { getThread, getThreadActivity } from "../api/client";
import { ChatMessageBody } from "../components/ChatMessage";
import { asErrorText } from "../lib/apiError";
import { copyPlainText } from "../lib/clipboard";
import {
  MAX_UPLOAD_BYTES,
  attachmentSendBody,
  workspaceRelative,
  uploadDirOf,
  uploadFilename,
  workspaceHandleOf,
} from "./composerAttach";
import { loadGroupPoc, type GroupPoc } from "./groupPoc";
import {
  GlassComposer,
  composerBlockHeight,
  composerPlaceholder,
  type GlassComposerProps,
} from "./GlassComposer";
import { useViewportPadRef, type ViewportMotion } from "../lib/useViewportHeight";
import { useKeyboardFlip } from "../kit/mobileChat/useKeyboardFlip";
import {
  COMPOSER_FOCUSED_ATTR,
  easeGapShift,
  useComposerFocusGap,
} from "../kit/mobileChat/useComposerFocusGap";
import { CHAT_CONTENT_CLASS, useScrollRoom } from "../kit/mobileChat/useScrollRoom";
import { useKeyboardDrag } from "../kit/mobileChat/useKeyboardDrag";
import { useTapToDismiss } from "../kit/mobileChat/useTapToDismiss";
import { FOOTER_BLUR_FADE_PX, ZenFooterBlur } from "./ZenHeaderBlur";
import { StubMark } from "./StubMark";
import {
  DELETED_TEXT,
  answeredCardLine,
  cardAuthorLabel,
  cardFallback,
  cardOpen,
  closedCardLine,
  daemonClosedCard,
  mountainTime,
  timeLookKey,
  type StashOffer,
  type ThreadMessage,
} from "./threadModel";
import { CardDismiss } from "./CardDismiss";
import { CardFallback, SecretCard } from "./SecretCard";
import { ThreadSystemNoticeRow, type NoticeTerminal } from "./ThreadSystemNotice";
import { FEATURE_THREAD_SYSTEM_NOTICE, drawnNotice, type SystemNotice } from "./systemNotice";
import { ThreadNoticeGroup } from "./ThreadNoticeGroup";
import { LineWithWhen } from "./CardWhen";
import { systemSpan, type SystemSpan } from "./systemWhen";
import { usePhoneClock24 } from "./TimeText";
import {
  foldNotices,
  groupSpans,
  groupWords,
  snapPast,
  snapRange,
  type GroupSpan,
  type GroupWords,
} from "./noticeGroups";
import { BookmarkPlusIcon, ReplyIcon } from "./icons";
import { formatThreadReply, parseThreadReply, replyFields, type ThreadReplyTarget } from "./threadReply";
import { ThreadMessageBody, ThreadReplyJumpContext } from "./ThreadMessageBody";
import { FileLinkProvider, scopeFileLinkTransport, type FileLinkOpen } from "../components/chat/fileLinks";
import { ThreadRefProvider, type ThreadRefProbe } from "../components/chat/threadRefs";
import { MESSAGE_HOLD_ATTR, useMessageHold, useMessageSelection } from "./stash/useMessageHold";
import { StashButton } from "./stash/StashButton";
import { StashSheet } from "./stash/StashSheet";
import { useStashSaver, type StashSaveOutcome } from "./stash/useStashSaver";
import { stashDeviceNames, useStashStore } from "./stash/stashStore";
import { insertBelow, liveStash, missingFilesNote, type StashSource } from "./stash/stashModel";
import { AgentMenu, type AgentMenuEntry } from "./AgentMenu";
import {
  captureTopMessage,
  nearNewest,
  restoreTopMessage,
  stickToNewest,
  type MessageAnchor,
} from "./threadScroll";
import { connectOverlayEvents, type OverlayLiveHandle } from "./overlayEvents";
import { connectHubViewing, FEATURE_HUB_VIEWING } from "./hubViewing";
import { onSharedActivity, sharedAgentGone, sharedLastReadOk, sharedPushSupported, sharedPostAt, sharedPostWaitCode, sharedReadAt } from "../api/shared";
import { sharedCounter, sharedPreSendNotice, sharedTurn, startSharedPoller, useVoiceChatScope } from "./sharedChat";
import { useNotifyPrefsStore } from "../stores/notifyPrefs";
import {
  applyActivityCatchUp,
  applyActivityFrame,
  createCatchUpGate,
  isActivityFrame,
  isActivityResetFrame,
  isThreadFrame,
  type ThreadTurn,
} from "./threadTurn";
import { notePost } from "./promptWait";
import { doubtedWait, newerEvidence, newestPostAt, settledTurn, turnNeedsYou, useNeedsYouWatch } from "./needsYouWatch";
import { otherSession, rowEvidence } from "./agentActivity";
import { isOverlayExtraAddr } from "./overlayExtras";
import { ThreadWorkingStrip } from "./ThreadWorkingStrip";
import { isSendableAddr } from "./sendGate";
import { sourceWord, useZenStore, type LoadEarlierResult } from "./zenStore";
import { isSessionUnavailable, sessionUnavailableText } from "./sessionReturn";
import { productNameOf } from "../lib/serverBrand";
import { zenTextPx } from "./zenFont";
import { useZenScope, zenScope } from "./zenScope";
import { projectChatPagingSupported, type ServerScope } from "../api/scope";
import { useThreadFocusSeq } from "./threadFocus";
import { recentSentKey, useRecentFirstStore } from "./recentFirst";
import { useJumpOnSendStore } from "./jumpOnSend";
import { composerDraftKey, composerDraftOf, useComposerDrafts } from "./composerDrafts";
import {
  landedRowKeys,
  outgoingBubble,
  sendInFlight,
  threadRoomKey,
  visibleOutgoing,
  type OutgoingMessage,
} from "./outbox";
import {
  flySourceOfField,
  fontPxOf,
  prefersReducedMotion,
  rectOf,
  runSendFly,
  type FlyMotion,
  type FlySource,
} from "../kit/mobileChat/sendFly";
import {
  ARRIVAL_RECENT_MS,
  REPLY_FOLD_MS,
  arrivedRows,
  createListGlider,
  drawerMotion,
  fadeInRows,
  incomingMotion,
  type ListGlider,
} from "../kit/mobileChat/listGlide";
import { queueSend, requeueIfUnreachable, shouldQueueSend, useQueuedSendFlush } from "./sendQueue";
import "../kit/mobileChat/sendFly.css";
import "./chatBubbles.css";
import { newestSeenSeq, type RowRef } from "./unread";
import { useRowEntry, useUnreadStore } from "./unreadStore";
import { useMarkReadWhileViewing, useMarkSharedReadWhileViewing } from "./unreadRead";
import { MessageFiles, patchThreadFileState, useThreadFilesOn } from "./ThreadFiles";
import { JumpPill, jumpPillPlace, jumpPillRide, type JumpPillRide, type JumpPillWords } from "./JumpPill";
import { ThreadReplyBar } from "./ThreadReplyBar";
import { PermissionCard } from "./PermissionCard";
import type { PermissionCardModel } from "./permissionCardModel";
import { CARD_HIT_MIN, readOnlyCard, type CardTiers } from "./cardTiers";
import { CannotAnswerLine, CardStubCard, CardTierHeader } from "./CardTierMarks";
import type { ApprovalCardModel } from "./approvals";
import { ApprovalCard } from "./ApprovalCard";
import { ThreadImagesContext, type ThreadImagesSource } from "./ThreadImages";
import {
  ComposerLinkPreview,
  LinkPreviewCard,
  LinkPreviewChip,
  ThreadLinkPreviewContext,
  type ThreadLinkPreviewSource,
} from "./LinkPreviewCard";
import { fetchLinkPreview } from "../api/linkPreview";
import { FEATURE_LINK_PREVIEW, firstHttpUrl, sendIntent, type ComposerPreview } from "../api/linkPreviewPure";
import { FEATURE_THREAD_IMAGES, attachmentOpenable, isImageAttachment } from "../api/threadAttachmentPure";
import { AttachmentSheet, type OpenAttachment } from "./AttachmentSheet";
import { useOnExternalOpen } from "./externalOpen";
import { AttachChips } from "./AttachChips";
import { addAttachments, agentAttachUpload, uploadAttachments, type AttachLimits } from "./attachFlow";
import { createFoldHost, FoldContext, MessageFold, type FoldHost } from "./MessageFold";
import { sameMessage } from "./threadCacheMerge";
import { HomeChatTyping } from "./homeChat/HomeChatTyping";
import {
  FEATURE_THREAD_TYPING,
  isTypingFrame,
  parseThreadTypingFrame,
  threadPostAuthor,
  threadTypingLine,
  threadTypingTick,
  typingFrameForThread,
  useThreadTyping,
} from "./threadTyping";
import type { TypingSent } from "../api/homeChatHelpers";
import {
  OLDER_COOLDOWN_MS,
  OLDER_PREFETCH_SCREENS,
  WINDOW_IDLE_MS,
  WINDOW_KEEP_SCREENS,
  WINDOW_MAX_ROWS,
  WINDOW_RESPAWN_SCREENS,
  WINDOW_ROWS,
  WINDOW_SETTLE_SCREENS,
  WINDOW_TRIM_MIN,
  growWindow,
  measureRows,
  pinWindow,
  resolveWindow,
  spacerAbove,
  spacerBelow,
  windowAround,
  type ThreadWindow,
  type WindowRange,
} from "./threadWindow";
import type { ThreadAttachment } from "../api/threadAttachmentPure";

/** An agent's uploads: one request a file, 50 MB at most. */
const AGENT_ATTACH_LIMITS: AttachLimits = { maxBytes: MAX_UPLOAD_BYTES, maxLabel: "50 MB" };

/** No workspace folder to upload into (no usable path / no PoC yet). */
const ATTACH_UNAVAILABLE = "Files need this chat's workspace folder.";

export { COMPOSER_MAX_PX, composerHeight } from "./GlassComposer";

/** `.chat-markdown`'s 14px, scaled by Settings → Text Size. */
const BUBBLE_TEXT_PX = 14;
/** How long the "New message ↓" glide gets before a jump finishes it. */
export const NEW_BELOW_SETTLE_MS = 450;
/** The pill stays in the page this long after its tap, fading: WebKit on
 *  iOS checks the tapped node after the click, and a node removed inside
 *  its own click reads as a tap on nothing, which drops the keyboard
 *  (owner 2026-10-28, "Sent ↓"). */
export const PILL_LEAVE_MS = 160;

/** The dock's press guard: anything but a text field keeps focus where it
 *  is (the composer's field, so the iOS keyboard stays up). */
function keepComposerFocus(e: { target: EventTarget | null; preventDefault: () => void }) {
  const t = e.target;
  if (t instanceof Element && t.closest("textarea, input, select, [contenteditable=''], [contenteditable=true]")) return;
  e.preventDefault();
}
/** Progressive first paint: a chat that opens with more than this many
 *  messages draws its newest `PROGRESSIVE_FIRST` first and the rest on the
 *  next idle frame (prepended above, the view pinned to the bottom). */
export const PROGRESSIVE_MIN = 30;
export const PROGRESSIVE_FIRST = 15;
/** Height (px) of the top slot (older-page spinner / Retry). */
const OLDER_SLOT_PX = 32;

/** The open chat's server gives it older pages: an agent Thread always;
 *  a project chat only with `project-chat-paging-v1` (K2 0.46.2) — without
 *  it the window still grows from memory, but nothing is fetched. */
function pagesOlder(addr: string | null, groupId: string | null, scope: ServerScope): boolean {
  if ((groupId || "").trim()) return projectChatPagingSupported(scope);
  return !!addr;
}

/** The open Thread can fetch an older page from its server: one that
 *  pages (above), live, with more there, none in flight. */
function canPageOlder(s: ReturnType<typeof useZenStore.getState>): boolean {
  return (
    s.agentSource !== "stub" &&
    s.threadSource === "live" &&
    !s.threadHolding &&
    s.threadHasMore &&
    pagesOlder(s.threadAddr, s.threadGroupId, zenScope()) &&
    !s.threadLoadingEarlier
  );
}

/** Same message as far as a row draws it (the store may hand over a new
 *  object for an unchanged message: a re-read, a cache swap). */
function sameRowMessage(a: ThreadMessage, b: ThreadMessage): boolean {
  return a === b || sameMessage(a, b);
}

/** Props equal, `m` by content: a row re-renders only when it changed. */
function sameRowProps<P extends { m: ThreadMessage }>(a: P, b: P): boolean {
  for (const k in a) {
    if (k === "m") {
      if (!sameRowMessage(a.m, b.m)) return false;
    } else if (!Object.is(a[k], b[k])) return false;
  }
  for (const k in b) if (!(k in a)) return false;
  return true;
}

/** The markdown body's style for a text size: one object per size, so the
 *  memoized body is not re-rendered for a new-but-equal style. */
type BodyStyle = { color: string; fontSize: string };
const bodyStyles = new Map<string, BodyStyle>();
export function bubbleBodyStyle(): BodyStyle {
  const px = zenTextPx(BUBBLE_TEXT_PX);
  let st = bodyStyles.get(px);
  if (!st) {
    st = { color: "inherit", fontSize: px };
    bodyStyles.set(px, st);
  }
  return st;
}

/** No notice group open. */
const EMPTY_IDS: ReadonlySet<string> = new Set();

/** A window row's key: a notice group stands for its first member. */
function winKeyOf(r: HTMLElement): string | null {
  return r.getAttribute("data-win-key") ?? r.getAttribute("data-row-key");
}

/** No text selection or iOS callout: a hold is the message menu. */
const NO_SELECT: CSSProperties = { userSelect: "none", WebkitUserSelect: "none", WebkitTouchCallout: "none" };
/** A message's words inside it: selectable with the system's selection. */
const SELECTABLE: CSSProperties = { userSelect: "text", WebkitUserSelect: "text", WebkitTouchCallout: "default" };

/** A message with words, the agent's or the person's: the hold menu
 *  (Reply, Save to stash, Copy, Select Text; K2 0.46.7 parity). Not cards,
 *  secrets, files-only rows or sends still on their way. */
/** What the hold menu works on: Reply quotes it, Copy copies it, Save to
 *  stash keeps it (the desktop's `threadBubbleText` and menu text, K2
 *  0.46.13). A question card is its question (owner 2026-11-15: reply to
 *  cards too), a stash offer what it saves; a permission card draws its own
 *  headline and a secret is never quoted, so they have none. "" = no menu. */
export function messageMenuText(m: ThreadMessage, noticesOn = false): string {
  // A read-only card stub (cards=3) is a card: no menu.
  if (m.deleted || m.kind === "secret" || m.cardStub) return "";
  // K2's own notice: its words without the "K2: " lead.
  const notice = drawnNotice(m, noticesOn);
  if (notice) return notice.text;
  if (m.choice) return m.choice.permission ? "" : m.choice.prompt || m.text;
  if (m.stashOffer) return stashOfferText(m.stashOffer);
  return m.text;
}

export function messageHoldable(m: ThreadMessage, out: OutgoingMessage | null, noticesOn = false): boolean {
  return !out && Boolean(messageMenuText(m, noticesOn).trim());
}

/** What a `stash.offer` saves: exactly what its card shows. */
export function stashOfferText(o: StashOffer): string {
  return o.title ? `${o.title}\n\n${o.text}` : o.text;
}

/** Offer text taller than this many lines folds behind "Show all". */
const OFFER_LINES = 8;

/** K2 0.46.7 `stash.offer`: an agent offers a prompt; Save to stash keeps
 *  it on this device (nothing goes back to the server). Plain text, not
 *  Markdown: what you see is exactly what is saved (no hidden HTML or
 *  link targets carried into another chat). One tap, one save. */
function StashOfferCard({
  m,
  offer,
  onSave,
}: {
  m: ThreadMessage;
  offer: StashOffer;
  onSave?: (m: ThreadMessage) => Promise<StashSaveOutcome>;
}) {
  const [state, setState] = useState<"idle" | "saving" | "saved">("idle");
  const [all, setAll] = useState(false);
  const long = offer.text.split("\n").length > OFFER_LINES || offer.text.length > OFFER_LINES * 60;
  return (
    <div data-testid="stash-offer">
      {offer.title ? <p className="font-semibold mb-1 break-words">{offer.title}</p> : null}
      <p
        data-testid="stash-offer-text"
        className="whitespace-pre-wrap"
        style={{
          overflowWrap: "anywhere",
          ...(long && !all
            ? { display: "-webkit-box", WebkitLineClamp: OFFER_LINES, WebkitBoxOrient: "vertical", overflow: "hidden" }
            : null),
        }}
      >
        {offer.text}
      </p>
      {long ? (
        <button type="button" className="mt-1 text-[13px] opacity-80 underline" onClick={() => setAll(!all)} data-testid="stash-offer-more">
          {all ? "Show less" : "Show all"}
        </button>
      ) : null}
      <button
        type="button"
        disabled={state !== "idle"}
        className="k2-edge mt-2 flex items-center gap-1.5 rounded-pill px-3 py-1.5 text-[15px] leading-none border disabled:opacity-80"
        style={{ ["--k2-edge" as string]: "var(--color-control-edge)", ["--k2-pill-h" as string]: "29px", borderColor: "var(--color-control-edge)", color: "var(--color-text-primary)" }}
        onClick={() => {
          if (!onSave || state !== "idle") return;
          setState("saving");
          void onSave(m).then((r) => setState(r === "saved" ? "saved" : "idle"));
        }}
        data-testid="stash-offer-save"
        data-state={state}
      >
        <BookmarkPlusIcon size={15} strokeWidth={2} />
        {state === "saved" ? "Saved to your stash" : state === "saving" ? "Saving…" : "Save to stash"}
      </button>
    </div>
  );
}

const Bubble = memo(function Bubble({
  m,
  canAnswer,
  answerHeld,
  answering,
  answerError,
  onAnswer,
  attachments,
  flying,
  fadeIn,
  breathe,
  tail,
  holdable,
  outlined,
  onStashOffer,
  foldKey,
  reveal,
  day,
}: {
  m: ThreadMessage;
  canAnswer: boolean;
  /** A cached copy not yet confirmed: options look as usual but wait for
   *  the server's copy (the card may already be answered). */
  answerHeld?: boolean;
  answering: boolean;
  answerError: string | null;
  onAnswer: (id: string, option: string) => void;
  /** An outgoing bubble's files (uploads may still be running). */
  attachments?: readonly File[];
  /** Laid out but hidden while its send animation flies in. */
  flying?: boolean;
  /** Reduced motion: just fade in. */
  fadeIn?: boolean;
  /** Sending (landed, not yet delivered): a gentle opacity breathe. */
  breathe?: boolean;
  /** The last bubble of its run: an iMessage tail (chatBubbles.css). */
  tail?: "mine" | "theirs" | null;
  /** A message with words: a press on its text selects it (with Reply /
   *  Copy / Save to stash for the selection, useMessageSelection); a press
   *  anywhere else on the bubble holds for the menu (useMessageHold). */
  holdable?: boolean;
  /** Picked (its menu, a selection) or opened from a notification: a blue
   *  ring that follows the bubble's shape, tail included (zen-outlined). */
  outlined?: boolean;
  /** A `stash.offer` card's Save to stash. */
  onStashOffer?: (m: ThreadMessage) => Promise<StashSaveOutcome>;
  /** Its row key: a long message's "See more" state (MessageFold). */
  foldKey: string;
  /** Landed on (a push tap's highlight): a folded message opens. */
  reveal?: boolean;
  /** `timeLookKey`: changes when the day turns, so a card's time follows. */
  day: string;
}) {
  const secret = m.kind === "secret";
  const choice = secret ? null : m.choice;
  // A card this app can't draw, or a message that would draw nothing:
  // the "open it in the K2 desktop app" card (never a silent blank).
  const fallback = cardFallback(m);
  const answered =
    choice != null && choice.answer != null && String(choice.answer) !== "";
  // K2 0.46.11: a card a person dismissed or its agent withdrew (or one
  // that expired) reads closed: dimmed, with who and why under a hairline.
  const waiting = cardOpen(choice);
  const closedAs = choice && choice.status === "voided" ? choice.closedAs ?? null : null;
  const expired = !!choice && !answered && choice.status === "expired";
  // K2 0.46.19/20 card tiers (`cards=3`): K2 says this person can't answer
  // it (read-only, one muted line why). Nothing on a `cards=2` doc.
  const readOnly = readOnlyCard(m.tiers);
  // A permission card and a stub draw their own marks; a plain choice or
  // a secret card gets them here.
  const tierMarks = !m.cardStub && !choice?.permission && (!!m.secret || !!choice) ? m.tiers ?? null : null;
  const username = useZenScope().username();
  const bubbleRef = useRef<HTMLDivElement>(null);
  const breathing = Boolean(breathe && m.pending && !flying && !fadeIn);
  useDeliverBrighten(bubbleRef, Boolean(m.pending), breathing, Boolean(flying));
  return (
    <div
      ref={bubbleRef}
      // Not overflow-hidden itself (the tail sits outside its box): the
      // content clips inside.
      className={`k2-bubble relative px-3 py-2 leading-snug break-words min-w-0 max-w-full${tail ? " zen-tail" : ""}${fadeIn ? " zen-bubble-fade" : breathing ? " zen-bubble-breathe" : ""}${outlined ? " zen-outlined" : ""}`}
      data-testid="thread-bubble"
      data-mine={m.mine ? "" : undefined}
      data-fly-target={flying ? "true" : undefined}
      data-tail={tail || undefined}
      {...{ [MESSAGE_HOLD_ATTR]: holdable ? m.id : undefined }}
      aria-haspopup={holdable ? "menu" : undefined}
      aria-description={holdable ? "Hold the bubble for Reply, Save to stash and Copy; hold the words to select them" : undefined}
      data-radius="bubble"
      style={{
        visibility: flying ? "hidden" : undefined,
        ...(holdable ? NO_SELECT : null),
        // Settings → Text Size; the markdown body below scales the same way.
        fontSize: zenTextPx(17),
        borderRadius: "var(--radius-bubble)",
        // Yours: the accent fill (desktop's --zen-bubble-me); theirs: the
        // agent bubble. The words inside inherit this colour.
        background: m.mine ? "var(--color-accent-fill)" : "var(--color-bubble-agent)",
        ["--k2-bubble" as string]: m.mine ? "var(--color-accent-fill)" : "var(--color-bubble-agent)",
        color: m.mine ? "var(--color-on-accent)" : "var(--color-text-primary)",
        // Sending: dimmed. Delivered: it only brightens, gradually
        // (useDeliverBrighten); nothing moves.
        opacity: m.pending ? SENDING_OPACITY : 1,
      }}
    >
      <div
        className="min-w-0 max-w-full overflow-hidden"
        data-bubble-body=""
        // The words select (iOS's own selection); the bubble around them
        // holds. A card's words too (the list around them never selects).
        style={SELECTABLE}
      >
      {tierMarks ? <CardTierHeader tiers={tierMarks} className="mb-1.5" /> : null}
      {m.secret ? (
        <SecretCard m={{ ...m, secret: m.secret }} canAnswer={canAnswer && !answerHeld} />
      ) : choice?.permission ? (
        <ThreadPermissionCard card={choice.permission} id={m.id} enabled={canAnswer && !answerHeld} tiers={m.tiers ?? null} day={day} />
      ) : choice ? (
        <div>
          {choice.prompt ? (
            <div style={closedAs ? { opacity: 0.55 } : undefined} data-card-closed={closedAs ?? undefined}>
              <ChatMessageBody
                text={choice.prompt}
                className="!p-0"
                style={bubbleBodyStyle()}
              />
            </div>
          ) : null}
          {choice.options.length ? (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {choice.options.map((o) => {
                const picked = answered && choice.answer === o;
                const open = canAnswer && waiting && !answering && !readOnly && Boolean(m.id);
                const tappable = open && !answerHeld;
                return (
                  <button
                    key={o}
                    type="button"
                    disabled={!tappable}
                    aria-pressed={picked}
                    onClick={() => onAnswer(m.id, o)}
                    className="k2-pill-fit rounded-pill px-3 py-1.5 text-[15px] leading-none border"
                    style={{
                      // 44pt hit area (Apple HIG).
                      minHeight: CARD_HIT_MIN,
                      minWidth: CARD_HIT_MIN,
                      ["--k2-edge" as string]: picked ? "var(--color-text-primary)" : "var(--color-control-edge)",
                      borderColor: picked ? "var(--color-text-primary)" : "var(--color-control-edge)",
                      background: picked ? "var(--color-text-primary)" : "transparent",
                      ["--k2-fill" as string]: picked ? "var(--color-text-primary)" : "transparent",
                      color: picked ? "var(--color-bg-surface)" : "var(--color-text-primary)",
                      opacity: open || picked ? 1 : 0.55,
                    }}
                  >
                    <PillCurve />
                    {o}
                  </button>
                );
              })}
            </div>
          ) : null}
          {answered ? (
            // An action card says what the answer did (K2 0.46.3).
            <p className="mt-1 text-[12px] opacity-80" data-testid="choice-result">
              <LineWithWhen
                words={choice.resultMessage || answeredCardLine(cardAuthorLabel(choice.closedBy, username))}
                at={choice.settledAt}
              />
            </p>
          ) : closedAs ? (
            <p
              className="mt-2 pt-1.5 text-[12px] leading-snug"
              style={{ color: "var(--color-text-secondary)", borderTop: "0.5px solid var(--color-border-strong)" }}
              data-testid="choice-closed"
            >
              <LineWithWhen
                words={closedCardLine(closedAs, cardAuthorLabel(choice.closedBy, username), m.from, choice.closeReason)}
                at={choice.settledAt}
              />
            </p>
          ) : expired ? (
            <p className="mt-1 text-[12px] opacity-80" data-testid="choice-expired">
              <LineWithWhen words="Expired." at={choice.settledAt} />
            </p>
          ) : answerError ? (
            <p className="mt-1 text-[12px] opacity-80" role="alert" data-testid="choice-error">
              {answerError}
            </p>
          ) : answering ? (
            <p className="mt-1 text-[12px] opacity-80">Sending…</p>
          ) : null}
          {waiting && canAnswer && !answerHeld && !answering && !readOnly && m.id ? <CardDismiss id={m.id} /> : null}
        </div>
      ) : m.cardStub ? (
        // K2 0.46.19/20: an admin card as a non-admin sees it. Read-only.
        <CardStubCard stub={m.cardStub} />
      ) : m.approval ? (
        <ThreadApprovalCard card={m.approval} />
      ) : m.stashOffer && !m.mine ? (
        <StashOfferCard m={m} offer={m.stashOffer} onSave={onStashOffer} />
      ) : (
        <>
          {m.text.trim() ? (
            // Taller than 12 lines: folded behind "See more". Copy, Reply and
            // Save to stash take m.text, never the folded view.
            // A reply's quote strip stays above the fold.
            <ThreadMessageBody
              text={m.text}
              replyTo={m.replyTo}
              partial={m.partial}
              style={bubbleBodyStyle()}
              wrapBody={(body) => (
                <MessageFold foldKey={foldKey} fontSize={bubbleBodyStyle().fontSize} reveal={reveal}>
                  {body}
                </MessageFold>
              )}
            />
          ) : null}
          {attachments?.length ? (
            <div
              className={`flex flex-col gap-0.5 ${m.text.trim() ? "mt-1" : ""}`}
              data-testid="bubble-attachments"
            >
              {attachments.map((f, i) => (
                <span
                  key={`${uploadFilename(f)}-${i}`}
                  className="text-[13px] opacity-90 truncate"
                  data-testid="bubble-attachment"
                >
                  {uploadFilename(f)}
                </span>
              ))}
            </div>
          ) : null}
          {m.linkPreview ? (
            // K2 `link-preview-v1`: drawn only where the room's server
            // lists it (LinkPreviewCard's context). This phone's own send
            // has no doc id yet: no picture read for it.
            <LinkPreviewCard
              preview={m.linkPreview}
              messageId={m.pending || m.failed || m.provisional ? null : m.id || null}
            />
          ) : null}
        </>
      )}
      {tierMarks ? <CannotAnswerLine tiers={tierMarks} className="mt-1.5" /> : null}
      {fallback && !m.secret ? <CardFallback agent={m.from} /> : null}
      </div>
    </div>
  );
}, sameRowProps);

/** One message row: the meta line, the bubble, its files and the status
 *  / receipt line. Memoized: typing, the keyboard, activity frames and the
 *  drawer re-render the pane, not the rows that did not change. Every
 *  callback it gets is stable (ThreadPane's `stableHandler`). */
/** A permission card on the open Thread (K2 0.46.3): its server, its
 *  address, and a re-read after each write so the rewritten doc shows.
 *  K2 0.46.19/20 tiers: a 409 `card_changed` draws the doc it carries. */
function ThreadPermissionCard({ card, id, enabled, tiers, day }: { card: PermissionCardModel; id: string; enabled: boolean; tiers: CardTiers | null; day: string }) {
  const addr = useZenStore((s) => s.threadAddr) ?? "";
  const scope = useZenScope();
  return (
    <PermissionCard
      card={card}
      id={id}
      addr={addr}
      scope={scope}
      enabled={enabled && !!addr}
      tiers={tiers}
      day={day}
      onWritten={() => void useZenStore.getState().refreshOpenThread()}
      onChanged={(doc) => useZenStore.getState().applyCardDoc(doc)}
    />
  );
}

/** A signed-approval card on the open Thread: Review opens the native
 *  screen for this server; a re-read after it closes shows the status. */
function ThreadApprovalCard({ card }: { card: ApprovalCardModel }) {
  const scope = useZenScope();
  let url = "";
  try {
    url = scope.httpBase();
  } catch {
    url = "";
  }
  return (
    <ApprovalCard
      card={card}
      server={scope.id}
      url={url}
      product={productNameOf(scope)}
      onClosed={() => void useZenStore.getState().refreshOpenThread()}
    />
  );
}

const ThreadRow = memo(function ThreadRow({
  rowKey,
  windowed,
  m,
  out,
  files,
  imagesOn,
  runFirst,
  runLast,
  spaced,
  stub,
  highlighted,
  revealed,
  receipt,
  delivery,
  canResend,
  canAnswer,
  answerHeld,
  answering,
  answerError,
  flying,
  fadeIn,
  canRestore,
  onAnswer,
  onResend,
  onRetry,
  onRestore,
  onOpenFile,
  onStashOffer,
  pictureOn,
  picture,
  fromLabel,
  noticesOn = false,
  terminal,
  day,
}: {
  rowKey: string;
  /** A thread message (in the render window), not an outgoing send. */
  windowed: boolean;
  m: ThreadMessage;
  out: OutgoingMessage | null;
  files: readonly ThreadAttachment[] | null;
  /** K2 0.46.3 `thread-images-v1`: pictures as thumbnails. */
  imagesOn: boolean;
  runFirst: boolean;
  runLast: boolean;
  /** First of a run, not the first row: a little space above. */
  spaced: boolean;
  stub: boolean;
  highlighted: boolean;
  /** Landed on (a push tap's seq): a folded long message opens. */
  revealed: boolean;
  /** The chat's one "Delivered" / "Read" receipt sits on this row. */
  receipt: string | undefined;
  /** Not with the agent yet: its words, in the receipt's place. */
  delivery: DeliveryLine | null;
  /** "Not delivered" can be sent again, whole, from here. */
  canResend: boolean;
  canAnswer: boolean;
  answerHeld: boolean;
  answering: boolean;
  answerError: string | null;
  flying: boolean;
  fadeIn: boolean;
  /** A "Not sent" send can go back into the (empty) composer. */
  canRestore: boolean;
  onAnswer: (id: string, option: string) => void;
  onResend: (m: ThreadMessage) => void;
  onRetry: (localId: string) => void;
  onRestore: (o: OutgoingMessage) => void;
  onOpenFile: (m: ThreadMessage, a: ThreadAttachment) => void;
  onStashOffer: (m: ThreadMessage) => Promise<StashSaveOutcome>;
  /** Someone else's row: the sender column is shown (threadPictures).
   *  Undefined on your own rows, which never move. */
  pictureOn?: boolean;
  /** The last of a run from someone else (pictureRows): the sender's
   *  picture, at the bubble's bottom left, level with its tail; drawn in
   *  the column and faded out while it's off, so both ways animate. */
  picture?: SenderPicture | null;
  /** The sender's name above the run (senderLabel): an agent's display
   *  name, not its handle. Falls back to `m.from`. */
  fromLabel?: string;
  /** This Thread's server lists `thread-system-notice-v1`: K2's own
   *  notices draw as system rows. */
  noticesOn?: boolean;
  /** Where a notice's Open its terminal goes, and the link under a message
   *  held by a question (stable per chat). */
  terminal?: NoticeTerminal;
  /** `timeLookKey`: the same all day, so no row draws again for the clock;
   *  when the day turns, "1:04 PM" becomes "Yesterday 1:04 PM". */
  day: string;
}) {
  const notice = out ? null : drawnNotice(m, noticesOn);
  if (notice && terminal) {
    // K2's own notice: a row across the column, not the agent's bubble.
    // No picture, name, time line or receipt; the hold menu has no Reply.
    return (
      <div
        data-thread-msg=""
        data-thread-system-row=""
        data-row-key={rowKey}
        data-win-row={windowed ? "" : undefined}
        data-seq={m.seq ?? undefined}
        data-highlight={highlighted ? "true" : undefined}
        className={`flex flex-col self-stretch items-center min-w-0 my-1.5${spaced ? " mt-2.5" : ""}`}
      >
        <ThreadSystemNoticeRow notice={notice} at={m.at} day={day} holdId={m.id} terminal={terminal} outlined={highlighted} />
      </div>
    );
  }
  if (m.deleted) {
    // K2 0.46.13 tombstone: one muted line on the sender's side. No
    // bubble (so no hold menu), name, time, receipt or files.
    return (
      <div
        data-thread-msg=""
        data-thread-deleted=""
        data-row-key={rowKey}
        data-win-row={windowed ? "" : undefined}
        data-seq={m.seq ?? undefined}
        data-testid="thread-msg-deleted"
        className={`flex flex-col max-w-[78%] min-w-0 ${m.mine ? "self-end items-end" : "self-start items-start"}${spaced ? " mt-1.5" : ""}`}
        style={
          pictureOn !== undefined
            ? { position: "relative", marginLeft: pictureOn ? THREAD_PICTURE_PX + THREAD_PICTURE_GAP : 0 }
            : undefined
        }
      >
        <span className="px-3 py-0.5 text-[13px] italic text-[var(--color-text-muted)] select-none">{DELETED_TEXT}</span>
      </div>
    );
  }
  const wordless = !m.text.trim() && !m.choice && !m.secret && !m.approval && !cardFallback(m);
  const bubble = !(files && wordless);
  // Someone else's row (the sender column, on or off).
  const column = pictureOn !== undefined;
  const pictureNode =
    picture && column ? (
      <span
        className="absolute bottom-0"
        style={{ left: -(THREAD_PICTURE_PX + THREAD_PICTURE_GAP) }}
        aria-hidden={!pictureOn}
        data-thread-picture=""
        data-testid="thread-msg-picture"
      >
        <WorkspaceAvatar
          initial={picture.initial}
          color={picture.color}
          iconUrl={picture.iconUrl}
          size={THREAD_PICTURE_PX}
          fontSize={12}
          fallback="#2c2c2e"
        />
      </span>
    ) : null;
  const bubbleNode = bubble ? (
    <Bubble
      m={m}
      canAnswer={canAnswer}
      answerHeld={answerHeld}
      answering={answering}
      answerError={answerError}
      onAnswer={onAnswer}
      attachments={out?.files.length ? out.files : undefined}
      flying={flying}
      fadeIn={fadeIn}
      breathe={out?.status === "sending"}
      tail={runLast ? (m.mine ? "mine" : "theirs") : null}
      holdable={messageHoldable(m, out)}
      outlined={highlighted}
      onStashOffer={onStashOffer}
      foldKey={rowKey}
      reveal={revealed}
      day={day}
    />
  ) : null;
  return (
    <div
      data-thread-msg=""
      data-row-key={rowKey}
      data-win-row={windowed ? "" : undefined}
      data-radius={highlighted && !bubble ? "bubble" : undefined}
      data-seq={m.seq ?? undefined}
      data-outgoing={out?.status}
      data-highlight={highlighted ? "true" : undefined}
      data-run={runFirst && runLast ? "solo" : runFirst ? "first" : runLast ? "last" : "middle"}
      className={`flex flex-col max-w-[78%] min-w-0 ${m.mine ? "self-end items-end" : "self-start items-start"}${spaced ? " mt-1.5" : ""}`}
      style={{
        // A bubble wears its own ring (tail included, `outlined`); a row of
        // files only gets this rounded one.
        ...(highlighted && !bubble
          ? { borderRadius: "calc(var(--radius-bubble) + 2px)", ["--k2-in" as string]: "-2px", boxShadow: "0 0 0 2px var(--color-accent)", ["--k2-ring-close" as string]: "var(--color-accent)", transition: "box-shadow .4s" }
          : null),
        ...(pictureOn !== undefined
          ? { position: "relative", marginLeft: pictureOn ? THREAD_PICTURE_PX + THREAD_PICTURE_GAP : 0 }
          : null),
      }}
      data-sender-column={pictureOn === undefined ? undefined : pictureOn ? "on" : "off"}
    >
      {/* Theirs: name and time on one line above the first
          bubble of a run. Mine: no name; the time (or
          Sending… / Not sent, or the receipt) below the last
          of a run, where the outgoing status and its actions
          sit — and below any send still in progress. */}
      {!m.mine && runFirst ? (
        <span
          className="flex items-baseline gap-1.5 text-[11px] text-[var(--color-text-muted)] px-3 mb-0.5 min-w-0 max-w-full"
          data-testid="thread-msg-meta"
        >
          <span className="truncate min-w-0">
            {stub ? <StubMark /> : null}
            {fromLabel ?? m.from}
          </span>
          <span className="shrink-0" aria-hidden>
            •
          </span>
          <span className="shrink-0" data-testid="thread-msg-time">
            {m.failed ? "Not sent" : m.pending ? "Sending…" : mountainTime(m.at)}
          </span>
        </span>
      ) : null}
      {/* Someone else's: the bubble in its own box, so the picture sits
          against it (bottom left, level with the tail) and the files under
          it never push it down. Always boxed, so the picture moving to a
          newer bubble never remounts this one. No bubble (files only): the
          picture at the row's bottom. */}
      {bubbleNode && column ? (
        <div className="relative min-w-0 max-w-full" data-thread-bubble-box="">
          {bubbleNode}
          {pictureNode}
        </div>
      ) : (
        bubbleNode
      )}
      {!bubbleNode ? pictureNode : null}
      {files ? (
        <MessageFiles
          files={files}
          mine={m.mine}
          hasBubble={bubble}
          onOpen={(a) => onOpenFile(m, a)}
          imagesOn={imagesOn}
          messageId={m.id}
        />
      ) : null}
      {/* One box from Send to delivered: "Sending…", then the
          time (or "Not sent · Retry"), or the chat's one
          receipt — "Delivered" / "Read", drawn over it by CSS
          (chatBubbles.css) — or where it waits for the agent
          (DeliveryStatus; theirs too). Fixed height, so no swap
          ever moves the bubble or the rows around it. */}
      <DeliveryStatus
        mine={m.mine}
        steady={m.mine && (runLast || out != null || !!m.pending || !!m.failed)}
        line={delivery}
        reason={delivery ? m.delivery?.reason : undefined}
        onResend={canResend ? () => onResend(m) : undefined}
        onOpenTerminal={terminal?.open}
        agentName={terminal?.name}
        status={out?.status ?? (m.failed ? "failed" : m.pending ? "sending" : "sent")}
        receipt={receipt}
      >
        {m.mine ? (
          <span className="zen-receipt-status">
          {out?.status === "failed" ? (
            <span className="contents" data-testid="outgoing-failed">
              <button
                type="button"
                className="text-[var(--color-status-warn-text)]"
                data-testid="outgoing-retry"
                aria-label="Not sent. Tap to retry"
                title={out.error || undefined}
                onClick={() => onRetry(out.localId)}
              >
                Not sent · Retry
              </button>
              {canRestore ? (
                <button
                  type="button"
                  data-testid="outgoing-restore"
                  onClick={() => onRestore(out)}
                >
                  Edit
                </button>
              ) : null}
            </span>
          ) : out?.status === "queued" ? (
            "Waiting for connection…"
          ) : out ? (
            "Sending…"
          ) : m.failed ? (
            "Not sent"
          ) : m.pending ? (
            "Sending…"
          ) : (
            mountainTime(m.at)
          )}
          </span>
        ) : null}
      </DeliveryStatus>
    </div>
  );
}, sameRowProps);

/**
 * Overlay thread pane. LOOK: iMessage in/out bubbles + Mountain Time.
 * BEHAVE: GET /cli/thread then WS /cli/overlay/events?conversation=.
 * Send is on for any live overlay addr. Never sends to a PTY.
 */
/** Gap between the floating header's bottom edge and the first message. */
const THREAD_TOP_GAP = 8;

/** Scroller top padding: clears the status bar plus a floating header. */
export function threadTopPadding(topInset?: number): string | undefined {
  if (topInset == null || !Number.isFinite(topInset) || topInset <= 0) return undefined;
  return `calc(env(safe-area-inset-top) + ${Math.ceil(topInset) + THREAD_TOP_GAP}px)`;
}

/** The scroller's own bottom padding (`py-3`). */
const THREAD_BOTTOM_PAD = 12;

/** The composer field's top inside its bar: the bar's `pt-2` plus the
 *  (empty) label row's `mb-1.5`. The drawer covers that much of the bar. */
export const COMPOSER_FIELD_TOP_PX = 8 + 6;

/** Who is typing (HomeChatTyping): its line stands this far over the
 *  composer's top (Home chat's `bottom: 2`) and is this tall (12/16 text,
 *  2 px padding). The Jump pill keeps its gap over the line. */
export const THREAD_TYPING_FOOT_PX = 2;
export const THREAD_TYPING_LINE_PX = 20;
/** Room the scroller keeps for the line while the server has typing
 *  (always, as Home chat: it never moves the list). Its own 12 px bottom
 *  padding already clears the line on the field; standing on the
 *  activity ear, the line reaches this much further. */
export const THREAD_TYPING_ROOM_PX = THREAD_TYPING_FOOT_PX + THREAD_TYPING_LINE_PX - 12;

/** How far (px) the composer's top — its first row with height (room
 *  banner, label, selection bar, chips, reply bar), else the field — sits
 *  below the composer bar's top. The working drawer's room (drawerRoom)
 *  is not a row. Null when nothing has a height (not laid out). */
export function composerTopGap(bar: HTMLElement | null): number | null {
  if (!bar) return null;
  const top = bar.getBoundingClientRect().top;
  for (const el of Array.from(bar.children)) {
    if (!(el instanceof HTMLElement)) continue;
    if (el.getAttribute("data-testid")?.endsWith("-drawer-room")) continue;
    const r = el.getBoundingClientRect();
    if (!(r.height > 0)) continue;
    return Math.max(0, Math.round(r.top - top));
  }
  return null;
}

/** How far the working drawer (standing `drawerSpace` px on the field's
 *  top edge) reaches above the composer bar, into the scroller. With rows
 *  above the field (banner, label, chips) the bar keeps room for it
 *  instead, so it covers nothing. */
export function drawerOverScroller(drawerSpace: number, rowsAboveField: boolean): number {
  if (rowsAboveField || !Number.isFinite(drawerSpace)) return 0;
  return Math.max(0, drawerSpace - COMPOSER_FIELD_TOP_PX);
}

/** How far (px) the newest message rests above the pane's bottom, less
 *  the bar's safe-area / keyboard gap (the scroller's `.zen-composer-gap`
 *  spacer adds that, changing with the keyboard): the composer block
 *  floating over the scroller's bottom (rows above the field, the field)
 *  plus what the working drawer covers above the bar. */
export function threadBottomInset(composerPx: number, drawerCover: number): number {
  const block = Number.isFinite(composerPx) && composerPx > 0 ? Math.ceil(composerPx) : 0;
  const cover = Number.isFinite(drawerCover) && drawerCover > 0 ? Math.ceil(drawerCover) : 0;
  return block + cover;
}

/** Scroller bottom padding: its own, plus the floating composer block and
 *  what the working drawer covers. Messages scroll on under the composer's
 *  blur; at rest the newest sits right above the field. */
export function threadBottomPadding(composerPx: number, drawerCover: number): string {
  return `${THREAD_BOTTOM_PAD + threadBottomInset(composerPx, drawerCover)}px`;
}

export { COMPOSER_FOCUSED_ATTR };

/** The pane's handle on the composer's text (read on Send / Edit). */
export type DraftApi = { get(): string; set(text: string): void };

/** GlassComposer holding the room's draft (kept per room, composerDrafts)
 *  in its own state: typing re-renders this, not the Thread (or the open
 *  ticket) around it.
 *  `onBlankChange` fires (in the same batch) only when the text turns
 *  blank or not blank. */
export function ThreadDraftComposer({
  draftKey,
  apiRef,
  onBlankChange,
  hasAttachments,
  inFlight,
  onType,
  onTextChange,
  limitCounter = false,
  ...props
}: Omit<GlassComposerProps, "value" | "onChange" | "sendReady"> & {
  /** Every change of the field's text (typing, a draft put back, the
   *  clear on Send, another room's draft). */
  onTextChange?: (text: string) => void;
  /** Show the shared conversation's length counter (zen/sharedChat). */
  limitCounter?: boolean;
  draftKey: string | null;
  apiRef: RefObject<DraftApi | null>;
  onBlankChange: (blank: boolean) => void;
  hasAttachments: boolean;
  /** One send in flight per room: Send waits. */
  inFlight: boolean;
  /** The person's own input in the field (not a draft put back, not a
   *  clear on Send): the Thread's `typing` frames ride this. */
  onType?: (text: string) => void;
}) {
  const [draft, setDraftText] = useState(() => composerDraftOf(draftKey));
  const textRef = useRef(draft);
  const blankRef = useRef(!draft.trim());
  const keyRef = useRef(draftKey);
  keyRef.current = draftKey;
  const blankCb = useRef(onBlankChange);
  blankCb.current = onBlankChange;
  const textCb = useRef(onTextChange);
  textCb.current = onTextChange;
  const show = useCallback((text: string) => {
    textRef.current = text;
    setDraftText(text);
    textCb.current?.(text);
    const blank = !text.trim();
    if (blank !== blankRef.current) {
      blankRef.current = blank;
      blankCb.current(blank);
    }
  }, []);
  const setDraft = useCallback(
    (text: string) => {
      show(text);
      useComposerDrafts.getState().setDraft(keyRef.current, text);
    },
    [show]
  );
  // Another room: its own draft.
  useLayoutEffect(() => {
    show(composerDraftOf(draftKey));
  }, [draftKey, show]);
  apiRef.current = { get: () => textRef.current, set: setDraft };
  const typeCb = useRef(onType);
  typeCb.current = onType;
  const onInput = useCallback(
    (text: string) => {
      setDraft(text);
      typeCb.current?.(text);
    },
    [setDraft]
  );
  const sendReady = (Boolean(draft.trim()) || hasAttachments) && !inFlight;
  // A shared conversation's length cap (K2 takes 2000 characters): a
  // counter once the words get long, red past the cap.
  const counter = limitCounter ? sharedCounter(draft) : null;
  const children = counter ? (
    <>
      {props.children}
      <p
        className="text-[11px] leading-snug mb-1.5 text-right"
        style={{ color: counter.over ? "var(--color-status-error, #ff453a)" : "var(--color-text-muted)" }}
        data-testid="composer-counter"
        data-over={counter.over ? "" : undefined}
        aria-live="polite"
      >
        {counter.text}
      </p>
    </>
  ) : (
    props.children
  );
  return <GlassComposer {...props} value={draft} onChange={onInput} sendReady={sendReady}>{children}</GlassComposer>;
}

export function ThreadPane({
  viewportHeight,
  viewportMotion = null,
  viewportInteractive = false,
  topInset,
  covered = false,
  ariaHidden = false,
  roomBanner = null,
  roomQueuesInput = false,
  onComposerInput,
  onOpenTerminal,
  onNeedsYou,
}: {
  viewportHeight?: number;
  /** The keyboard is moving (iOS, useViewport().motion): the composer
   *  (and the list, if it moves) play it by a FLIP transform. */
  viewportMotion?: ViewportMotion | null;
  /** The keyboard follows a finger dragging the list (interactive
   *  dismiss): the column grows under it; never re-pin mid-drag. */
  viewportInteractive?: boolean;
  /** Height (px, below the safe area) of a header floating over the list. */
  topInset?: number;
  /** A full-screen overlay (file viewer) hides the Thread: not "viewing". */
  covered?: boolean;
  /** A modal drawer is over the Thread: hidden from assistive tech. */
  ariaHidden?: boolean;
  /** Multi-server room failure (MS36): shown above the composer; while
   *  set, input is off and the last messages stay. */
  roomBanner?: ReactNode;
  /** The banner is a server that is down (auto reconnect): input stays on
   *  and sends are queued until it is back. */
  roomQueuesInput?: boolean;
  /** A send in this room (the keep-alive's idle clock, MS24). */
  onComposerInput?: () => void;
  /** Opens this chat's agent's terminal (the header's Terminal button's
   *  path): a K2 notice's Open its terminal, and the Open terminal links
   *  while the agent needs you. Absent: no terminal here. */
  onOpenTerminal?: () => void;
  /** The strip says the agent needs you, or no longer does. */
  onNeedsYou?: (on: boolean) => void;
} = {}) {
  const thread = useZenStore((s) => s.thread);
  const source = useZenStore((s) => s.threadSource);
  // A cached copy not yet confirmed by the server (stale-while-revalidate):
  // drawn as is, but nothing is marked read and no card is answered from it.
  const cachedOnly = useZenStore((s) => s.threadCached);
  // Opening a chat whose cache is known to be behind: the first paint
  // waits (briefly) for the read — nothing drawn meanwhile, no "Loading".
  const holding = useZenStore((s) => s.threadHolding);
  const error = useZenStore((s) => s.threadError);
  const agentId = useZenStore((s) => s.agentId);
  // Done mode (drawer-picked session): a Thread that won't open offers the main chat.
  const drawerOrigin = useZenStore((s) => s.drawerOrigin);
  const returnToDrawerOrigin = useZenStore((s) => s.returnToDrawerOrigin);
  const doneMode = Boolean(drawerOrigin) && drawerOrigin !== agentId;
  const hasMore = useZenStore((s) => s.threadHasMore);
  const searchOpen = useThreadSearch((s) => s.open);
  const searchQuery = useThreadSearch((s) => s.query);
  const searchCurrent = useThreadSearch((s) => s.current);
  const loadingEarlier = useZenStore((s) => s.threadLoadingEarlier);
  const answerChoice = useZenStore((s) => s.answerChoice);
  const answeringId = useZenStore((s) => s.answeringId);
  const answerError = useZenStore((s) => s.answerError);
  const answerErrorId = useZenStore((s) => s.answerErrorId);
  const threadAddr = useZenStore((s) => s.threadAddr);
  const threadGroupId = useZenStore((s) => s.threadGroupId);
  const conversationId = useZenStore((s) => s.threadConversationId);
  const agents = useZenStore((s) => s.agents);
  const outbox = useZenStore((s) => s.outbox);
  const landedKeys = useZenStore((s) => s.landedKeys);
  const sendError = useZenStore((s) => s.sendError);
  const openFileFromPath = useZenStore((s) => s.openFileFromPath);
  const roomBlocked = Boolean(roomBanner) && !roomQueuesInput;
  const canSend =
    !roomBlocked &&
    (source === "live" ||
      (source === "error" && isSendableAddr(threadAddr))) &&
    (Boolean((threadGroupId || "").trim()) || isSendableAddr(threadAddr));
  const agent = agents.find((a) => a.id === agentId);
  // The room's server: the overlay socket redials only on its own server.
  const roomScope = useZenScope();
  const zenServer = roomScope.id;
  // Uploads land in `<workspace>/.k2/downloads/` (desktop's compose bar).
  // A project chat has no workspace of its own: its PoC member's.
  const groupId = (threadGroupId || "").trim();
  // A Voice & Chat only login's own conversation with a shared agent (K2
  // 0.46.10, zen/sharedChat): no socket (the screen polls), no typing, no
  // read marks, no files, no cards to answer; its post limits shown here.
  const sharedRoom = useVoiceChatScope(roomScope) && !groupId;
  /** The polled conversation (only a shared room's; "" otherwise, so the
   *  live effect below never re-runs for anyone else's address change). */
  const sharedAddr = sharedRoom ? threadAddr || "" : "";
  // Who is typing (K2 `thread-typing-v1`): agent Threads only, on a
  // server that lists it; without it nothing is sent or shown.
  const typingOn = roomScope.supports(FEATURE_THREAD_TYPING) && !groupId && !!conversationId && !sharedRoom;
  const [groupPoc, setGroupPoc] = useState<{ key: string; poc: GroupPoc } | null>(null);
  const groupKey = groupId ? `${zenServer}\n${groupId}` : "";
  const poc = groupPoc && groupPoc.key === groupKey ? groupPoc.poc : null;
  useEffect(() => {
    if (!groupKey || source !== "live") return;
    let live = true;
    const scope = zenScope();
    void loadGroupPoc(scope, groupId).then((p) => {
      if (!live || zenScope().id !== scope.id) return;
      setGroupPoc({ key: groupKey, poc: p });
      if (p.path) useZenStore.getState().setGroupRoot(p.path);
    });
    return () => {
      live = false;
    };
  }, [groupKey, groupId, source]);
  const attachWorkspace = groupId ? poc?.handle ?? "" : workspaceHandleOf(threadAddr);
  // File links in messages (components/chat/fileLinks): candidate paths are
  // checked with this room's own server, against the Thread's workspace.
  const fileLinkTransport = useMemo(() => scopeFileLinkTransport(roomScope), [roomScope]);
  const openFileLink = useCallback<FileLinkOpen>((answer) => openFileFromPath(answer.path), [openFileFromPath]);
  // A reply's quote strip, and a `#N` link: jump to that message (older
  // pages load: threadFocus).
  const jumpToReply = useCallback((seq: number) => useZenStore.setState({ threadFocusSeq: seq }), []);
  // `#N` links (components/chat/threadRefs): the seqs in memory, and one
  // read for a seq older than them all while there is more history.
  const threadSeqs = useMemo(
    () => thread.map((m) => m.seq).filter((s): s is number => typeof s === "number" && s > 0),
    [thread]
  );
  const threadRefKey = `${roomScope.id}\n${threadAddr || ""}\n${conversationId || ""}`;
  const threadRefProbe = useMemo<ThreadRefProbe | null>(() => {
    if (groupId || !threadAddr) return null;
    const scope = roomScope;
    const addr = threadAddr;
    return async (seq: number) => {
      const r = await getThread(scope, addr, 1, seq + 1);
      if (!r.ok || !r.data || !Array.isArray(r.data.items)) throw new Error(r.error || "no answer");
      return r.data.items.some((it) => (it.seq ?? it.doc?.seq) === seq);
    };
  }, [roomScope, threadAddr, groupId]);
  const attachDir = groupId ? uploadDirOf(poc?.path) : uploadDirOf(agent?.path);
  const placeholder = composerPlaceholder(
    (threadGroupId || "").trim()
      ? { name: agent?.name, kind: "group" }
      : { name: agent?.name, addr: threadAddr || agent?.addr }
  );
  const canAttach = canSend && Boolean(attachWorkspace) && Boolean(attachDir) && !sharedRoom;
  // The composer's text, kept per room (composerDrafts): leaving the chat
  // or relaunching the app and coming back puts an unsent draft back.
  // The text itself lives in the composer (ThreadDraftComposer): a
  // keystroke re-renders the field, not this pane and its rows. The pane
  // reads it on Send / Edit and only hears when it turns blank or not.
  const draftKey = composerDraftKey(zenServer, threadGroupId, threadAddr);
  const draftApi = useRef<DraftApi | null>(null);
  const [draftBlank, setDraftBlank] = useState(() => !composerDraftOf(draftKey).trim());
  const [attachments, setAttachments] = useState<File[]>([]);
  /** The message a send replies to (Reply in the hold menu), this chat only. */
  const [replyTo, setReplyTo] = useState<ThreadReplyTarget | null>(null);
  const [attachError, setAttachError] = useState<string | null>(null);
  /** A shared conversation's post limit met before sending (the words
   *  stay in the field). */
  const [sharedNotice, setSharedNotice] = useState<string | null>(null);
  // ── Link previews (K2 0.46.19 `link-preview-v1`), agent Threads only (the
  // Voice & Chat route refuses unknown fields). Typing never fetches: a URL
  // in the words shows "Show preview"; its tap fetches the card shown
  // above the field (× drops it); Send carries the card, or fetches once
  // more, capped (zenStore). Without the feature: plain links. ──
  const linkPreviewOn = roomScope.supports(FEATURE_LINK_PREVIEW) && !groupId && !sharedRoom;
  const linkSource = useMemo<ThreadLinkPreviewSource | null>(
    () => (linkPreviewOn ? { scope: roomScope, addr: threadAddr || null } : null),
    [linkPreviewOn, roomScope, threadAddr]
  );
  /** The composer's card (the chip's fetch), and a URL whose card was
   *  dropped (× or a failed fetch): Send then fetches nothing for it. Both
   *  go once the words' first URL is another. */
  const [linkCard, setLinkCardState] = useState<ComposerPreview | null>(null);
  const [linkDropped, setLinkDroppedState] = useState<string | null>(null);
  const linkCardRef = useRef(linkCard);
  const linkDroppedRef = useRef(linkDropped);
  const setLinkCard = useCallback((next: ComposerPreview | null) => {
    linkCardRef.current = next;
    setLinkCardState(next);
  }, []);
  const setLinkDropped = useCallback((next: string | null) => {
    linkDroppedRef.current = next;
    setLinkDroppedState(next);
  }, []);
  // Whether the words hold a URL (state flips only when that does, so
  // typing never re-renders the pane); the URL itself in a ref (set by the
  // composer's first show of the room's draft, onTextChange).
  const draftUrlRef = useRef<string | null>(null);
  const [draftHasUrl, setDraftHasUrl] = useState(() => firstHttpUrl(composerDraftOf(draftKey)) != null);
  const draftHasUrlRef = useRef(draftHasUrl);
  const onDraftText = useCallback(
    (text: string) => {
      const url = firstHttpUrl(text);
      draftUrlRef.current = url;
      if ((url != null) !== draftHasUrlRef.current) {
        draftHasUrlRef.current = url != null;
        setDraftHasUrl(url != null);
      }
      if (linkCardRef.current && linkCardRef.current.url !== url) setLinkCard(null);
      if (linkDroppedRef.current && linkDroppedRef.current !== url) setLinkDropped(null);
    },
    [setLinkCard, setLinkDropped]
  );
  useEffect(() => {
    setLinkCard(null);
    setLinkDropped(null);
  }, [draftKey, setLinkCard, setLinkDropped]);
  const shownCard = linkPreviewOn ? linkCard : null;
  const showLinkChip = linkPreviewOn && canSend && draftHasUrl && !linkCard && !linkDropped;
  function onShowLinkPreview() {
    const url = draftUrlRef.current;
    if (!url || !linkPreviewOn) return;
    const scope = roomScope;
    setLinkCard({ url, status: "loading" });
    void fetchLinkPreview(scope, url).then((preview) => {
      // Another URL, another room, or dropped meanwhile: not this card.
      const cur = linkCardRef.current;
      if (!cur || cur.url !== url || cur.status !== "loading") return;
      if (preview) {
        setLinkCard({ url, status: "ready", preview });
      } else {
        setLinkCard(null);
        setLinkDropped(url);
      }
    });
  }
  function onDropLinkPreview() {
    const url = linkCardRef.current?.url ?? draftUrlRef.current;
    setLinkCard(null);
    if (url) setLinkDropped(url);
  }
  // Optimistic sends (iMessage): this room's bubbles not yet confirmed.
  const roomKey = threadRoomKey(zenServer, threadGroupId, threadAddr);
  const outgoing = visibleOutgoing(outbox, thread, roomKey);
  // Double-send guard: one send in flight per room. Typing stays open.
  const inFlight = outgoing.some((o) => o.status === "sending");
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const chipsRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const scrollerRef = useRef<HTMLDivElement>(null);
  // The send animation: which bubble is flying in, and from where.
  // The row keeps this key (the send's localId) once the server's copy
  // replaces the outbox entry, so the same element flies and lands.
  const [fly, setFly] = useState<{
    localId: string;
    source: FlySource | null;
    /** Reduced motion / no Web Animations: fade instead of fly. */
    fade: boolean;
    /** The newest message's row and its top before Send: how far the
     *  list moves to make room (the glide). */
    anchor: MessageAnchor | null;
    /** "Jump to newest when I send" off and the reader is up in history:
     *  the view stays put (no stick, no flight; the row fades in below). */
    stay?: boolean;
  } | null>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  // One owner for the list's transform (listGlide): sends, arrivals and
  // the working drawer all glide through it, so they fold into one motion.
  const gliderRef = useRef<ListGlider | null>(null);
  if (!gliderRef.current) gliderRef.current = createListGlider(() => contentRef.current);
  const glider = gliderRef.current;
  // The rows the last commit drew (this chat): what is new is an arrival.
  const committedRows = useRef<{ agent: string; keys: Set<string> } | null>(null);
  // When (Date.now()) an agent message last arrived while following.
  const lastArrivalAt = useRef(0);
  const pendingAnchor = useRef<MessageAnchor | null>(null);
  const prevAgent = useRef<string>("");
  const prevFirst = useRef<string | null>(null);
  const prevLast = useRef<string | null>(null);
  // FOLLOWING: pinned to the newest. Remembered intent, not a distance
  // measured at render time — the working drawer opening, growing,
  // closing, and the reply landing in one layout change must not unpin
  // the reader. On at
  // open, on Send, and whenever the reader scrolls back near the bottom;
  // off only when the reader scrolls up (or opens history / a push seq).
  const following = useRef(true);
  // Not following and the agent posted: the "New message" pill.
  // Below the view: an agent message ("New message ↓"), or the reader's own
  // send when "Jump to newest when I send" is off ("Sent ↓").
  const [newBelow, setNewBelow] = useState<false | "message" | "sent">(false);
  /** How many messages arrived below while the reader was up. */
  const [newCount, setNewCount] = useState(0);
  useEffect(() => {
    if (!newBelow) setNewCount(0);
  }, [newBelow]);
  /** Messages that arrived below while the reader was up (this view): a
   *  notice group holding one wears the unread dot. */
  const unseenArrivals = useRef<{ chat: string; ids: Set<string> }>({ chat: "", ids: new Set() });
  // Tapped: fading out, gone after PILL_LEAVE_MS.
  const [pillLeaving, setPillLeaving] = useState(false);
  // The reader sits at (or near) the newest message: what read marking
  // (K2 0.46.1) counts as "seen". Scrolled up into history = not.
  const [atNewest, setAtNewest] = useState(true);
  // The pill's words (JumpPill): "Jump to bottom" whenever scrolled up
  // (owner 2026-11-11, as desktop), else what arrived below. The leave
  // ends once it has nothing left to say.
  const pillWords: JumpPillWords | null =
    newBelow === "sent" ? "sent" : newBelow ? "message" : !atNewest ? "jump" : null;
  useEffect(() => {
    if (!pillWords) setPillLeaving(false);
  }, [pillWords]);
  // Our own scrolls: their scroll events must not read as the reader's.
  const ownTop = useRef<number | null>(null);
  const lastTop = useRef(0);
  const followRaf = useRef(0);
  // Interactive keyboard dismiss (keyboardDragDock): a stand-in of the
  // dock rides the scrolled content (the drag layer) with the finger; the
  // pad keeps the list's scroll range while the column is full height;
  // the top room keeps real scroll range above while the keyboard is up.
  const dockRef = useRef<HTMLDivElement>(null);
  const dragLayerRef = useRef<HTMLDivElement>(null);
  const topRoomRef = useRef<HTMLDivElement>(null);
  const kbPadRef = useViewportPadRef();
  // Last reader/native scroll (Date.now()): the top room waits for idle.
  const lastScrollAt = useRef(0);
  // Interactive keyboard dismiss in progress: the reader's finger owns
  // the scroll (iMessage) — no automatic sticking of any kind.
  const interactiveRef = useRef(viewportInteractive);
  interactiveRef.current = viewportInteractive;
  // Height (px) the working drawer stands on the composer field. The part
  // above the bar floats over the scroller, which pads its bottom by it
  // (same 200ms ease).
  const [drawerSpace, setDrawerSpace] = useState(0);
  // The whole composer block's height (GlassComposer's ResizeObserver).
  // It floats over the scroller's bottom: as the field grows a line, the
  // scroller's bottom padding grows by that much.
  const [composerPx, setComposerPx] = useState(0);
  const composerPxRef = useRef<number | null>(null);
  const composerLabel =
    source === "stub"
      ? "STUB — Cannot send — POST /cli/thread/post not proven"
      : attachError
        ? attachError
        : sharedNotice
          ? sharedNotice
          : sendError
          ? sendError
          : canSend || roomBlocked
            ? ""
            : source === "live"
              ? "Not chattable"
              : "";
  // Rows between the bar's top and the field: the bar makes room for the
  // drawer under them rather than let it cover them.

  // ── Prompt stash (stash/): the button in the field and its sheet, the
  // composer's ＋ menu, the message hold menu, offer cards. ──
  const stash = useStashSaver();
  const [stashOpen, setStashOpen] = useState(false);
  const stashRefocus = useRef(false);
  const msgHold = useMessageHold(scrollerRef, true);
  // A piece of one message's words selected: Reply / Copy / Save to stash
  // for it, above the field (the desktop's selection actions).
  const msgSel = useMessageSelection(scrollerRef);
  const selectedMessage = msgSel.sel ? thread.find((m) => m.id === msgSel.sel?.id) ?? null : null;
  // K2's own notices draw as system rows on a server that posts them.
  const noticesOn = !groupId && roomScope.supports(FEATURE_THREAD_SYSTEM_NOTICE);
  // Where a message waits for the agent (deliveryState): this Thread's own
  // messages only, on a server that says so.
  const deliveryOn = !groupId && roomScope.supports(FEATURE_THREAD_DELIVERY_STATE);
  const deliveryThread = useDeliveryThread(threadRefKey, deliveryOn, thread);
  const resent = useResentStore((s) => s.keys);
  useResentLanded(zenServer, roomKey, outbox, thread);
  const selectedNotice = selectedMessage ? drawnNotice(selectedMessage, noticesOn) != null : false;
  // Every row above the field: the working drawer then gets its own room
  // above them, instead of sliding over them (the owner's screenshot: the
  // selection bar under "Thinking…"; the reconnecting banner too).
  const rowsAboveField =
    roomBlocked ||
    roomBanner != null ||
    composerLabel !== "" ||
    attachments.length > 0 ||
    replyTo != null ||
    shownCard != null ||
    showLinkChip ||
    (msgSel.sel != null && selectedMessage != null);
  const drawerCover = drawerOverScroller(drawerSpace, rowsAboveField);
  // The scroller's room under the newest message: the ear's cover, plus
  // the typing line's on a server with typing.
  const bottomCover = drawerCover + (typingOn ? THREAD_TYPING_ROOM_PX : 0);
  // The Jump to bottom pill: the gap over the composer's top, lifted by
  // the ear while it is out, riding the ear's slide (jumpPillPlace).
  const [composerTop, setComposerTop] = useState(COMPOSER_FIELD_TOP_PX);
  const pillPlace = jumpPillPlace(composerTop, drawerSpace, rowsAboveField);
  const [pillRide, setPillRide] = useState<JumpPillRide>(() => ({
    lift: pillPlace.lift,
    rows: rowsAboveField,
    transition: "none",
  }));
  const ride = jumpPillRide(pillRide, pillPlace.lift, rowsAboveField, prefersReducedMotion());
  if (ride !== pillRide) setPillRide(ride);
  /** The message the person has picked: its hold menu, or words in it. */
  const selectedMsgId = msgHold.menu?.id ?? msgSel.sel?.id ?? null;
  const replyFrom = (m: ThreadMessage) => m.from || (m.mine ? roomScope.username() : threadAddr) || "";
  /** Reply to the selected words (`↩ part of #N name:`, the desktop's). */
  const onReplySelection = () => {
    const sel = msgSel.sel;
    if (!sel || !selectedMessage) return;
    setReplyTo({ id: selectedMessage.id, seq: selectedMessage.seq ?? 0, from: replyFrom(selectedMessage), text: sel.text, part: true });
    msgSel.clear();
    composerRef.current?.focus({ preventScroll: true });
  };
  const onCopySelection = () => {
    const sel = msgSel.sel;
    if (sel) void copyPlainText(sel.text);
    msgSel.clear();
  };
  const onStashSelection = () => {
    const sel = msgSel.sel;
    msgSel.clear();
    if (!sel || !selectedMessage) return;
    void stash
      .save({ text: sel.text, source: stashSourceNow(selectedMessage.from || undefined) })
      .then((r) => r === "error" && setAttachError(STASH_FAILED));
  };
  /** Where a stash comes from (shared field rules): the server's host
   *  key, the login, and the agent written to (a draft) or the sender (a
   *  saved message, an offer: `from`). */
  const stashSourceNow = (from?: string): Partial<StashSource> => ({
    server_id: roomScope.hostKey || null,
    server_label: roomScope.label || null,
    user: roomScope.username() || null,
    agent: from || (groupId ? null : threadAddr || agent?.addr || null),
    agent_name: from || agent?.name || null,
  });
  const STASH_FAILED = "Couldn't save to the stash. Try again.";
  /** The composer's save while typing: write first, then clear only what
   *  was saved (typing since stays). */
  const saveDraftToStash = async () => {
    const text = draftApi.current?.get() ?? "";
    const files = attachments;
    const r = await stash.save({ text, files, source: stashSourceNow() });
    if (r === "error") setAttachError(STASH_FAILED);
    if (r !== "saved") return;
    if ((draftApi.current?.get() ?? "") === text) draftApi.current?.set("");
    setAttachments((prev) => prev.filter((f) => !files.includes(f)));
  };
  const openStash = () => {
    const el = composerRef.current;
    stashRefocus.current = !!el && document.activeElement === el;
    el?.blur();
    setStashOpen(true);
  };
  const closeStash = () => {
    setStashOpen(false);
    if (stashRefocus.current) composerRef.current?.focus({ preventScroll: true });
    stashRefocus.current = false;
  };
  /** A stash into the composer, below any text; its files join the
   *  chips. Focus in the same tap, so iOS raises the keyboard. */
  const chooseStash = (id: string) => {
    const item = liveStash(useStashStore.getState().items).find((i) => i.id === id);
    setStashOpen(false);
    stashRefocus.current = false;
    if (!item) return;
    const quotes = item.quotes.map((q) => q.text.split("\n").map((l) => `> ${l}`).join("\n")).join("\n\n");
    const body = [quotes, item.text].filter(Boolean).join("\n\n");
    draftApi.current?.set(insertBelow(draftApi.current?.get() ?? "", body));
    composerRef.current?.focus({ preventScroll: true });
    void useStashStore
      .getState()
      .take(id)
      .then((taken) => {
        if (taken?.files.length) queueFiles(taken.files);
        if (!taken?.missing.length) return;
        const elsewhere = taken.missing.some((m) => m.elsewhere);
        void (elsewhere ? stashDeviceNames() : Promise.resolve(undefined)).then((names) =>
          setAttachError(missingFilesNote(taken.missing, names))
        );
      });
  };
  const heldMessage = msgHold.menu ? thread.find((m) => m.id === msgHold.menu?.id) ?? null : null;
  const heldText = heldMessage ? messageMenuText(heldMessage, noticesOn) : "";
  const heldNotice = heldMessage ? drawnNotice(heldMessage, noticesOn) != null : false;
  const holdEntries: AgentMenuEntry[] = heldMessage
    ? [
        // A Thread reply (the desktop's format); project chats come later, as on the desktop.
        // K2's own notice takes no reply (as on the desktop).
        ...(!threadGroupId && canSend && !heldNotice
          ? [
              {
                key: "reply",
                label: "Reply",
                icon: <ReplyIcon size={18} strokeWidth={1.75} />,
                onSelect: () => {
                  msgHold.close();
                  setReplyTo({
                    id: heldMessage.id,
                    seq: heldMessage.seq ?? 0,
                    from: replyFrom(heldMessage),
                    text: heldText,
                    part: false,
                  });
                  composerRef.current?.focus({ preventScroll: true });
                },
              },
            ]
          : []),
        {
          key: "stash",
          label: "Save to stash",
          icon: <BookmarkPlusIcon size={18} strokeWidth={1.75} />,
          onSelect: () => {
            msgHold.close();
            void stash
              .save({ text: heldText, source: stashSourceNow(heldMessage.from || undefined) })
              .then((r) => r === "error" && setAttachError(STASH_FAILED));
          },
        },
        {
          key: "copy",
          label: "Copy",
          onSelect: () => {
            msgHold.close();
            void copyPlainText(heldText);
          },
        },
      ]
    : [];
  /** An agent's `stash.offer` card: exactly what the card shows (title,
   *  blank line, text), saved here, from that sender. */
  const onStashOffer = async (m: ThreadMessage): Promise<StashSaveOutcome> => {
    if (!m.stashOffer) return "empty";
    const r = await stash.save({ text: stashOfferText(m.stashOffer), source: stashSourceNow(m.from || threadAddr || undefined) });
    if (r === "error") setAttachError(STASH_FAILED);
    return r;
  };
  const focusSeq = useZenStore((s) => s.threadFocusSeq);
  // Progressive first paint (see PROGRESSIVE_MIN): decided on the render
  // where this chat first has messages; widened after that frame.
  const filledFor = useRef<string | null>(null);
  const limitedFor = useRef<string | null>(null);
  const [expandedFor, setExpandedFor] = useState<string | null>(null);
  if (thread.length > 0 && filledFor.current !== agentId) {
    filledFor.current = agentId;
    limitedFor.current = thread.length > PROGRESSIVE_MIN && focusSeq == null ? agentId : null;
  }
  const limited =
    limitedFor.current === agentId && expandedFor !== agentId && focusSeq == null && thread.length > PROGRESSIVE_FIRST;
  const focusSeqRef = useRef(focusSeq);
  focusSeqRef.current = focusSeq;
  // The render window (threadWindow.ts): which messages are in the DOM,
  // pinned by key; the measured height of each row that left it (its
  // spacer); what the last commit drew; the row to hold still across a
  // window change; stick once it is in (back at the newest).
  const winRef = useRef<{ agent: string; win: ThreadWindow } | null>(null);
  const winHeights = useRef<{ agent: string; px: Map<string, number> }>({ agent: "", px: new Map() });
  if (winHeights.current.agent !== agentId) winHeights.current = { agent: agentId, px: new Map() };
  const winDrawn = useRef<(WindowRange & { keys: string[]; limited: boolean }) | null>(null);
  const winAnchor = useRef<{ el: HTMLElement; top: number } | null>(null);
  const winStick = useRef(false);
  // Notice groups are drawn whole (one window row, keyed by the first
  // member; the rest of its members' keys stand behind it).
  const winGroups = useRef<{ spans: readonly GroupSpan[]; rest: Map<string, string[]> }>({ spans: [], rest: new Map() });
  const winTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const winRaf = useRef(0);
  const [, bumpWindow] = useReducer((n: number) => n + 1, 0);
  // Older pages (lazy, as the reader nears the top): one in flight; a
  // short rest after each; the reader's own scroll asks for the check;
  // the first message in memory when the fetch went out — the page lands
  // above it, outside the window, so nothing on screen moves until the
  // window grows over it (held still, after a fling stops). A failure
  // shows "Retry" for this chat instead of trying again by itself.
  const olderBusy = useRef(false);
  const olderRest = useRef(0);
  const olderAsk = useRef(false);
  const olderHold = useRef<{ agent: string; key: string } | null>(null);
  const [olderFailed, setOlderFailed] = useState<string | null>(null);
  const olderFailedRef = useRef(olderFailed);
  olderFailedRef.current = olderFailed;
  // The keyboard moving: no fetch then.
  const motionRef = useRef(viewportMotion);
  motionRef.current = viewportMotion;
  // The top slot (spinner / Retry): once shown in this chat it keeps its
  // height, so its content coming and going never moves the rows.
  const olderSlotFor = useRef<string | null>(null);
  // The working strip's turn. The gate drops a catch-up answer that raced
  // an activity frame (the frame is newer) or a later catch-up (a late
  // `{turn:null}` must not clear a live strip).
  const [turn, drawTurn] = useState<ThreadTurn | null>(null);
  /** The turn as last received (the state, before React draws it). */
  const turnRef = useRef<ThreadTurn | null>(null);
  const setTurn = useCallback((next: (t: ThreadTurn | null) => ThreadTurn | null) => {
    turnRef.current = next(turnRef.current);
    drawTurn(turnRef.current);
  }, []);
  /** A turn of another session than this chat's (a heartbeat's, a
   *  sidecar's) is not this chat's news. */
  const elsewhere = useCallback((t: ThreadTurn | null): boolean => {
    const z = useZenStore.getState();
    const a = t?.sessionId ? z.agents.find((x) => x.id === z.agentId) : undefined;
    return !!a && otherSession(a, z.activity, isOverlayExtraAddr(a.addr), z.chatSessions, t!.sessionId!);
  }, []);
  const catchUps = useRef(createCatchUpGate());
  const turnFrames = useRef(0);
  const readTurnRef = useRef<(() => Promise<void>) | null>(null);
  // Needs you: the turn and the agent's session as one answer
  // (needsYouWatch), the same the lists and the header's badge show.
  const activity = useZenStore((s) => (s.agentSource === "live" ? s.activity : null));
  const chatSessions = useZenStore((s) => s.chatSessions);
  const listed = useMemo(
    () =>
      agent && activity && !threadGroupId && !sharedRoom
        ? rowEvidence(agent, activity, isOverlayExtraAddr(agent.addr), chatSessions)
        : null,
    [agent, activity, chatSessions, threadGroupId, sharedRoom]
  );
  const heldAtPrompt = deliveryOn && thread.some((m) => m.delivery?.state === "held_at_prompt");
  const checked = useNeedsYouWatch({
    chat: source === "live" && threadAddr && !threadGroupId && !sharedRoom ? `${zenServer}|${threadAddr}` : "",
    on: turnNeedsYou(turn) || listed?.display === "waiting" || heldAtPrompt,
    row: agent,
    turn: () => turnRef.current,
    readTurn: async () => readTurnRef.current?.(),
    frames: () => turnFrames.current,
    held: heldAtPrompt,
    doubt: doubtedWait(turn, listed),
  });
  const seenRow = useMemo(() => newerEvidence(listed, checked), [listed, checked]);
  const shownTurn = useMemo(() => settledTurn(turn, seenRow), [turn, seenRow]);
  // The header's badge says what the strip says.
  const stripNeedsYou = turnNeedsYou(shownTurn);
  const onNeedsYouRef = useRef(onNeedsYou);
  onNeedsYouRef.current = onNeedsYou;
  useEffect(() => {
    if (!stripNeedsYou) return;
    onNeedsYouRef.current?.(true);
    return () => onNeedsYouRef.current?.(false);
  }, [stripNeedsYou]);
  // The agent posted here after it stopped at a prompt: it isn't stopped.
  const postedAt = useMemo(() => newestPostAt(thread, threadAddr), [thread, threadAddr]);
  useEffect(() => {
    if (!postedAt || !seenRow?.sids.length || !notePost(zenServer, seenRow.sids, postedAt)) return;
    const z = useZenStore.getState();
    z.commitActivityMirror();
    void z.refreshActivity();
  }, [postedAt, seenRow, zenServer]);
  const addrRef = useRef(threadAddr);
  addrRef.current = threadAddr;
  const liveRef = useRef<OverlayLiveHandle | null>(null);
  // Viewing frames go to the ROOM's server (the overlay socket's own).
  const serverId = zenServer || null;
  const hubViewing = useZenScope().supports(FEATURE_HUB_VIEWING);
  const typingOnRef = useRef(typingOn);
  typingOnRef.current = typingOn;
  const typing = useThreadTyping({
    on: typingOn,
    roomKey: `${zenServer}|${conversationId ?? ""}`,
    me: roomScope.username(),
  });
  const typingRef = useRef(typing);
  typingRef.current = typing;
  const typingNames = typing.names;
  // A catch-up read (not a live frame) brought someone's message: their
  // shown name clears too.
  const newestMsg = thread.length ? thread[thread.length - 1] : null;
  useEffect(() => {
    if (!newestMsg || newestMsg.mine || newestMsg.pending || !typingOnRef.current) return;
    typingRef.current.notePost({ login: "", kind: "", from: newestMsg.from });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [newestMsg?.id]);
  // Our own typing: at most one frame per 8 s, from the person's input
  // in the field only (ThreadDraftComposer's onType), with words in it.
  // No stop frame, nothing on blur.
  const typingSent = useRef<TypingSent>({});
  useEffect(() => {
    typingSent.current = {};
  }, [zenServer, conversationId, threadAddr]);
  const onComposerType = (text: string) => {
    if (!typingOnRef.current || !canSend) return;
    const addr = (addrRef.current || "").trim();
    if (!addr) return;
    const tick = threadTypingTick(typingSent.current, addr, text, Date.now());
    if (!tick.send) return;
    if (liveRef.current?.sendTyping?.(addr)) typingSent.current = tick.sent;
  };
  const viewingAllowed = useNotifyPrefsStore(
    (s) => !!serverId && s.threadPush[serverId] === true
  );
  useEffect(() => {
    if (serverId && !sharedRoom) void useNotifyPrefsStore.getState().probe(serverId);
  }, [serverId, sharedRoom]);
  // Files on Thread messages (K2 0.46.1 `thread-attachments-v1`): chips
  // only when the room's server lists the feature; a tap opens the file
  // through that server (the scope captured at the tap).
  const filesOn = useThreadFilesOn(roomScope);
  const imagesOn = useThreadFilesOn(roomScope, FEATURE_THREAD_IMAGES);
  const imagesSource = useMemo<ThreadImagesSource>(
    () => ({ scope: roomScope, addr: threadAddr || null, conversationId: conversationId || null }),
    [roomScope, threadAddr, conversationId]
  );
  const [openFile, setOpenFile] = useState<OpenAttachment | null>(null);
  useOnExternalOpen(() => setOpenFile(null));
  useEffect(() => {
    setOpenFile(null);
  }, [agentId, zenServer]);
  function openAttachment(m: ThreadMessage, a: ThreadAttachment) {
    if (!m.id || m.pending || m.failed || groupId) return;
    const scope = zenScope();
    const pictures = isImageAttachment(a)
      ? (m.files ?? []).filter((f) => attachmentOpenable(f) && isImageAttachment(f))
      : [];
    setOpenFile({
      scope,
      ref: { addr: threadAddr, conversationId, id: m.id },
      file: a,
      gallery: pictures.length > 1 ? pictures : undefined,
    });
  }

  function setFollowing(on: boolean) {
    following.current = on;
    if (on) setNewBelow(false);
  }

  /** Jump to the newest now (a scroll the reader did not make). */
  function stick(el: HTMLElement) {
    stickToNewest(el);
    // At the newest now, whether or not a scroll event follows (the
    // "Jump to bottom" pill reads this).
    setAtNewest(true);
    ownTop.current = el.scrollTop;
    lastTop.current = el.scrollTop;
  }

  /** While following: stick now, and again next frame for late layout
   *  (markdown, code highlighting, images). Refs only — safe to call
   *  from the ResizeObserver set up on mount. */
  function follow() {
    const el = scrollerRef.current;
    if (!el || !following.current || pendingAnchor.current || interactiveRef.current) return;
    stick(el);
    if (typeof requestAnimationFrame !== "function") return;
    cancelAnimationFrame(followRaf.current);
    followRaf.current = requestAnimationFrame(() => {
      const cur = scrollerRef.current;
      if (cur && following.current && !pendingAnchor.current && !interactiveRef.current) {
        stick(cur);
      }
    });
  }

  /** The composer gap changed (keyboard focus / blur): the scroller's
   *  spacer has its new height already. Following, re-stick once and play
   *  the move on the keyboard's timing (easeGapShift) — no per-frame
   *  sticking or layout. */
  function followGap() {
    const el = scrollerRef.current;
    if (!el || !following.current || pendingAnchor.current || interactiveRef.current) return;
    const before = lastTop.current;
    follow();
    easeGapShift(contentRef.current, el.scrollTop - before);
  }

  /** Agent messages arrived while following (a live frame, a read, a
   *  delta, a catch-up): rather than snap, the list stays where it was and
   *  glides up by what came in, as each new row fades in and rises
   *  (iMessage). Reduced motion: just the newest, in place. */
  function arrive(el: HTMLElement, keys: string[]) {
    lastArrivalAt.current = Date.now();
    const before = el.scrollTop;
    follow();
    if (prefersReducedMotion() || interactiveRef.current || pendingAnchor.current) return;
    const moved = el.scrollTop - before;
    // A big batch: at most a screenful of travel (still one smooth move).
    const cap = Math.max(el.clientHeight, 1);
    const dy = Math.max(-cap, Math.min(cap, moved));
    if (Math.abs(dy) >= 1) glider.shift(dy, { motion: incomingMotion() });
    const want = new Set(keys);
    const content = contentRef.current;
    if (!content) return;
    fadeInRows(
      Array.from(content.querySelectorAll<HTMLElement>("[data-thread-msg]")).filter((r) =>
        want.has(r.getAttribute("data-row-key") ?? "")
      )
    );
  }

  useLayoutEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const keyOf = (m: ThreadMessage | undefined) =>
      m ? m.id || `seq-${m.seq ?? ""}` : null;
    const first = keyOf(thread[0]);
    const lastMsg = thread[thread.length - 1];
    const last = keyOf(lastMsg);
    const agentChanged = agentId !== prevAgent.current;
    const opened = agentChanged || prevFirst.current == null;
    if (pendingAnchor.current) {
      restoreTopMessage(el, pendingAnchor.current);
      ownTop.current = el.scrollTop;
      lastTop.current = el.scrollTop;
      pendingAnchor.current = null;
    } else if (opened) {
      // A push-tap seq lands after this (useThreadFocusSeq): no following
      // over it until the reader comes back to the bottom.
      glider.cancel();
      setNewBelow(false);
      following.current = focusSeq == null;
      setAtNewest(true);
      stick(el);
      follow();
    } else if (following.current) {
      const before = committedRows.current;
      const fresh =
        before && before.agent === agentId
          ? arrivedRows(
              rows.map((r) => ({ key: r.key, own: r.out != null })),
              before.keys
            )
          : [];
      if (fresh.length) arrive(el, fresh.map((r) => r.key));
      else follow();
    } else if (
      lastMsg &&
      last !== prevLast.current &&
      !lastMsg.mine &&
      !lastMsg.pending &&
      focusSeq == null
    ) {
      // Reading history: never yank. Offer the jump instead. (A push tap
      // still looking for its message: that arrival is where it lands.)
      // Count what arrived (several can land in one update): "N new
      // messages" from two (K2 desktop, 2026-11-11).
      const prevIdx = thread.findIndex((m) => keyOf(m) === prevLast.current);
      const fresh = prevIdx >= 0 ? thread.slice(prevIdx + 1).filter((m) => !m.mine && !m.pending) : [];
      const arrived = prevIdx >= 0 ? fresh.length : 1;
      for (const m of fresh) if (m.id) unseenArrivals.current.ids.add(m.id);
      setNewCount((c) => c + Math.max(1, arrived));
      setNewBelow("message");
    }
    prevAgent.current = agentId;
    prevFirst.current = first;
    prevLast.current = last;
  }, [thread, agentId, source]);

  /** The composer block resized (typing a line, chips, the label line,
   *  drawer room, keyboard gap): the scroller's bottom padding moves with it.
   *  Following: the newest stays right above the field. Reading history:
   *  the reader's viewport stays where it was (no jump). */
  // Where the composer's top sits in its bar: read again when rows over
  // the field come or go and when the block resizes. Not laid out (tests):
  // the field's place with no rows.
  useLayoutEffect(() => {
    const bar = dockRef.current?.querySelector<HTMLElement>('[data-testid="composer-bar"]') ?? null;
    setComposerTop(composerTopGap(bar) ?? COMPOSER_FIELD_TOP_PX);
  }, [composerPx, rowsAboveField]);

  function composerResized(px: number) {
    const prev = composerPxRef.current;
    composerPxRef.current = px;
    setComposerPx(px);
    if (prev == null || prev === px) return;
    const el = scrollerRef.current;
    if (!el || pendingAnchor.current) return;
    if (following.current) {
      follow();
      return;
    }
    const top = lastTop.current;
    if (Math.abs(el.scrollTop - top) > 1) {
      el.scrollTop = top;
      ownTop.current = el.scrollTop;
      lastTop.current = el.scrollTop;
    }
  }

  // A push-tap seq: hold off following while it lands. Once it has (or
  // was given up on) follow again only if the view sits at the bottom.
  useLayoutEffect(() => {
    if (focusSeq != null) {
      following.current = false;
      return;
    }
    const el = scrollerRef.current;
    if (el && !following.current && !pendingAnchor.current && nearNewest(el)) {
      setFollowing(true);
    }
  }, [focusSeq]);

  // Anything else that changes height while following — late
  // markdown/images in the last bubbles; the keyboard, composer or the
  // drawer's padding resizing the column — sticks.
  useEffect(() => {
    const el = scrollerRef.current;
    const content = contentRef.current;
    if (!el || !content || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => follow());
    ro.observe(content);
    ro.observe(el);
    return () => {
      ro.disconnect();
      if (typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(followRaf.current);
      }
    };
  }, []);

  // Progressive first paint: the rest of the messages on the next idle
  // frame. Pinned to the bottom it stays there; a reader who already
  // scrolled keeps the message under their eye.
  useEffect(() => {
    if (!limited) return;
    const id = agentId;
    let t: ReturnType<typeof setTimeout> | null = null;
    const widen = () => {
      const el = scrollerRef.current;
      if (el && !following.current && !pendingAnchor.current) {
        pendingAnchor.current = captureTopMessage(
          el,
          Array.from(el.querySelectorAll<HTMLElement>("[data-thread-msg]"))
        );
      }
      setExpandedFor(id);
    };
    const raf =
      typeof requestAnimationFrame === "function"
        ? requestAnimationFrame(() => {
            t = setTimeout(widen, 0);
          })
        : null;
    if (raf == null) t = setTimeout(widen, 0);
    return () => {
      if (raf != null && typeof cancelAnimationFrame === "function") cancelAnimationFrame(raf);
      if (t) clearTimeout(t);
    };
  }, [limited, agentId]);
  const wasLimited = useRef(false);
  useLayoutEffect(() => {
    const was = wasLimited.current;
    wasLimited.current = limited;
    if (!was || limited) return;
    const el = scrollerRef.current;
    if (!el) return;
    if (pendingAnchor.current) {
      restoreTopMessage(el, pendingAnchor.current);
      ownTop.current = el.scrollTop;
      lastTop.current = el.scrollTop;
      pendingAnchor.current = null;
    } else if (following.current) {
      stick(el);
      follow();
    }
  }, [limited]);

  // Push tap `?seq=`: land on that message (after the stick above).
  // Not found (or never came): back to the newest, following again.
  const highlightSeq = useThreadFocusSeq(scrollerRef, () => {
    const el = scrollerRef.current;
    if (!el || pendingAnchor.current) return;
    setFollowing(true);
    stick(el);
  });

  // "See more" (MessageFold): which long messages are open, kept while this
  // chat is open (a row the render window drops comes back as it was). A
  // fold opening stops the follow, so the list doesn't stick to the newest
  // under the reader; folding back at the bottom follows again.
  const foldHostRef = useRef<FoldHost | null>(null);
  if (!foldHostRef.current) {
    foldHostRef.current = createFoldHost({
      scroller: () => scrollerRef.current,
      unfollow: () => {
        following.current = false;
      },
      refollow: () => {
        const el = scrollerRef.current;
        if (el && !pendingAnchor.current && useZenStore.getState().threadFocusSeq == null && nearNewest(el)) {
          following.current = true;
          setNewBelow(false);
        }
      },
      ownScroll: (el) => {
        ownTop.current = el.scrollTop;
        lastTop.current = el.scrollTop;
      },
    });
  }
  const foldHost = foldHostRef.current;
  const foldChat = `${zenServer}\n${agentId}\n${groupId}`;
  const foldChatRef = useRef(foldChat);
  if (foldChatRef.current !== foldChat) {
    foldChatRef.current = foldChat;
    foldHost.open.clear();
  }
  // Notice groups (noticeGroups.ts): which are open, for this view only
  // (never saved; each starts closed), by the first member's row key.
  const [openGroups, setOpenGroups] = useState<{ chat: string; ids: ReadonlySet<string> }>(() => ({
    chat: foldChat,
    ids: new Set(),
  }));
  const openGroupIds = openGroups.chat === foldChat ? openGroups.ids : EMPTY_IDS;
  const foldChatNow = useRef(foldChat);
  foldChatNow.current = foldChat;
  const setGroupOpen = useCallback((id: string, open: boolean | "toggle") => {
    setOpenGroups((prev) => {
      const chat = foldChatNow.current;
      const ids = new Set(prev.chat === chat ? prev.ids : []);
      const next = open === "toggle" ? !ids.has(id) : open;
      if (next === ids.has(id) && prev.chat === chat) return prev;
      if (next) ids.add(id);
      else ids.delete(id);
      return { chat, ids };
    });
  }, []);
  const toggleGroup = useCallback((id: string) => setGroupOpen(id, "toggle"), [setGroupOpen]);

  // Typing is written to storage after a short quiet; leaving the chat or
  // the app going to the background writes it now.
  useEffect(() => {
    const flush = () => useComposerDrafts.getState().flush();
    const onVis = () => {
      if (document.visibilityState === "hidden") flush();
    };
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("pagehide", flush);
    return () => {
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("pagehide", flush);
      flush();
    };
  }, []);

  useLayoutEffect(() => {
    setAttachments([]);
    setReplyTo(null);
    setAttachError(null);
    setSharedNotice(null);
    setFly(null);
    setOlderFailed(null);
    olderHold.current = null;
    olderAsk.current = false;
    glider.cancel();
  }, [agentId]);

  useEffect(() => {
    setTurn(() => null);
  }, [agentId, conversationId, threadGroupId]);

  // A shared conversation's post K2 did not take for one of its limits
  // (the agent still answering, the 10 s, the day's, the length): its
  // words go back into an empty field (with the reply they were part of)
  // and the bubble goes; the reason stays on the label (sendError).
  useEffect(() => {
    if (!sharedRoom) return;
    for (const o of outgoing) {
      if (o.status !== "failed" || !o.sharedCode) continue;
      if ((draftApi.current?.get() ?? "").trim()) continue;
      const reply = parseThreadReply(o.text);
      draftApi.current?.set(reply ? reply.rest : o.text);
      if (reply && reply.seq > 0) {
        const m = thread.find((x) => x.seq === reply.seq);
        if (m) setReplyTo({ id: m.id, seq: reply.seq, from: reply.from, text: reply.quote, part: reply.part });
      }
      useZenStore.getState().dropOutgoing(o.localId);
    }
  }, [sharedRoom, outgoing, thread]);

  // The replied-to message was gone when the reply was posted: its words
  // (no reply) go back into an empty field and the bubble goes; the label
  // says "That message is gone" (sendError). With words in the field the
  // bubble stays, holding the words alone.
  useEffect(() => {
    for (const o of outgoing) {
      if (o.status !== "failed" || !o.replyGone) continue;
      if ((draftApi.current?.get() ?? "").trim() || o.files.length || o.sentFiles?.length) continue;
      draftApi.current?.set(o.text);
      useZenStore.getState().dropOutgoing(o.localId);
    }
  }, [outgoing]);

  useEffect(() => {
    if (source !== "live" && source !== "error") return;
    if (sharedRoom) {
      // No live socket for a Voice & Chat only login: a delta read every
      // few seconds while this screen is up and the app is in front (the
      // poller stops in the background and reads at once on return), and
      // the working line from each read's activity word.
      if (!sharedAddr || threadGroupId) return;
      const scope = zenScope();
      const offActivity = onSharedActivity((serverId, agent, activity) => {
        if (serverId !== scope.id || agent !== addrRef.current) return;
        const at = Date.now();
        setTurn((t) => sharedTurn(activity, t, at));
      });
      const poller = startSharedPoller({
        tick: async () => {
          // No longer shared (K2's `not_shared`): the screen says so and
          // nothing more is read until the conversation is opened again.
          if (sharedAgentGone(scope.id, addrRef.current || "")) return true;
          await useZenStore.getState().refreshOpenThread();
          return sharedLastReadOk(scope.id);
        },
        readAt: () => sharedReadAt(scope.id),
      });
      return () => {
        offActivity();
        poller.stop();
      };
    }
    let stopped = false;
    // The room's server for this socket and every catch-up (MS6/MS23).
    const scope = zenScope();
    // `GET /cli/thread/activity`: the live turn, or null. Pre-0.45 servers
    // 404 and the strip just never shows.
    const catchUpActivity = async () => {
      const addr = addrRef.current;
      if (!addr || threadGroupId) return;
      const current = catchUps.current.begin();
      try {
        const r = await getThreadActivity(scope, addr);
        if (stopped || addrRef.current !== addr || !current()) return;
        if (!r.ok) return;
        const at = Date.now();
        setTurn((t) => {
          const next = applyActivityCatchUp(t, r.data, at);
          return elsewhere(next) ? null : next;
        });
      } catch {
        /* keep the strip as it is */
      }
    };
    // Speed PRD A1: one activity read at a time; calls meanwhile (the
    // foreground, the socket's catch-up and its open, together on a
    // return) ask for one more run after it, not one each.
    let activityRun: Promise<void> | null = null;
    let activityAgain = false;
    const readActivity = (): Promise<void> => {
      if (activityRun) {
        activityAgain = true;
        return activityRun;
      }
      activityRun = (async () => {
        do {
          activityAgain = false;
          await catchUpActivity();
        } while (activityAgain && !stopped);
      })().finally(() => {
        activityRun = null;
      });
      return activityRun;
    };
    readTurnRef.current = readActivity;
    const onVis = () => {
      if (document.visibilityState === "visible") {
        void useZenStore.getState().refreshOpenThread();
        void readActivity();
      }
    };
    document.addEventListener("visibilitychange", onVis);
    if (!conversationId || threadGroupId) {
      return () => {
        stopped = true;
        readTurnRef.current = null;
        document.removeEventListener("visibilitychange", onVis);
      };
    }
    // No catch-up before the socket: onOpen fires on the first open too,
    // and the poll fallback's onNeedCatchUp covers a socket that never opens.
    // K2 0.46.8: the open chat rides the server's hub (one socket per
    // server); older servers keep the overlay socket.
    const connect = scope.supports(FEATURE_HUB_VIEWING) ? connectHubViewing : connectOverlayEvents;
    const live = (liveRef.current = connect({
      scope,
      conversationId,
      onTurn: (data) => {
        catchUps.current.frame();
        turnFrames.current += 1;
        const at = Date.now();
        setTurn((t) => {
          const next = applyActivityCatchUp(t, data, at);
          return elsewhere(next) ? null : next;
        });
      },
      onItem: (raw) => {
        // Who is typing: never a message (its `seq:0` is no position).
        if (isTypingFrame(raw)) {
          const f = parseThreadTypingFrame(raw);
          if (f && typingOnRef.current && typingFrameForThread(f, addrRef.current || "")) {
            typingRef.current.noteFrame(f);
          }
          return;
        }
        if (isActivityFrame(raw)) {
          catchUps.current.frame();
          turnFrames.current += 1;
          const at = Date.now();
          setTurn((t) => {
            const next = applyActivityFrame(t, raw, at);
            return elsewhere(next) ? t : next;
          });
          return;
        }
        if (isActivityResetFrame(raw)) {
          catchUps.current.frame();
          turnFrames.current += 1;
          const at = Date.now();
          setTurn((t) => {
            const next = applyActivityCatchUp(t, { turn: raw.activity ?? null }, at);
            return elsewhere(next) ? null : next;
          });
          return;
        }
        if (isThreadFrame(raw)) {
          // Their message landed: their typing line goes at once.
          // (A message already here coming again is only its new state.)
          const held = useZenStore.getState().thread.some((m) => m.id && m.id === (raw.doc?.id ?? raw.id));
          if (typingOnRef.current && !held) typingRef.current.notePost(threadPostAuthor(raw));
          useZenStore.getState().ingestThreadRaw(raw);
        }
      },
      onNeedCatchUp: () => {
        void useZenStore.getState().refreshOpenThread();
        void readActivity();
      },
      onOpen: () => void readActivity(),
    }));
    return () => {
      stopped = true;
      readTurnRef.current = null;
      if (liveRef.current === live) liveRef.current = null;
      live.stop();
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [source, conversationId, threadGroupId, zenServer, sharedRoom, sharedAddr]);

  // Unread (K2 0.46.1 `thread-read-v1`): this Thread's addr ↔ conversation
  // for the lists, and its read cursor while the reader is at the newest.
  useEffect(() => {
    if (zenServer && !groupId) useUnreadStore.getState().noteAddr(zenServer, threadAddr, conversationId);
  }, [zenServer, groupId, threadAddr, conversationId]);
  const readRef: RowRef | null = groupId
    ? { kind: "project", groupId }
    : threadAddr || conversationId
      ? { kind: "thread", addr: threadAddr, conversationId }
      : null;
  const readViewing = source === "live" && !cachedOnly && !covered && atNewest && focusSeq == null;
  useMarkReadWhileViewing({
    // A Voice & Chat only login never uses the Thread read route (K2
    // refuses it); its own read route is below.
    serverId: sharedRoom ? null : zenServer || null,
    rowRef: readRef,
    newestSeq: newestSeenSeq(thread, groupId ? "project" : "thread"),
    viewing: readViewing,
  });
  // Its own conversation's read marks (`voice-chat-push-v1` only): the
  // same rules, through `/cli/shared/thread/read`.
  useMarkSharedReadWhileViewing({
    serverId: sharedRoom && sharedPushSupported(roomScope) ? zenServer || null : null,
    agent: sharedAddr || null,
    newestSeq: newestSeenSeq(thread, "thread"),
    viewing: readViewing,
  });
  // A notice group's unread dot: the read cursor as this view opened
  // (reading at the newest moves the live cursor at once), plus what
  // arrived below while the reader was up. No "New" divider (K2, 11-28).
  const readEntry = useRowEntry(sharedRoom ? null : zenServer || null, readRef);
  const unreadFloor = useRef<{ chat: string; floor: number | null } | null>(null);
  if (unreadFloor.current?.chat !== foldChat && thread.length > 0) {
    unreadFloor.current = {
      chat: foldChat,
      floor: readEntry && readEntry.unread > 0 ? readEntry.lastReadSeq : null,
    };
  }
  if (unseenArrivals.current.chat !== foldChat) unseenArrivals.current = { chat: foldChat, ids: new Set() };
  const floorNow = unreadFloor.current?.chat === foldChat ? unreadFloor.current.floor : null;
  const unreadNotice = (m: ThreadMessage): boolean =>
    !m.mine &&
    ((floorNow != null && m.seq != null && m.seq > floorNow) || (!!m.id && unseenArrivals.current.ids.has(m.id)));

  // Viewing frames (K2 0.45.5 `thread-push-v1` only): while this Thread is
  // on screen the daemon holds its pushes. Older servers never get them.
  useEffect(() => {
    const apply = () =>
      liveRef.current?.setViewing(
        // On the hub the view is also what brings this chat's frames.
        (viewingAllowed || hubViewing) && !covered && document.visibilityState === "visible"
      );
    apply();
    document.addEventListener("visibilitychange", apply);
    return () => {
      document.removeEventListener("visibilitychange", apply);
      liveRef.current?.setViewing(false);
    };
  }, [viewingAllowed, hubViewing, covered, source, conversationId, threadGroupId, zenServer]);

  const scrollRoom = useRef<{ dropNow(): void } | null>(null);
  // Keyboard open/close on the compositor (FLIP; mobile chat kit). After
  // an interactive drag the finger owns the scroll: only the composer
  // plays, the list is never moved or re-stuck.
  useKeyboardFlip({
    viewportHeight,
    motion: viewportMotion,
    interactive: viewportInteractive,
    scroller: () => scrollerRef.current,
    docks: () => [dockRef.current],
    list: {
      isFollowing: () => following.current,
      lastScrollTop: () => lastTop.current,
      stick: () => follow(),
      held: () => !!pendingAnchor.current,
      content: () => contentRef.current,
      beforeHide: () => scrollRoom.current?.dropNow(),
    },
  });

  // Keyboard up: real scroll range above the view (kit useScrollRoom).
  scrollRoom.current = useScrollRoom({
    viewportHeight,
    scroller: () => scrollerRef.current,
    room: () => topRoomRef.current,
    content: () => contentRef.current,
    lastScrollAt: () => lastScrollAt.current,
    onScrollWrite: (top) => {
      ownTop.current = top;
      lastTop.current = top;
    },
  });

  // Interactive dismiss: the composer copy rides the scrolled content;
  // iOS 17+ starts the drag at the composer's top (iMessage).
  useKeyboardDrag({
    scroller: () => scrollerRef.current,
    dock: () => dockRef.current,
    layer: () => dragLayerRef.current,
    composerPx: composerPx > 0 ? composerPx + 8 : 0,
  });

  // The composer's bottom gap (home indicator ↔ 8px) changes with the
  // keyboard; the list follows it once, eased on the compositor. Blur when
  // the keyboard hides on its own.
  useComposerFocusGap({
    root: () => rootRef.current,
    bar: () => rootRef.current?.querySelector<HTMLElement>('[data-testid="composer-bar"]') ?? null,
    onChange: followGap,
  });

  // A tap on the conversation (not on a link / button / chip, not a
  // scroll, not a selection) closes the keyboard (iMessage).
  useTapToDismiss({
    area: () => scrollerRef.current,
    composer: () => rootRef.current?.querySelector<HTMLElement>('[data-testid="composer-bar"]') ?? null,
  });

  // The floating header growing (sidecar line, banner) adds top padding,
  // which pushes the tail down by the same amount. Keep the newest in view.
  useLayoutEffect(() => {
    if (topInset == null) return;
    follow();
  }, [topInset]);

  // Outgoing bubbles keep the newest in view while following —
  // synchronously, before the ResizeObserver gets a say.
  const outgoingKey = outgoing.map((o) => `${o.localId}:${o.status}`).join(",");
  useLayoutEffect(() => {
    follow();
  }, [outgoingKey]);

  // The new composer padding is in the DOM now: stick to it before paint.
  useLayoutEffect(() => {
    follow();
  }, [composerPx]);

  // The working drawer opening, growing (tap), shrinking or closing
  // changes the scroller's bottom padding (at once, not eased), not its
  // content: following, the tail sticks and the list glides the
  // difference (listGlide). Folding away with no reply yet, the list
  // holds still briefly for it, so the reply's glide takes both in one
  // motion (no jump up, drift down); a glide already running takes it in.
  const coverRef = useRef(drawerCover);
  useLayoutEffect(() => {
    const prev = coverRef.current;
    coverRef.current = drawerCover;
    const el = scrollerRef.current;
    if (!el || prev === drawerCover) return;
    if (!following.current || pendingAnchor.current || interactiveRef.current) return;
    const before = lastTop.current;
    follow();
    const dy = el.scrollTop - before;
    if (prefersReducedMotion() || !(Math.abs(dy) >= 1)) return;
    if (glider.moving()) {
      glider.shift(dy, { motion: incomingMotion() });
    } else if (dy < 0 && Date.now() - lastArrivalAt.current > ARRIVAL_RECENT_MS) {
      glider.shift(dy, { motion: drawerMotion(), holdMs: REPLY_FOLD_MS });
    } else {
      glider.shift(dy, { motion: drawerMotion() });
    }
  }, [drawerCover]);

  function queueFiles(files: File[]) {
    if (!files.length) return;
    if (!canAttach) {
      setAttachError(ATTACH_UNAVAILABLE);
      return;
    }
    setAttachError(null);
    setAttachments((prev) => {
      const { next, error } = addAttachments(prev, files, AGENT_ATTACH_LIMITS);
      if (error) setAttachError(error);
      return next;
    });
  }

  /** Fetch the next older page (the lazy load, or Retry's tap). */
  async function fetchOlder() {
    if (olderBusy.current || !canPageOlder(useZenStore.getState())) return;
    const agent = agentId;
    const first = winDrawn.current?.keys[0];
    olderBusy.current = true;
    olderHold.current = first ? { agent, key: first } : null;
    setOlderFailed(null);
    const before = useZenStore.getState().thread.length;
    let result: LoadEarlierResult = "skipped";
    try {
      result = await useZenStore.getState().loadEarlier();
    } finally {
      olderBusy.current = false;
      olderRest.current = Date.now() + OLDER_COOLDOWN_MS;
      // Nothing landed above it: nothing to hold.
      if (result !== "loaded" || useZenStore.getState().thread.length === before) {
        olderHold.current = null;
      }
    }
    if (result === "failed" && useZenStore.getState().agentId === agent) setOlderFailed(agent);
  }

  /** The reader (not our own scroll) is near the top of everything in
   *  memory, scrolled up, and the server has more: fetch it. Not while
   *  following, during a glide, a send, a push-tap landing, an anchor
   *  restore or keyboard motion; not on the progressive first paint;
   *  not again after a failure (Retry). */
  function maybeLoadOlder() {
    const el = scrollerRef.current;
    const view = winDrawn.current;
    if (!el || !view || view.limited || view.lo > 0 || !view.keys.length) return;
    if (following.current || olderBusy.current || Date.now() < olderRest.current) return;
    if (olderFailedRef.current === agentId) return;
    if (
      pendingAnchor.current ||
      interactiveRef.current ||
      motionRef.current ||
      flyBusy.current ||
      focusSeqRef.current != null ||
      glider.moving() ||
      glider.holding()
    ) {
      return;
    }
    if (!canPageOlder(useZenStore.getState())) return;
    const first = windowRows()[0];
    const ch = el.clientHeight;
    if (!first || !(ch > 0)) return;
    const st = el.scrollTop;
    const y = first.getBoundingClientRect().top - el.getBoundingClientRect().top + st;
    if (y <= st - OLDER_PREFETCH_SCREENS * ch) return;
    void fetchOlder();
  }
  const olderCheckRef = useRef(maybeLoadOlder);
  olderCheckRef.current = maybeLoadOlder;

  /** Deliver, or queue while the room's server is down (auto reconnect):
   *  a send that failed because the server did not answer waits too. */
  async function deliver(localId: string) {
    const server = zenScope().id;
    if (shouldQueueSend(server)) {
      queueSend(localId);
      return;
    }
    await deliverNow(localId);
    requeueIfUnreachable(server, localId);
  }

  /** Upload what is left of an outgoing message's files, then POST it.
   *  Any failure leaves its bubble "Not sent" (retry / put back). */
  async function deliverNow(localId: string) {
    const store = useZenStore.getState;
    const entry = store().outbox.find((o) => o.localId === localId);
    if (!entry) return;
    store().patchOutgoing(localId, { status: "sending", error: null });
    const failed = (error: string) =>
      store().patchOutgoing(localId, { status: "failed", error });
    let paths: (string | null)[] = [...entry.paths];
    if (entry.files.length) {
      if (!entry.attachWorkspace || !entry.attachDir) {
        failed(ATTACH_UNAVAILABLE);
        return;
      }
      const up = await uploadAttachments(
        entry.files,
        paths,
        agentAttachUpload(zenScope(), entry.attachWorkspace, entry.attachDir),
        {
          // Uploads outlived the room: never upload to another server.
          before: () => {
            const s = store();
            return threadRoomKey(zenScope().id, s.threadGroupId, s.threadAddr) !== entry.roomKey ? "Not sent" : null;
          },
          onUploaded: (_, refs) => store().patchOutgoing(localId, { paths: refs }),
        }
      );
      if (!up.ok) {
        failed(up.error);
        return;
      }
      paths = up.refs;
    }
    const uploaded = paths.filter((p): p is string => !!p);
    // K2 0.46.3: a Thread on a server with `thread-attachments-v1` takes
    // the files as real attachments (workspace-relative paths), not their
    // quoted paths in the text. Project chats and older servers: as before.
    // Files sent again (Retry on "Not delivered") are in the workspace
    // already. Never without them: no files route here, not sent.
    const again = entry.sentFiles?.map((f) => f.path);
    if (again?.length && (!filesOn || store().threadGroupId)) {
      failed(ATTACH_UNAVAILABLE);
      return;
    }
    const asAttachments =
      again?.length ? again : filesOn && !store().threadGroupId ? workspaceRelative(uploaded, entry.attachDir) : null;
    if (asAttachments) {
      await store().sendThread(entry.text, { localId, attachments: asAttachments });
    } else {
      await store().sendThread(attachmentSendBody(entry.text, uploaded), { localId });
    }
  }

  // Sends queued while the server was down go out once it is back.
  useQueuedSendFlush(zenServer, roomKey, deliver);

  /** Send tap: clear the field at once (focus and keyboard stay), show
   *  the bubble "Sending…", fly the text into it, deliver behind it. */
  function onSend() {
    if (!canSend) return;
    const text = draftApi.current?.get() ?? "";
    const files = attachments;
    if (!text.trim() && !files.length) return;
    const st = useZenStore.getState();
    if (sendInFlight(st.outbox, st.thread, roomKey)) return;
    if (files.length && (!canAttach || !attachWorkspace || !attachDir)) {
      setAttachError(ATTACH_UNAVAILABLE);
      return;
    }
    if (sharedRoom) {
      // Over 2000 characters, or inside the 10 s / the day's limit: say so
      // and keep the words in the field (nothing is sent).
      const held = sharedPreSendNotice(
        text,
        sharedPostAt(zenServer),
        sharedPostWaitCode(zenServer),
        Date.now(),
        agent?.name || threadAddr || ""
      );
      if (held) {
        setSharedNotice(held.notice);
        return;
      }
      setSharedNotice(null);
    }
    onComposerInput?.();
    // Where the text sits now, before it is cleared (the FLIP "first"):
    // the field's text box and the text as drawn there; or the chips.
    const chipsFont = fontPxOf(chipsRef.current?.firstElementChild);
    const chipsRect = text.trim() ? null : rectOf(chipsRef.current);
    const flySource: FlySource | null = text.trim()
      ? flySourceOfField(composerRef.current)
      : chipsRect
        ? { rect: chipsRect, fontPx: Number.isFinite(chipsFont) ? chipsFont : 17 }
        : null;
    // The newest row's top now: after the new row is in, how far it moved.
    const rowsNow = scrollerRef.current?.querySelectorAll<HTMLElement>("[data-thread-msg]");
    const lastRow = rowsNow && rowsNow.length ? rowsNow[rowsNow.length - 1] : null;
    const anchorRect = rectOf(lastRow);
    const anchor = lastRow && anchorRect ? { el: lastRow, top: anchorRect.top } : null;
    // The first URL's card as shown, nothing for one dropped, else a fetch
    // on Send (capped, zenStore). Read before the field clears.
    const linkPreview = linkPreviewOn ? sendIntent(text, linkCardRef.current, linkDroppedRef.current) : undefined;
    draftApi.current?.set("");
    setAttachments([]);
    setAttachError(null);
    setLinkCard(null);
    setLinkDropped(null);
    const reply = replyTo;
    setReplyTo(null);
    const asReply = !!reply && !!text.trim();
    const localId = st.queueOutgoing({
      text: asReply && reply ? formatThreadReply(reply, text) : text.trim(),
      files,
      attachWorkspace: files.length ? attachWorkspace : null,
      attachDir: files.length ? attachDir : null,
      ...replyFields(reply && asReply ? reply : null, st.thread),
      ...(linkPreview ? { linkPreview } : {}),
    });
    // "Recent agents first": this phone spoke to this agent just now.
    // Project chats are not rows in the Agents or Home lists.
    if (!groupId) useRecentFirstStore.getState().markSent(recentSentKey(zenServer, { addr: threadAddr }));
    // "Jump to newest when I send" off, reading earlier messages: keep the
    // place; the send lands below (faded in, no flight) with "Sent ↓".
    if (!following.current && !useJumpOnSendStore.getState().on) {
      setFly({ localId, source: null, fade: true, anchor: null, stay: true });
      setNewBelow((cur) => cur || "sent");
      composerRef.current?.focus({ preventScroll: true });
      void deliver(localId);
      return;
    }
    const reduced = prefersReducedMotion();
    const canFly =
      !reduced &&
      flySource != null &&
      typeof Element !== "undefined" &&
      typeof Element.prototype.animate === "function";
    setFly({
      localId,
      source: canFly ? flySource : null,
      fade: !canFly,
      anchor: canFly ? anchor : null,
    });
    // The reader just spoke: the agent's reply must come into view.
    setFollowing(true);
    const view = winDrawn.current;
    if (view && view.hi < view.keys.length) setWindow(null, false);
    composerRef.current?.focus({ preventScroll: true });
    void deliver(localId);
  }

  /** "New message ↓": glide to the newest and follow again. WKWebView can
   *  drop a smooth scroll that a layout change interrupts, so if it has
   *  not reached the newest after the glide, jump the rest. */
  function onNewBelow() {
    const el = scrollerRef.current;
    // Following again, but the pill leaves after this tap, not inside it
    // (PILL_LEAVE_MS).
    following.current = true;
    setPillLeaving(true);
    window.setTimeout(() => {
      if (!following.current) return;
      setNewBelow(false);
      // Arrived: "Jump to bottom" has nothing left to say, scroll event or not.
      const cur = scrollerRef.current;
      if (cur && nearNewest(cur)) setAtNewest(true);
    }, PILL_LEAVE_MS);
    if (!el) return;
    // The newest are not drawn (the reader went far up): the window moves
    // back to them and the view jumps there.
    const view = winDrawn.current;
    if (view && view.hi < view.keys.length) {
      winStick.current = true;
      setWindow(null, false);
      return;
    }
    if (typeof el.scrollTo === "function" && !prefersReducedMotion()) {
      el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
      window.setTimeout(() => {
        const cur = scrollerRef.current;
        if (cur && following.current && !nearNewest(cur)) stick(cur);
      }, NEW_BELOW_SETTLE_MS);
    } else {
      stick(el);
    }
  }

  function onRetry(localId: string) {
    const st = useZenStore.getState();
    if (sendInFlight(st.outbox, st.thread, roomKey)) return;
    void deliver(localId);
  }

  /** Retry on "Not delivered": all of it as a new message, through the
   *  normal send (a new id, the same reply). The failed one stays. One tap,
   *  one message: the outbox entry itself takes the button away. */
  function onResend(m: ThreadMessage) {
    const st = useZenStore.getState();
    if (!canSend || sendInFlight(st.outbox, st.thread, roomKey)) return;
    if (resendTaken(zenServer, m.id, st.outbox, useResentStore.getState().keys)) return;
    const plan = resendPlan(m, { filesOn, linkPreviewOn });
    if (!plan) return;
    onComposerInput?.();
    const rowsNow = scrollerRef.current?.querySelectorAll<HTMLElement>("[data-thread-msg]");
    const lastRow = rowsNow && rowsNow.length ? rowsNow[rowsNow.length - 1] : null;
    const anchorRect = prefersReducedMotion() ? null : rectOf(lastRow);
    const localId = st.queueOutgoing({ ...plan, resendOf: m.id });
    useRecentFirstStore.getState().markSent(recentSentKey(zenServer, { addr: threadAddr }));
    if (!following.current && !useJumpOnSendStore.getState().on) {
      setFly({ localId, source: null, fade: true, anchor: null, stay: true });
      setNewBelow((cur) => cur || "sent");
    } else {
      // No composer to fly from: it fades in as the list glides up for it.
      setFly({ localId, source: null, fade: true, anchor: lastRow && anchorRect ? { el: lastRow, top: anchorRect.top } : null });
      setFollowing(true);
      const view = winDrawn.current;
      if (view && view.hi < view.keys.length) setWindow(null, false);
    }
    void deliver(localId);
  }

  /** "Not sent" → back into an empty composer (the bubble goes). */
  function onRestore(o: OutgoingMessage) {
    if ((draftApi.current?.get() ?? "").trim() || attachments.length) return;
    draftApi.current?.set(o.text);
    setAttachments(o.files);
    useZenStore.getState().dropOutgoing(o.localId);
    composerRef.current?.focus({ preventScroll: true });
  }

  const flyKey = fly ? fly.localId : "";
  const flyBusy = useRef(false);
  flyBusy.current = fly != null;

  /** Draw another window (null: the newest WINDOW_ROWS). `hold`: keep the
   *  row under the reader's eye where it is. */
  function setWindow(win: ThreadWindow | null, hold: boolean) {
    winRef.current = win ? { agent: agentId, win } : null;
    winAnchor.current = hold ? captureWindowAnchor() : null;
    bumpWindow();
  }

  function windowRows(): HTMLElement[] {
    const content = contentRef.current;
    return content ? Array.from(content.querySelectorAll<HTMLElement>("[data-win-row]")) : [];
  }

  /** The first drawn row still (partly) on screen, by layout offset. */
  function captureWindowAnchor(): { el: HTMLElement; top: number } | null {
    const el = scrollerRef.current;
    if (!el) return null;
    const top = el.getBoundingClientRect().top;
    for (const r of windowRows()) {
      if (r.getBoundingClientRect().bottom > top + 1) return { el: r, top: r.offsetTop };
    }
    return null;
  }

  /** Rows leaving the window: remember what each adds to the list. A notice
   *  group's height is its first member's; the others add nothing. */
  function rememberHeights(leaving: HTMLElement[]) {
    const px = measureRows(leaving);
    leaving.forEach((r, i) => {
      const key = winKeyOf(r);
      if (!key) return;
      winHeights.current.px.set(key, px[i]);
      for (const k of winGroups.current.rest.get(key) ?? []) winHeights.current.px.set(k, 0);
    });
  }

  /** Grow or shrink the window to what the reader is near. `idle`: no
   *  scroll for a while — rows may also leave. "busy": try again later. */
  function reconcileWindow(idle: boolean): "busy" | "done" {
    const el = scrollerRef.current;
    const view = winDrawn.current;
    if (!el || !view || view.limited || !view.keys.length) return "done";
    if (
      pendingAnchor.current ||
      interactiveRef.current ||
      flyBusy.current ||
      focusSeqRef.current != null ||
      glider.moving() ||
      glider.holding()
    ) {
      return "busy";
    }
    const { keys, lo, hi } = view;
    const len = keys.length;
    const drawn = windowRows();
    if (!drawn.length) return "done";
    const indexOf = (r: HTMLElement) => keys.indexOf(winKeyOf(r) ?? "");
    if (following.current) {
      if (hi < len) {
        // Back at the newest: draw through it.
        winStick.current = true;
        setWindow(pinWindow(keys, { lo, hi: len }), false);
        return "done";
      }
      if (hi - lo <= WINDOW_ROWS) return "done";
      // Past the most ever drawn (a burst of arrivals): trim now.
      if (!idle && hi - lo <= WINDOW_MAX_ROWS) return "busy";
      // The oldest drawn drop off, far above the view (a notice group
      // whole: never half of one).
      const raw = Math.max(0, len - WINDOW_ROWS);
      let start = snapPast(raw, winGroups.current.spans);
      // A group running to the newest stays whole, from its first member.
      if (start >= len) start = snapRange(raw, raw, winGroups.current.spans).lo;
      // Nothing above it to drop (the window already starts at a group).
      if (start <= lo) return "done";
      const leaving = drawn.filter((r) => {
        const at = indexOf(r);
        return at >= 0 && at < start;
      });
      rememberHeights(leaving);
      // Held, not re-stuck: a reader resting a little above the newest
      // (still following) must not be moved.
      setWindow(pinWindow(keys, { lo: start, hi: len }), true);
      return "done";
    }
    const ch = el.clientHeight;
    if (!(ch > 0)) return "done";
    const st = el.scrollTop;
    const scTop = el.getBoundingClientRect().top;
    const y = (r: HTMLElement) => r.getBoundingClientRect().top - scTop + st;
    const first = drawn[0];
    const last = drawn[drawn.length - 1];
    // The rows on screen: never dropped to make room (none: no limit).
    const seen: WindowRange = { lo: len, hi: 0 };
    for (const r of drawn) {
      const top = y(r);
      if (top + r.offsetHeight <= st || top >= st + ch) continue;
      const at = indexOf(r);
      if (at < 0) continue;
      seen.lo = Math.min(seen.lo, at);
      seen.hi = Math.max(seen.hi, at + 1);
    }
    /** Draw `next`; rows leaving it (the far end, past WINDOW_MAX_ROWS)
     *  leave their measured height behind. */
    const resize = (next: WindowRange) => {
      const leaving = drawn.filter((r) => {
        const at = indexOf(r);
        return at >= 0 && (at < next.lo || at >= next.hi);
      });
      rememberHeights(leaving);
      setWindow(pinWindow(keys, next), true);
    };
    // Near a drawn edge with more in memory: bring rows back first. Rows
    // never drawn (an older page; above a fresh open's window) move what
    // is on screen as they come in: mid-scroll — a fling — they wait for
    // it to stop, unless the drawn top is already close.
    if (lo > 0 && y(first) > st - WINDOW_RESPAWN_SCREENS * ch) {
      const next = growWindow({ lo, hi }, len, "top", seen);
      const heights = winHeights.current.px;
      const unmeasured = keys.slice(next.lo, lo).some((k) => !heights.has(k));
      if (!unmeasured || idle || y(first) > st - WINDOW_SETTLE_SCREENS * ch) {
        resize(next);
        return "done";
      }
    } else if (hi < len && y(last) + last.offsetHeight < st + ch + WINDOW_RESPAWN_SCREENS * ch) {
      resize(growWindow({ lo, hi }, len, "bottom", seen));
      return "done";
    }
    if (!idle) return "done";
    // Far past the view (and enough of them): they leave.
    const keepFrom = st - WINDOW_KEEP_SCREENS * ch;
    const keepTo = st + ch + WINDOW_KEEP_SCREENS * ch;
    let above = 0;
    while (above < drawn.length - 1 && y(drawn[above]) + drawn[above].offsetHeight < keepFrom) above++;
    let below = 0;
    while (below < drawn.length - 1 - above && y(drawn[drawn.length - 1 - below]) > keepTo) below++;
    if (above < WINDOW_TRIM_MIN) above = 0;
    if (below < WINDOW_TRIM_MIN) below = 0;
    if (!above && !below) return "done";
    const leaving = [...drawn.slice(0, above), ...drawn.slice(drawn.length - below)];
    rememberHeights(leaving);
    const nextLo = above ? indexOf(drawn[above]) : lo;
    const nextHi = below ? indexOf(drawn[drawn.length - 1 - below]) + 1 : hi;
    if (nextLo < 0 || nextHi <= nextLo) return "done";
    setWindow(pinWindow(keys, { lo: nextLo, hi: nextHi }), true);
    return "done";
  }
  const reconcileRef = useRef(reconcileWindow);
  reconcileRef.current = reconcileWindow;

  /** Rows leave only once scrolling has been quiet a while. A check
   *  already pending stays (frequent commits — live frames — must not
   *  keep pushing it back); it waits out the quiet itself. */
  function scheduleWindowIdle(delay = WINDOW_IDLE_MS) {
    if (winTimer.current) return;
    winTimer.current = setTimeout(() => {
      winTimer.current = null;
      const quiet = Date.now() - lastScrollAt.current;
      if (quiet < WINDOW_IDLE_MS) {
        scheduleWindowIdle(WINDOW_IDLE_MS - quiet + 10);
        return;
      }
      if (reconcileRef.current(true) === "busy") scheduleWindowIdle();
    }, delay);
  }

  useEffect(
    () => () => {
      if (winTimer.current) clearTimeout(winTimer.current);
      if (winRaf.current && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(winRaf.current);
      }
    },
    []
  );

  // The rows' callbacks: stable, so a re-render of the pane leaves
  // unchanged rows alone (ThreadRow is memoized).
  const handlers = useRef({ onRetry, onResend, onRestore, openAttachment, onStashOffer });
  handlers.current = { onRetry, onResend, onRestore, openAttachment, onStashOffer };
  const onAnswerRow = useCallback(
    (id: string, option: string) => void answerChoice(id, option),
    [answerChoice]
  );
  const onRetryRow = useCallback((id: string) => handlers.current.onRetry(id), []);
  const onResendRow = useCallback((m: ThreadMessage) => handlers.current.onResend(m), []);
  // A K2 notice's Open its terminal: this chat's agent, through the
  // header's path; none for a Voice & Chat only login (no terminals).
  const openTerminalRef = useRef(onOpenTerminal);
  openTerminalRef.current = onOpenTerminal;
  const hasTerminal = !!onOpenTerminal;
  const terminalName = agent?.name || threadAddr || undefined;
  const noticeTerminal = useMemo<NoticeTerminal>(
    () => ({
      addr: threadAddr || "",
      name: terminalName,
      open: hasTerminal ? () => openTerminalRef.current?.() : null,
      none: sharedRoom,
    }),
    [threadAddr, terminalName, hasTerminal, sharedRoom]
  );
  const onStashOfferRow = useCallback((m: ThreadMessage) => handlers.current.onStashOffer(m), []);
  const onRestoreRow = useCallback((o: OutgoingMessage) => handlers.current.onRestore(o), []);
  const onOpenFileRow = useCallback(
    (m: ThreadMessage, a: ThreadAttachment) => handlers.current.openAttachment(m, a),
    []
  );

  // FLIP "last/invert/play". The row is in its final slot (hidden while it
  // flies); the composer has already shrunk back to one empty line.
  useLayoutEffect(() => {
    if (!fly) return;
    const id = fly.localId;
    const clear = () => setFly((cur) => (cur?.localId === id ? null : cur));
    if (!fly.stay) setFollowing(true);
    const el = scrollerRef.current;
    const root = rootRef.current;
    // The cleared field (and gone chips / label) shrank the composer in
    // this same commit, but its ResizeObserver reports a frame later and
    // the padding would then ease down under a bubble already aimed. Take
    // the new height now, unanimated, so the slot is final before paint.
    // (The field snaps to one empty line in the Send commit, iMessage; with
    // the DEV `collapse` override it eases shut instead and this pads for
    // where it ends, so the bubble is aimed at its final slot either way.)
    const bar = root?.querySelector<HTMLElement>('[data-testid="composer-bar"]');
    const barPx = bar ? composerBlockHeight(bar) : 0;
    if (el && bar && barPx > 0 && barPx !== composerPxRef.current) {
      const px = barPx;
      el.style.transition = "none";
      el.style.paddingBottom = threadBottomPadding(px, bottomCover);
      void el.offsetHeight;
      el.style.transition = "";
      composerResized(px);
    }
    if (el && !fly.stay) stick(el);
    if (fly.fade || !fly.source) {
      // A Retry (a send with no text box to fly from) makes room smoothly.
      const was = fly.anchor;
      const at = el && was?.el.isConnected ? rectOf(was.el) : null;
      const by = was && at ? was.top - at.top : 0;
      if (el && Math.abs(by) >= 1 && Math.abs(by) <= el.clientHeight) glider.shift(by, { motion: incomingMotion() });
      const t = setTimeout(clear, 220);
      return () => clearTimeout(t);
    }
    const target = () => root?.querySelector<HTMLElement>('[data-fly-target="true"]') ?? null;
    const bubble = target();
    if (!root || !bubble) {
      clear();
      return;
    }
    // The list makes room as the bubble comes in, rather than jumping:
    // it glides on the bubble's curve, started once the bubble's resting
    // rect is read (glide-free).
    const a = fly.anchor;
    const now = a && a.el.isConnected ? rectOf(a.el) : null;
    const dy = a && now ? a.top - now.top : 0;
    // Through the list's glide controller: an agent message arriving
    // mid-flight folds into this glide instead of fighting it.
    const glide =
      el && Math.abs(dy) >= 1 && Math.abs(dy) <= el.clientHeight
        ? {
            content: contentRef.current,
            dy,
            run: (d: number, motion: FlyMotion) => {
              glider.shift(d, { motion });
              return () => {};
            },
          }
        : undefined;
    return runSendFly({ root, bubble, target, source: fly.source, done: clear, glide });
    // Once per send: a re-render mid-flight must not restart it.
  }, [flyKey]);

  // One list, one key per message: a send's row is keyed by its localId
  // from tap to delivered (the server's copy inherits it), so it is the
  // same element throughout — no remount, never two, never none.
  const rowKeys = landedRowKeys(outbox, thread, roomKey, landedKeys);
  // Every message in memory (runs, the receipt and arrivals look at all of
  // them); only the render window's are drawn (threadWindow.ts).
  const rows: { key: string; m: ThreadMessage; out: OutgoingMessage | null }[] = [];
  const threadKeys: string[] = [];
  for (let i = 0; i < thread.length; i++) {
    const m = thread[i];
    const key = rowKeys.get(m.id) ?? (m.id || `seq-${m.seq ?? i}`);
    threadKeys.push(key);
    rows.push({ key, m, out: null });
  }
  for (const o of outgoing) rows.push({ key: o.localId, m: outgoingBubble(o), out: o });

  // Notice groups (noticeGroups.ts): 3+ same-family K2 notices in a row
  // fold into one row. Over the whole loaded list, before the window, so
  // the window never cuts one.
  // The agent's own Thread only (K2 Design): a project chat (groupId) and
  // a shared agent's conversation never fold; their notices draw as today.
  const viewerLogin = roomScope.username();
  const foldOn = !groupId && !sharedRoom;
  usePhoneClock24(); // the key below has it: draw again when it changes
  const day = timeLookKey();
  const noticeFold = useMemo(() => {
    const notices = thread.map((m) => (foldOn ? drawnNotice(m, noticesOn) : null));
    const items = foldNotices(notices, viewerLogin ? [viewerLogin] : []);
    const groups = new Map<number, { end: number; words: GroupWords; span: SystemSpan | null }>();
    for (const it of items) {
      if (it.kind !== "group") continue;
      const members = notices.slice(it.start, it.end) as SystemNotice[];
      groups.set(it.start, { end: it.end, words: groupWords(it.family, members), span: systemSpan(thread.slice(it.start, it.end).map((m) => m.at)) });
    }
    return { spans: groupSpans(items), groups };
    // `day`: "9:10 – 10:45 AM" becomes "Yesterday …" when the day turns.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [thread, noticesOn, viewerLogin, foldOn, day]);
  // Each row's group start (-1: none), and the keys behind each group.
  const groupStartOf = new Int32Array(thread.length).fill(-1);
  const groupRest = new Map<string, string[]>();
  for (const s of noticeFold.spans) {
    for (let i = s.start; i < s.end; i++) groupStartOf[i] = s.start;
    groupRest.set(threadKeys[s.start], threadKeys.slice(s.start + 1, s.end));
  }
  winGroups.current = { spans: noticeFold.spans, rest: groupRest };
  // A link or search hit on a member opens its group (and the group stays
  // open once the highlight fades).
  const groupOf = (seq: number | null): string | null => {
    if (seq == null) return null;
    const at = thread.findIndex((m) => m.seq === seq);
    return at >= 0 && groupStartOf[at] >= 0 ? threadKeys[groupStartOf[at]] : null;
  };
  const landedGroup = groupOf(highlightSeq);
  useEffect(() => {
    if (landedGroup) setGroupOpen(landedGroup, true);
  }, [landedGroup, setGroupOpen]);
  const forcedOpen = new Set<string>();
  for (const id of [groupOf(focusSeq), landedGroup]) if (id) forcedOpen.add(id);
  if (selectedMsgId) {
    const at = thread.findIndex((m) => m.id === selectedMsgId);
    if (at >= 0 && groupStartOf[at] >= 0) forcedOpen.add(threadKeys[groupStartOf[at]]);
  }

  // The render window. A push-tap target outside it: drawn around it.
  if (winRef.current && winRef.current.agent !== agentId) winRef.current = null;
  let winSpec = winRef.current?.win ?? null;
  let range = resolveWindow(threadKeys, winSpec);
  if (focusSeq != null) {
    const at = thread.findIndex((m) => m.seq === focusSeq);
    if (at >= 0 && (at < range.lo || at >= range.hi)) {
      winSpec = windowAround(threadKeys, at);
      winRef.current = { agent: agentId, win: winSpec };
      range = resolveWindow(threadKeys, winSpec);
    }
  }
  // An older page just landed above the window's top: it stays out of the
  // DOM (no spacer: never measured) until the reader nears it.
  const hold = olderHold.current;
  if (hold && hold.agent === agentId && focusSeq == null && range.lo === 0) {
    const at = threadKeys.indexOf(hold.key);
    if (at > 0) range = { lo: at, hi: Math.max(range.hi, at + 1) };
  }
  // Progressive first paint: just the newest few on the first frame. A
  // notice group at either edge is drawn whole.
  const { lo: firstShown, hi: lastShown } = snapRange(
    limited ? Math.max(range.lo, thread.length - PROGRESSIVE_FIRST) : range.lo,
    limited ? thread.length : range.hi,
    noticeFold.spans
  );
  const topSpacer = spacerAbove(threadKeys, firstShown, winHeights.current.px);
  const bottomSpacer = spacerBelow(threadKeys, lastShown, winHeights.current.px);
  const winView = { keys: threadKeys, lo: firstShown, hi: lastShown, limited };
  // iMessage runs (tails, tighter spacing, one meta line per run) and the
  // one "Delivered" / "Read" receipt (chatReceipt.ts). A send still flying
  // in (or fading in) is not confirmed yet: the label moves once it lands.
  // A K2 notice stands alone like a deleted line: it ends a run and draws
  // no picture.
  const runInputs = rows.map(({ m, out }) => ({
    mine: m.mine,
    from: m.from,
    at: m.at,
    deleted: !!m.deleted || (!out && drawnNotice(m, noticesOn) != null),
  }));
  const runs = chatRuns(runInputs);
  // The sender's picture: on the last bubble of each of someone else's runs.
  const pictureAt = pictureRows(runInputs, runs);
  const pictureCache = useRef(new Map<string, SenderPicture>());
  const picturesOn = useThreadPicturesOn(
    `${zenServer}\n${groupId || agentId || ""}`,
    // A K2 notice is no sender (it draws no picture).
    otherSenderCount(rows.filter(({ m, out }) => out || !drawnNotice(m, noticesOn)).map(({ m }) => m))
  );
  // One object per sender and look, so memoized rows don't re-render.
  const pictureFor = (from: string): SenderPicture => {
    const fresh = senderPicture(from, agents);
    const key = `${from}\n${fresh.initial}\n${fresh.color ?? ""}\n${fresh.iconUrl ?? ""}`;
    let p = pictureCache.current.get(key);
    if (!p) {
      p = fresh;
      pictureCache.current.set(key, p);
    }
    return p;
  };
  // Search (threadSearch.ts): every message held, newest match first.
  const searchMatches = useMemo<ThreadSearchMatch[]>(() => {
    if (!searchOpen || !searchableQuery(searchQuery)) return [];
    const seqByKey = new Map<string, number | null>();
    const texts = thread.map((m, i) => {
      const key = rowKeys.get(m.id) ?? (m.id || `seq-${m.seq ?? i}`);
      seqByKey.set(key, m.seq);
      return { id: key, text: markdownSearchText(drawnNotice(m, noticesOn)?.text ?? m.text) };
    });
    return findThreadMatches(texts, searchQuery).map((x) => ({ ...x, seq: seqByKey.get(x.id) ?? null }));
  }, [searchOpen, searchQuery, thread, rowKeys, noticesOn]);
  const searchMoreToLoad = searchOpen && searchableQuery(searchQuery) && hasMore;
  useEffect(() => {
    useThreadSearch.getState().publish(searchMatches, searchMoreToLoad);
  }, [searchMatches, searchMoreToLoad]);
  // A different Thread: the search closes.
  useEffect(() => () => useThreadSearch.getState().setOpen(false), [agentId, zenServer]);
  // Older messages count too: load the rest of the history while searching.
  useEffect(() => {
    if (searchMoreToLoad && !loadingEarlier && !olderFailed) void fetchOlder();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchMoreToLoad, loadingEarlier, olderFailed, thread.length]);
  // The current match: brought into view (and out of a fold) the way a
  // notification's message is.
  const searchIndex = currentMatchIndex(searchMatches, searchCurrent);
  const searchTarget = searchIndex >= 0 ? searchMatches[searchIndex] : null;
  useEffect(() => {
    if (searchTarget?.seq != null) useZenStore.setState({ threadFocusSeq: searchTarget.seq });
  }, [searchTarget?.key, searchTarget?.seq]);
  // Paint every drawn match, and the current one, over the drawn text.
  const searchPaintOwner = useRef({});
  useLayoutEffect(() => {
    const owner = searchPaintOwner.current;
    const el = scrollerRef.current;
    if (!el || !searchMatches.length) {
      clearThreadSearchPaint(owner);
      return;
    }
    const all: Range[] = [];
    let current: Range | null = null;
    const ids = new Set(searchMatches.map((x) => x.id));
    for (const row of el.querySelectorAll<HTMLElement>("[data-row-key]")) {
      const key = row.getAttribute("data-row-key") ?? "";
      if (!ids.has(key)) continue;
      const ranges = searchRanges(messageBodies(row), searchQuery);
      all.push(...ranges);
      if (searchTarget && searchTarget.id === key) current = ranges[searchTarget.n] ?? null;
    }
    paintThreadSearch(owner, all, current);
  });
  useEffect(() => () => clearThreadSearchPaint(searchPaintOwner.current), []);
  // A deleted message never carries the receipt: it moves to the one before.
  const receiptRows = rows.map(({ key, m, out }) => ({
    mine: m.mine,
    // Nor one still on its way to the agent, whatever its state says.
    confirmed: !out && !m.pending && !m.failed && !m.deleted && key !== fly?.localId && !(deliveryOn && m.delivery),
    at: m.at,
    // A K2 notice (say, "didn't take the message") is not the agent reading it.
    notice: !out && drawnNotice(m, noticesOn) != null,
  }));
  const receiptIdx = receiptRow(receiptRows);
  const worded = new Map(deliveryThread === thread ? null : deliveryThread.map((m) => [m.id, m.delivery]));
  const lines = deliveryOn
    ? deliveryLines(
        rows.map(({ m, out }) => ({
          mine: m.mine,
          from: m.from,
          delivery: out ? undefined : worded.get(m.id) ?? m.delivery,
          hidden: !out && daemonClosedCard(m.choice),
        }))
      )
    : null;
  // Agent Threads only: a project chat has no one reader to say "Read".
  const receipt = receiptFor(receiptRows, receiptIdx, { readSignals: !groupId, turn });

  // Last of the layout effects: what this commit drew, for the next one's
  // arrival check.
  useLayoutEffect(() => {
    committedRows.current = { agent: agentId, keys: new Set(rows.map((r) => r.key)) };
    // The window this commit drew, pinned by key (arrivals and earlier
    // pages do not move it). The first frame of a progressive paint is not
    // the window.
    winDrawn.current = winView;
    if (!winView.limited) {
      winRef.current = thread.length
        ? { agent: agentId, win: pinWindow(winView.keys, winView) }
        : null;
      // The held page is outside the window now, pinned by key: done.
      const held = olderHold.current;
      if (held && winView.lo > 0 && winView.keys[winView.lo] === held.key) olderHold.current = null;
    }
    // A window change keeps the row under the reader's eye where it was
    // (a no-op when the spacer it replaced was exact).
    const a = winAnchor.current;
    winAnchor.current = null;
    const el = scrollerRef.current;
    if (a && el && a.el.isConnected) {
      const dy = a.el.offsetTop - a.top;
      if (Math.abs(dy) >= 1) {
        el.scrollTop += dy;
        ownTop.current = el.scrollTop;
        lastTop.current = el.scrollTop;
      }
    }
    if (winStick.current) {
      winStick.current = false;
      if (el && following.current) stick(el);
    }
    scheduleWindowIdle();
  });

  // The top slot: a spinner while an older page loads, "Retry" after one
  // failed, else empty (its room kept once shown, so nothing moves).
  const olderFailedHere = olderFailed === agentId;
  const olderPageable =
    source === "live" && hasMore && pagesOlder(threadAddr, groupId, roomScope) && !holding;
  const olderSlot =
    !limited &&
    (olderPageable || loadingEarlier || olderFailedHere || olderSlotFor.current === agentId);
  if (olderSlot) olderSlotFor.current = agentId;

  /** One row of the list (`windowed`: a window row, not inside a notice
   *  group or an outgoing send). */
  const drawRow = (i: number, windowed: boolean): ReactNode => {
    const { key, m, out } = rows[i];
    const run = runs[i];
    // Files ride Thread messages only (not project chat lines,
    // not this phone's own optimistic sends).
    // (but for files sent again: they are in the workspace already).
    const files = filesOn && !groupId && m.files?.length ? m.files : null;
    const wordless = !m.text.trim() && !m.choice && !m.secret && !m.approval && !cardFallback(m);
    // Files-only, on a server without the feature: nothing to draw.
    if (wordless && !files && !out && m.files?.length) return null;
    // A card the daemon closed by itself: not drawn (K2 isVoidedHitl).
    if (!out && daemonClosedCard(m.choice)) return null;
    const flying = fly?.localId === key;
    return (
      <ThreadRow
        key={key}
        rowKey={key}
        windowed={windowed}
        m={m}
        out={out}
        files={files}
        imagesOn={imagesOn && !out}
        pictureOn={m.mine ? undefined : picturesOn}
        picture={pictureAt[i] ? pictureFor(m.from) : null}
        fromLabel={!m.mine && run.first ? senderLabel(m.from, agents) : undefined}
        runFirst={run.first}
        runLast={run.last}
        spaced={run.first && i > 0}
        stub={source === "stub"}
        highlighted={
          (highlightSeq != null && m.seq != null && m.seq === highlightSeq) ||
          // Selected (its hold menu open, or words in it selected):
          // the same blue outline as a notification's (owner).
          m.id === selectedMsgId
        }
        revealed={highlightSeq != null && m.seq != null && m.seq === highlightSeq}
        receipt={i === receiptIdx && receipt ? receipt : undefined}
        delivery={lines?.[i] ?? null}
        canResend={
          lines?.[i] === "failed" &&
          canSend &&
          resendPlan(m, { filesOn, linkPreviewOn }) != null &&
          !resendTaken(zenServer, m.id, outbox, resent)
        }
        canAnswer={
          !out &&
          canSend &&
          !threadGroupId &&
          (source === "live" || source === "error")
        }
        answerHeld={cachedOnly}
        answering={!out && answeringId === m.id}
        answerError={!out && answerErrorId === m.id ? answerError : null}
        flying={flying && !fly?.fade}
        fadeIn={flying && Boolean(fly?.fade)}
        // Files sent again by path can't go back into the composer.
        canRestore={out?.status === "failed" && !out.sentFiles?.length && draftBlank && !attachments.length}
        onAnswer={onAnswerRow}
        onResend={onResendRow}
        onRetry={onRetryRow}
        onRestore={onRestoreRow}
        onOpenFile={onOpenFileRow}
        onStashOffer={onStashOfferRow}
        noticesOn={noticesOn}
        terminal={noticeTerminal}
        day={day}
      />
    );
  };

  const empty =
    (source === "live" || source === "stub") &&
    !error &&
    thread.length === 0 &&
    outgoing.length === 0;

  return (
    <ThreadImagesContext.Provider value={imagesSource}>
    <ThreadLinkPreviewContext.Provider value={linkSource}>
    <FoldContext.Provider value={foldHost}>
    <FileLinkProvider workspace={attachWorkspace} transport={fileLinkTransport} open={openFileLink}>
    <ThreadReplyJumpContext.Provider value={jumpToReply}>
    <ThreadRefProvider
      threadKey={threadRefKey}
      seqs={threadSeqs}
      hasMore={hasMore}
      probe={threadRefProbe}
      jump={jumpToReply}
      off={!!groupId || !threadAddr}
    >
    <div
      ref={rootRef}
      className="zen-thread-pane mchat-pane relative flex flex-col flex-1 min-h-0 min-w-0 overflow-x-hidden"
      style={{ fontFamily: "var(--zen-font)" }}
      aria-hidden={ariaHidden || undefined}
    >
      {deliveryOn ? (
        <DeliveryAnnouncer chat={threadRefKey} ready={source === "live" && !cachedOnly && !holding} thread={deliveryThread} />
      ) : null}
      <div
        ref={scrollerRef}
        data-testid="thread-scroller"
        data-drawer-space={drawerSpace}
        data-drawer-cover={drawerCover}
        data-composer-height={composerPx}
        data-bottom-inset={threadBottomInset(composerPx, bottomCover)}
        className="zen-thread-scroller flex-1 min-w-0 overflow-y-auto overflow-x-hidden px-2.5 py-3 flex flex-col"
        style={{
          overflowAnchor: "none",
          paddingTop: threadTopPadding(topInset),
          paddingBottom: threadBottomPadding(composerPx, bottomCover),
          // Only a message's words select (their own SELECTABLE). Anything
          // else here (the padding and spacers under the newest message, the
          // names and times, the space around a bubble's rounded corner)
          // took a long press as a selection from the nearest words down
          // into the empty space (the owner's screenshots, 2026-10-31).
          ...NO_SELECT,
        }}
        onScroll={(e) => {
          const el = e.currentTarget;
          lastScrollAt.current = Date.now();
          // The render window: rows come back before the reader gets to
          // them (next frame); rows far away leave once it is quiet.
          if (!winRaf.current && typeof requestAnimationFrame === "function") {
            winRaf.current = requestAnimationFrame(() => {
              winRaf.current = 0;
              reconcileRef.current(false);
              // The reader's scroll near the top: the next older page.
              if (olderAsk.current) {
                olderAsk.current = false;
                olderCheckRef.current();
              }
            });
          }
          scheduleWindowIdle();
          // Mid interactive dismiss the finger scrolls every frame: no
          // state churn (it catches up on the next scroll after).
          if (!interactiveRef.current) setAtNewest(nearNewest(el));
          const top = el.scrollTop;
          const prev = lastTop.current;
          lastTop.current = top;
          // Our own stick/restore landing: not the reader.
          if (ownTop.current != null && Math.abs(top - ownTop.current) <= 1) return;
          ownTop.current = null;
          if (nearNewest(el)) {
            if (focusSeq == null) setFollowing(true);
          } else if (top < prev - 1) {
            // The reader scrolled up past the threshold.
            following.current = false;
          }
          // Checked on the next frame (with the window's own check).
          if (!following.current) olderAsk.current = true;
        }}
      >
        {/* Scroll range above the view while the keyboard is up (empty,
            0 otherwise). */}
        <div
          ref={topRoomRef}
          aria-hidden="true"
          className="shrink-0"
          data-testid="thread-kb-top-room"
        />
        {/* The composer's stand-in rides here during an interactive
            dismiss (keyboardDragDock): in the scrolled content, so native
            scrolling moves it with the finger and the keyboard. */}
        <div
          ref={dragLayerRef}
          aria-hidden="true"
          className="relative h-0 shrink-0"
          style={{ zIndex: 3 }}
          data-testid="thread-kb-drag-layer"
        />
        <div
          ref={contentRef}
          data-testid="thread-content"
          // Always fills the view (mobile chat kit): the keyboard's scroll
          // room coming and going never moves a short chat; it rests
          // top-aligned and glides there with the keyboard (FLIP).
          className={`${CHAT_CONTENT_CLASS} shrink-0 min-w-0 flex flex-col gap-1`}
        >
          {source === "loading" && holding ? null : source === "loading" ? (
            <span
              className="text-[11px] text-[var(--color-text-muted)] tracking-widest uppercase px-2"
              data-testid="thread-loading"
            >
              {sourceWord(source)} thread
            </span>
          ) : (
            <>
              {source === "error" && error && (doneMode || isSessionUnavailable(error)) ? (
                <div
                  className="flex flex-col items-start gap-2 px-2"
                  data-testid="thread-unavailable"
                >
                  <span className="text-[13px] text-[var(--color-text-muted)] leading-snug">
                    {sessionUnavailableText(productNameOf(roomScope))}
                  </span>
                  {doneMode ? (
                    <button
                      type="button"
                      className="text-[13px] zen-glass zen-glass-pill"
                      style={{ minHeight: 32, padding: "0 12px", color: "var(--color-text-primary)" }}
                      onClick={() => returnToDrawerOrigin()}
                    >
                      Open main chat
                    </button>
                  ) : null}
                </div>
              ) : source === "error" && error ? (
                <span className="text-[11px] text-[var(--color-status-warn-text)] px-2">
                  {asErrorText(error)}
                </span>
              ) : null}
              {empty ? (
                <span
                  className="text-[11px] text-[var(--color-text-muted)] px-2"
                  data-testid="thread-empty"
                >
                  No messages yet
                </span>
              ) : null}
              {olderSlot ? (
                <div
                  className="shrink-0 flex items-center justify-center"
                  style={{ height: OLDER_SLOT_PX }}
                  data-testid="thread-older"
                >
                  {loadingEarlier ? (
                    <span
                      role="status"
                      aria-label="Loading earlier messages"
                      data-testid="thread-older-loading"
                      className="block w-4 h-4 rounded-circle border-2 border-[var(--color-text-muted)] border-t-transparent opacity-60 animate-spin motion-reduce:animate-none"
                    />
                  ) : olderFailedHere ? (
                    <button
                      type="button"
                      data-testid="thread-older-retry"
                      onClick={() => void fetchOlder()}
                      className="text-[12px] text-[var(--color-text-muted)] px-3 py-1"
                    >
                      Couldn’t load earlier · Retry
                    </button>
                  ) : null}
                </div>
              ) : null}
              {topSpacer > 0 ? (
                <div
                  key="__win-above"
                  aria-hidden="true"
                  className="shrink-0"
                  data-testid="thread-window-above"
                  // Exactly its height in the flow: the gap after it is
                  // taken back (the rows it stands for had theirs).
                  style={{ height: topSpacer, marginBottom: "calc(var(--spacing, 0.25rem) * -1)" }}
                />
              ) : null}
              {rows.map(({ key, out }, i) => {
                // Outside the render window: not drawn (a spacer stands in).
                if (!out && (i < firstShown || i >= lastShown)) {
                  return i === thread.length - 1 && bottomSpacer > 0 ? (
                    <div
                      key="__win-below"
                      aria-hidden="true"
                      className="shrink-0"
                      data-testid="thread-window-below"
                      style={{ height: bottomSpacer, marginTop: "calc(var(--spacing, 0.25rem) * -1)" }}
                    />
                  ) : null;
                }
                const gs = out ? -1 : groupStartOf[i];
                if (gs >= 0) {
                  // A notice group: drawn once, at its first member.
                  if (gs !== i) return null;
                  const g = noticeFold.groups.get(i);
                  if (!g) return null;
                  const open = openGroupIds.has(key) || forcedOpen.has(key);
                  const members: number[] = [];
                  for (let k = i; k < g.end; k++) members.push(k);
                  return (
                    <div
                      key={`group:${key}`}
                      data-thread-msg=""
                      data-thread-notice-group=""
                      data-win-row=""
                      data-win-key={key}
                      data-group-open={open ? "" : undefined}
                      className={`flex flex-col self-stretch min-w-0 my-1.5${runs[i]?.first && i > 0 ? " mt-2.5" : ""}`}
                    >
                      <ThreadNoticeGroup
                        groupId={key}
                        words={g.words}
                        span={g.span}
                        open={open}
                        unread={members.some((k) => unreadNotice(thread[k]))}
                        onToggle={toggleGroup}
                      >
                        {open ? members.map((k) => drawRow(k, false)) : null}
                      </ThreadNoticeGroup>
                    </div>
                  );
                }
                return drawRow(i, !out);
              })}
            </>
          )}
        </div>
        {/* Room for the composer bar's bottom gap (home indicator at
            rest, 8px over the keyboard): takes the new gap at once as the
            bar's padding eases (index.css); a following list plays the
            move on the compositor (easeGapShift). Outside the content. */}
        <div
          aria-hidden="true"
          className="zen-composer-gap mchat-gap shrink-0"
          data-testid="thread-composer-gap"
        />
        {/* The keyboard's height while a finger drags it down (else empty):
            the column is full height then, and this keeps the list's
            scroll range — and so what is on screen — where it was. */}
        <div
          ref={kbPadRef}
          aria-hidden="true"
          className="shrink-0"
          data-testid="thread-kb-drag-pad"
        />
      </div>
      {/* The composer floats over the scroller's bottom, on the header's
          blur stack flipped: messages pass under it and soften instead of
          stopping at its top edge. The pane is sized to the visual
          viewport, so bottom 0 is the keyboard's top while typing. */}
      <div
        ref={dockRef}
        className="absolute left-0 right-0 bottom-0"
        style={{ zIndex: 2 }}
        data-testid="thread-composer-dock"
        // A press anywhere on the dock but a text field keeps the keyboard
        // up (the Send / pill / drawer trick, for the whole dock): a tap
        // that lands beside a control — the Working strip sliding in under
        // a finger aimed at "Sent ↓" (owner 2026-10-28) — must not blur.
        onPointerDown={keepComposerFocus}
        onMouseDown={keepComposerFocus}
      >
        <ZenFooterBlur
          testId="thread-footer-blur"
          style={{ left: 0, right: 0, bottom: 0, top: -(FOOTER_BLUR_FADE_PX + drawerCover) }}
        />
        {/* Above the blur (positioned, z 0): its own stacking layer. */}
        <div className="relative" style={{ zIndex: 1 }}>
          {/* Zero-height row at the bar's top: the pill floats the gap
              above the composer's top (reaching into the bar's empty top
              padding, so over the bar: z 2; the ＋ menu, z 40, stays over
              it), and rides up with the working ear while it is out
              (jumpPillPlace / jumpPillRide). In the dock: it follows the
              keyboard with the composer. */}
          <div className="relative h-0" style={{ zIndex: 2 }}>
            {/* Who is typing (Home chat's line, on the composer's top
                edge): it stands on the composer's top — the field, the
                rows over it (reply bar, chips), or the activity ear while
                it is out, riding the ear's slide like the pill — and the
                pill keeps its gap over it. Out of the flow: it never moves
                the box or the list. */}
            {typingOn ? (
              <div
                className="absolute left-0 right-0 h-0 pointer-events-none"
                data-testid="thread-typing-row"
                style={{
                  bottom: -composerTop,
                  transform: `translate3d(0, ${-ride.lift}px, 0)`,
                  transition: ride.transition,
                }}
              >
                <HomeChatTyping names={typingNames} line={threadTypingLine} />
              </div>
            ) : null}
            <div
              aria-live="polite"
              className="absolute left-0 right-0 flex justify-center pointer-events-none"
              data-testid="thread-jump-row"
              data-lift={ride.lift}
              style={{
                bottom: pillPlace.bottom + (typingNames.length ? THREAD_TYPING_FOOT_PX + THREAD_TYPING_LINE_PX : 0),
                transform: `translate3d(0, ${-ride.lift}px, 0)`,
                transition: ride.transition,
              }}
            >
              {pillWords ? <JumpPill words={pillWords} count={newCount} leaving={pillLeaving} onJump={onNewBelow} /> : null}
            </div>
          </div>
          <ThreadDraftComposer
            draftKey={draftKey}
            apiRef={draftApi}
            onBlankChange={setDraftBlank}
            hasAttachments={attachments.length > 0}
            inFlight={inFlight}
            onType={onComposerType}
            onTextChange={onDraftText}
            onAttach={sharedRoom ? undefined : queueFiles}
            onAttachError={setAttachError}
            onSubmit={onSend}
            placeholder={placeholder}
            disabled={!canSend}
            canSend={canSend}
            // A shared conversation takes words only: no ＋.
            attach={!sharedRoom}
            limitCounter={sharedRoom}
            attachDisabled={!canAttach}
            textareaRef={composerRef}
            smoothClear
            onFocus={() => {
              window.scrollTo(0, 0);
              follow();
            }}
            drawer={
              // The working drawer, pulled out of the field's top edge.
              !threadGroupId ? (
                <ThreadWorkingStrip
                  key={`${agentId}|${conversationId ?? ""}`}
                  turn={shownTurn}
                  onSpace={setDrawerSpace}
                  hidden={stashOpen}
                  onOpenTerminal={onOpenTerminal}
                  agentName={terminalName}
                />
              ) : undefined
            }
            drawerRoom={rowsAboveField ? drawerSpace : 0}
            fieldAction={
              // Only on an empty field: a draft gets ＋ → Save to stash.
              draftBlank && attachments.length === 0 ? (
                <StashButton onOpen={openStash} flash={stash.flash} open={stashOpen} />
              ) : undefined
            }
            menuExtras={[
              {
                key: "stash",
                label: "Save to stash",
                Icon: BookmarkPlusIcon,
                // Nothing typed or attached: nothing to save.
                disabled: draftBlank && attachments.length === 0,
                onSelect: () => void saveDraftToStash(),
              },
            ]}
            onBlockHeight={composerResized}
          >
            {roomBanner}
            <p
              className="text-[11px] text-[var(--color-text-muted)] leading-snug break-words mb-1.5"
              data-testid="composer-label"
            >
              {composerLabel}
            </p>
            {msgSel.sel && selectedMessage ? (
              <div
                // The room banner's look (RoomBanner): a soft tile in the
                // field's blurred bar, glass pill buttons.
                className="flex items-center gap-2 mb-1.5 px-3 py-2 rounded-card min-w-0"
                style={{ background: "var(--color-wash-2)", color: "var(--color-text-primary)" }}
                data-testid="selection-bar"
                role="toolbar"
                aria-label="Selected words"
              >
                <span className="min-w-0 flex-1 text-[13px] leading-snug truncate" style={{ color: "var(--color-text-primary)" }}>
                  Selected
                </span>
                {(
                  [
                    ...(!threadGroupId && canSend && !selectedNotice ? [["reply", "Reply", onReplySelection] as const] : []),
                    ["copy", "Copy", onCopySelection] as const,
                    ["stash", "Save to stash", onStashSelection] as const,
                  ] as const
                ).map(([key, label, run]) => (
                  <button
                    key={key}
                    type="button"
                    className="shrink-0 text-[13px] font-semibold zen-glass zen-glass-pill"
                    style={{ minHeight: 30, padding: "0 12px", color: "var(--color-text-primary)" }}
                    data-testid={`selection-${key}`}
                    // Keep the selection (and the keyboard) while tapping.
                    onPointerDown={(e) => e.preventDefault()}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={run}
                  >
                    {label}
                  </button>
                ))}
              </div>
            ) : null}
            {shownCard ? (
              <ComposerLinkPreview card={shownCard} onDrop={onDropLinkPreview} />
            ) : showLinkChip ? (
              <LinkPreviewChip onShow={onShowLinkPreview} />
            ) : null}
            <AttachChips
              files={attachments}
              chipsRef={chipsRef}
              onRemove={(i) => setAttachments((prev) => prev.filter((_, j) => j !== i))}
            />
            {/* Last above the field: it stands on the activity ear (the
                composer keeps the ear's room under it) and comes down
                with it. */}
            {replyTo ? <ThreadReplyBar target={replyTo} onCancel={() => setReplyTo(null)} /> : null}
          </ThreadDraftComposer>
        </div>
      </div>
      {stashOpen ? <StashSheet onChoose={chooseStash} onClose={closeStash} /> : null}
      {stash.dialog}
      {msgHold.menu && heldMessage ? (
        <AgentMenu
          label={`Message from ${senderLabel(heldMessage.from, agents) || "agent"}`}
          menu={msgHold.menu}
          entries={holdEntries}
          onClose={msgHold.close}
          align="center"
          testId="message-menu"
        />
      ) : null}
      {openFile ? (
        <AttachmentSheet
          key={`${openFile.scope.id}|${openFile.ref.id}|${openFile.file.n}`}
          open={openFile}
          onClose={() => setOpenFile(null)}
          onState={(n, state) => patchThreadFileState(openFile.scope.id, openFile.ref.id, n, state)}
        />
      ) : null}
    </div>
    </ThreadRefProvider>
    </ThreadReplyJumpContext.Provider>
    </FileLinkProvider>
    </FoldContext.Provider>
    </ThreadLinkPreviewContext.Provider>
    </ThreadImagesContext.Provider>
  );
}