import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject, type SyntheticEvent } from "react";
import { useBackHandler } from "../lib/androidBack";
import { useViewport } from "../lib/useViewportHeight";
import { useMenuSolidFill } from "../zen/AttachMenu";
import type { MenuRect } from "../zen/useHoldMenu";
import {
  CTRL_SHORTCUTS,
  SYMBOL_KEYS,
  TMUX_COMMANDS,
  TMUX_PREFIXES,
  tmuxBytes,
  type TmuxPrefix,
} from "../lib/terminalPanelKeys";

// The panel a held key of the terminal's key row opens (AccessoryBar: `/`
// and `Ctrl`), one component for both. The composer's attach menu in look
// and behavior, in the solid menu fill the lifted hold menus use: it grows
// out of the held key, above the row, never over it or its keyboard pill. It takes no focus, so the keyboard
// stays up. It closes on a tap outside (the tap still does what it does),
// Escape or Android Back; the owner closes it once a key is sent, when the
// keyboard goes down and when the terminal changes.
//
// It stays inside the row's sides at any width, and scrolls inside when
// the keyboard leaves less room than it needs: its last keys fade while
// there are more below.

export type KeyPanelId = "ctrl" | "symbols";

export const KEY_PANEL_NAME: Record<KeyPanelId, string> = {
  ctrl: "Ctrl shortcuts",
  symbols: "Symbols",
};

const PANEL_W: Record<KeyPanelId, number> = { ctrl: 340, symbols: 320 };
/** Clear of the row below and of the safe area above. */
const GAP = 8;
/** Apple's touch target; the symbols' columns are 40px at 320px wide. */
const ROW_PX = 44;
const MIN_HEIGHT = 2 * ROW_PX;
/** The last keys, while there are more below. */
const MORE_FADE = "linear-gradient(to bottom, #000 calc(100% - 40px), transparent)";

/** Where the panel sits over `host` (the row): centered on the held key,
 *  kept inside the row's sides. `origin`: the key's center from the
 *  panel's left, where it grows from. `room`: px above the row. Pure
 *  (tests). */
export function keyPanelPlacement(
  key: { left: number; width: number },
  host: { left: number; top: number; width: number },
  panelWidth: number
): { left: number; width: number; origin: number; room: number } {
  const width = Math.min(panelWidth, host.width);
  const center = key.left + key.width / 2 - host.left;
  const left = Math.max(0, Math.min(center - width / 2, host.width - width));
  return { left, width, origin: Math.max(0, Math.min(center - left, width)), room: host.top - 2 * GAP };
}

/** A press in here never moves focus (the keyboard stays up). */
const keepFocus = (e: SyntheticEvent) => e.preventDefault();

interface Props {
  id: KeyPanelId;
  /** The held key, where it was pressed. */
  keyRect: MenuRect;
  /** The row's box: the panel is placed in it. */
  hostRef: RefObject<HTMLElement | null>;
  onClose: () => void;
  /** A control sequence (a Ctrl shortcut, a tmux command). */
  onKey: (bytes: string) => void;
  /** A character, sent as if typed. */
  onTypeKey: (ch: string) => void;
  tmuxPrefix: TmuxPrefix;
  onTmuxPrefix: (prefix: TmuxPrefix) => void;
}

export function TerminalKeyPanel({ id, keyRect, hostRef, onClose, onKey, onTypeKey, tmuxPrefix, onTmuxPrefix }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useBackHandler(true, () => close.current());
  // Solid: the terminal behind it is text edge to edge.
  const fill = useMenuSolidFill();
  const viewport = useViewport();
  const scroller = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState(false);
  const noteMore = () => {
    const el = scroller.current;
    if (el) setMore(el.scrollHeight - el.scrollTop - el.clientHeight > 4);
  };
  const [place, setPlace] = useState<ReturnType<typeof keyPanelPlacement> | null>(null);

  useLayoutEffect(() => {
    const host = hostRef.current;
    if (host) setPlace(keyPanelPlacement(keyRect, host.getBoundingClientRect(), PANEL_W[id]));
  }, [id, keyRect, hostRef, viewport]);
  // Once it has its place, and so its height.
  useLayoutEffect(noteMore, [place]);

  useEffect(() => {
    const outside = (e: Event) => {
      const t = e.target as Element | null;
      if (!t || ref.current?.contains(t)) return;
      // The held key closes it itself, and keeps that tap (AccessoryBar).
      if (t.closest?.(`[data-key-panel="${id}"]`)) return;
      close.current();
    };
    const onEscape = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      // For the panel, not the terminal.
      e.preventDefault();
      e.stopPropagation();
      close.current();
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("mousedown", outside, true);
    document.addEventListener("keydown", onEscape, true);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("mousedown", outside, true);
      document.removeEventListener("keydown", onEscape, true);
    };
  }, [id]);

  return (
    <div
      ref={ref}
      role="menu"
      aria-label={KEY_PANEL_NAME[id]}
      data-k2="key-panel"
      className="zen-glass k2-attach-menu absolute flex flex-col"
      onPointerDown={keepFocus}
      onMouseDown={keepFocus}
      onContextMenu={keepFocus}
      data-radius="menu"
      style={{
        left: place?.left ?? 0,
        width: place?.width ?? "100%",
        bottom: `calc(100% + ${GAP}px)`,
        maxHeight: `max(${MIN_HEIGHT}px, calc(${place?.room ?? 0}px - env(safe-area-inset-top, 0px)))`,
        zIndex: 40,
        borderRadius: "var(--radius-menu)",
        color: "var(--color-text-primary)",
        background: fill,
        ["--k2-fill" as string]: fill,
        transformOrigin: `${place?.origin ?? 0}px calc(100% + 24px)`,
        userSelect: "none",
        WebkitUserSelect: "none",
      }}
    >
      {/* The scroll is inside: the glass is drawn on layers of the panel. */}
      <div
        ref={scroller}
        onScroll={noteMore}
        data-more={more || undefined}
        className="min-h-0 overflow-y-auto"
        style={{
          padding: 6,
          overscrollBehavior: "contain",
          ...(more ? { maskImage: MORE_FADE, WebkitMaskImage: MORE_FADE } : null),
        }}
      >
        {id === "symbols" ? (
          <div className="grid" style={{ gridTemplateColumns: "repeat(7, minmax(0, 1fr))" }}>
            {SYMBOL_KEYS.map(({ ch, name }) => (
              <PanelKey key={ch} name={name} onPress={() => onTypeKey(ch)} center>
                <span className="text-[20px]">{ch}</span>
              </PanelKey>
            ))}
          </div>
        ) : (
          <>
            <div role="group" aria-label="Ctrl shortcuts" className="grid grid-cols-2">
              {CTRL_SHORTCUTS.map(({ letter, bytes, label, codex }) => (
                <PanelKey
                  key={letter}
                  name={`Control ${letter}, ${label}${codex ? `, in Codex: ${codex}` : ""}`}
                  onPress={() => onKey(bytes)}
                  top
                >
                  <span className="text-[15px] leading-tight">Ctrl+{letter}</span>
                  <Note>{label}</Note>
                  {codex ? <Note>Codex: {codex}</Note> : null}
                </PanelKey>
              ))}
            </div>
            <div role="separator" style={{ height: 0.5, margin: "6px 10px", background: "var(--color-wash-3)" }} />
            <div role="group" aria-label="tmux">
              <div className="flex items-center justify-between" style={{ padding: "0 4px 4px 10px", gap: 12 }}>
                <span className="text-[13px]" style={{ color: "var(--color-text-muted)" }}>
                  tmux prefix
                </span>
                <PrefixPicker value={tmuxPrefix} onPick={onTmuxPrefix} />
              </div>
              <div className="grid grid-cols-2">
                {TMUX_COMMANDS.map(({ id: command, label, key }) => (
                  <PanelKey key={command} name={`tmux: ${label}`} onPress={() => onKey(tmuxBytes(tmuxPrefix, key))}>
                    <span className="text-[15px] leading-tight">{label}</span>
                  </PanelKey>
                ))}
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function Note({ children }: { children: ReactNode }) {
  return (
    <span className="text-[12px] leading-tight" style={{ color: "var(--color-text-muted)" }}>
      {children}
    </span>
  );
}

/** `center`: a single character. `top`: words of one to three lines, the
 *  neighbors' first lines level. */
function PanelKey({
  name,
  onPress,
  center = false,
  top = false,
  children,
}: {
  name: string;
  onPress: () => void;
  center?: boolean;
  top?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      aria-label={name}
      onClick={onPress}
      className={`flex flex-col min-w-0 bg-transparent border-0 active:opacity-60 ${center ? "items-center" : "items-start text-left"} ${top ? "justify-start" : "justify-center"}`}
      style={{
        minHeight: ROW_PX,
        padding: center ? 0 : "5px 10px",
        gap: 2,
        color: "var(--color-text-primary)",
        fontFamily: "inherit",
      }}
    >
      {children}
    </button>
  );
}

/** The settings' segmented control, at a touch target's height. */
function PrefixPicker({ value, onPick }: { value: TmuxPrefix; onPick: (prefix: TmuxPrefix) => void }) {
  return (
    <div role="group" aria-label="tmux prefix" className="flex shrink-0 zen-glass zen-glass-pill" style={{ padding: 2, ["--k2-pill-h" as string]: "45px" }}>
      {TMUX_PREFIXES.map((p) => {
        const on = p.id === value;
        return (
          <button
            key={p.id}
            type="button"
            role="menuitemradio"
            aria-checked={on}
            onClick={() => onPick(p.id)}
            className="text-[13px] font-medium border-0 rounded-pill k2-pill-in"
            style={{
              height: 40,
              padding: "0 14px",
              color: on ? "var(--color-text-primary)" : "var(--color-text-muted)",
              background: on ? "var(--color-wash-3)" : "transparent",
              fontFamily: "inherit",
            }}
          >
            {p.label}
          </button>
        );
      })}
    </div>
  );
}
