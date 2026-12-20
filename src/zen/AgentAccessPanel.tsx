import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { agentAccessSignedOnOn, agentAccessWriteOn, type ServerScope } from "../api/scope";
import { scopedFetch } from "../api/scopedFetch";
import { useBackHandler } from "../lib/androidBack";
import {
  accessOffBody,
  accessOnRequestBody,
  accessRefusalText,
  accessWorkspaceOf,
  APPROVAL_FAILED,
  approvalOutcomeText,
  ASKING_SERVER,
  confirmOffTitle,
  deviceReason,
  IDENTITY_UNREAD,
  isMemberRole,
  MASTER_ALLOWED_NOTE,
  ONE_AT_A_TIME,
  requestOnIdOf,
  requestOnRefusalText,
  switchGate,
  switchTapReason,
  TURN_OFF_FROM_DESKTOP,
  TURN_ON_FROM_DESKTOP,
  UNREACHABLE,
  WORKSPACE_UNKNOWN,
  type SwitchGate,
} from "./agentAccess";
import { ensureIdentity } from "../lib/sessionAuthor";
import { openApproval } from "./approvals";
import { cliNameOf, productNameOf } from "../lib/serverBrand";
import { confirmWithDevice, deviceCheckText } from "../lib/localAuth";
import { isIosWebView } from "../lib/nativePicker";
import {
  agentAccessSwitches,
  APP_CORES_LABEL,
  projectRowOf,
  type AccessSwitch,
  type AgentInfoRow,
} from "./agentSettings";
import { Switch } from "./ZenSettings";

const MUTED = "var(--color-text-muted)";
const HAIRLINE = "0.5px solid var(--color-wash-2)";

type Row = Record<string, unknown>;
type Identity = { owner?: boolean; role?: string | null; unverified?: boolean } | null;

/** This workspace's `/cli/projects/list` row, read once and again on
 *  `reload` (after a switch write). */
export function useProjectRow(scope: ServerScope, projectId: string) {
  const [row, setRow] = useState<Row | null>(null);
  const [failed, setFailed] = useState(false);
  const live = useRef(true);
  const shown = useRef(false);
  const load = useCallback(async () => {
    let next: Row | null = null;
    try {
      const r = await scopedFetch(scope, "/cli/projects/list", { timeoutMs: 15000 });
      next = r.ok ? projectRowOf(JSON.parse(r.text), projectId) : null;
    } catch {
      next = null;
    }
    if (!live.current) return;
    if (next) {
      shown.current = true;
      setRow(next);
      setFailed(false);
    } else if (!shown.current) {
      // A failed re-read keeps what was shown.
      setFailed(true);
    }
  }, [scope, projectId]);
  useEffect(() => {
    live.current = true;
    void load();
    return () => {
      live.current = false;
    };
  }, [load]);
  return { row, failed, reload: load };
}

/** A titled tile of label / value rows (read-only). */
export function InfoGroup({ label, rows, testId }: { label: string; rows: AgentInfoRow[]; testId: string }) {
  if (!rows.length) return null;
  return (
    <section style={{ marginTop: 20 }} data-testid={testId}>
      <h2 className="text-[12px] uppercase tracking-wide font-normal" style={{ color: MUTED, padding: "0 16px 6px" }}>
        {label}
      </h2>
      <div className="k2-tile" data-radius="group" style={{ borderRadius: "var(--radius-group)" }}>
        {rows.map((r, i) => (
          <div
            key={r.label}
            className="flex items-center justify-between text-[15px]"
            style={{ minHeight: 44, padding: "10px 16px", borderTop: i ? HAIRLINE : undefined, gap: 16 }}
            data-testid="agent-info-row"
          >
            <span className="min-w-0">{r.label}</span>
            <span className="shrink-0 text-right truncate" style={{ color: MUTED, maxWidth: "45%" }}>
              {r.value}
            </span>
          </div>
        ))}
      </div>
    </section>
  );
}

function ConfirmOff({ title, busy, onYes, onNo }: { title: string; busy: boolean; onYes: () => void; onNo: () => void }) {
  // Android Back = Cancel.
  useBackHandler(true, () => {
    if (!busy) onNo();
  });
  return createPortal(
    <div
      className="fixed inset-0 flex items-end justify-center"
      style={{ background: "var(--color-scrim)", zIndex: 80, fontFamily: "var(--zen-font)" }}
      data-testid="agent-access-confirm"
      onClick={(e) => {
        e.stopPropagation();
        if (e.target === e.currentTarget && !busy) onNo();
      }}
    >
      <div
        role="alertdialog"
        aria-modal="true"
        aria-label={title}
        className="w-full k2-tile k2-tile-sheet flex flex-col"
        data-radius="sheet"
        style={{
          borderTopLeftRadius: "var(--radius-sheet)",
          borderTopRightRadius: "var(--radius-sheet)",
          padding: "18px 16px max(12px, var(--safe-bottom))",
          gap: 12,
          color: "var(--color-text-primary)",
        }}
      >
        <h2 className="text-[17px] font-semibold text-center" style={{ lineHeight: 1.3 }} data-testid="agent-access-confirm-title">
          {title}
        </h2>
        <button
          type="button"
          className="w-full text-[17px] k2-tile font-semibold"
          data-radius="pill"
          style={{ minHeight: 48, borderRadius: "var(--radius-pill)", color: "var(--color-status-error)", opacity: busy ? 0.5 : 1 }}
          disabled={busy}
          onClick={onYes}
          data-testid="agent-access-confirm-off"
        >
          {busy ? "Turning off…" : "Turn off"}
        </button>
        <button
          type="button"
          className="w-full text-[17px] bg-transparent border-0"
          style={{ minHeight: 44, color: "var(--color-text-muted)" }}
          disabled={busy}
          onClick={onNo}
          data-testid="agent-access-confirm-cancel"
        >
          Cancel
        </button>
      </div>
    </div>,
    document.body
  );
}

/** A line under one switch: why a tap did nothing (note style), what's
 *  happening, or what went wrong (error style). */
type RowLine = { text: string; tone: "note" | "error" };

function SwitchRow({
  sw,
  divider,
  gate,
  line,
  onAsk,
  onExplain,
}: {
  sw: AccessSwitch;
  divider: boolean;
  gate: SwitchGate;
  line: RowLine | null;
  onAsk: () => void;
  onExplain: () => void;
}) {
  const labelId = `agent-access-${sw.id.replace(/[^a-z0-9_-]/gi, "-")}`;
  const sub = !!sw.parent || !!sw.group;
  // The tap's line replaces the standing note while it shows.
  const note = line ? null : gate.note;
  return (
    <div
      className="flex flex-col text-[15px]"
      style={{ padding: `6px 12px 6px ${sub ? 32 : 16}px`, borderTop: divider ? HAIRLINE : undefined }}
      data-testid="agent-access-row"
      data-switch={sw.id}
      data-on={sw.on ? "1" : "0"}
      data-tappable={gate.tappable ? "1" : "0"}
    >
      <div className="flex items-center justify-between" style={{ gap: 12, minHeight: 44 }}>
        <span id={labelId} className="min-w-0" style={{ opacity: gate.disabled ? 0.5 : 1, lineHeight: 1.3 }}>
          {sw.label}
        </span>
        <Switch
          on={sw.on}
          disabled={gate.disabled}
          readOnly={!gate.tappable}
          labelledBy={labelId}
          onToggle={onAsk}
          onExplain={onExplain}
          testId={`agent-access-switch-${sw.id}`}
        />
      </div>
      {sw.masterAllowed ? (
        <span className="text-[12px]" style={{ color: MUTED, paddingBottom: 6, lineHeight: 1.3 }} data-testid="agent-access-master">
          {MASTER_ALLOWED_NOTE}
        </span>
      ) : null}
      {note ? (
        <span className="text-[12px]" style={{ color: MUTED, paddingBottom: 6, lineHeight: 1.3 }} data-testid="agent-access-note">
          {note}
        </span>
      ) : null}
      {line?.tone === "note" ? (
        <span role="status" className="text-[12px]" style={{ color: MUTED, paddingBottom: 6, lineHeight: 1.3 }} data-testid="agent-access-why">
          {line.text}
        </span>
      ) : null}
      {line?.tone === "error" ? (
        <span role="alert" className="text-[13px]" style={{ color: "var(--color-status-error-text)", paddingBottom: 6, lineHeight: 1.35 }} data-testid="agent-access-error">
          {line.text}
        </span>
      ) : null}
    </div>
  );
}

/** The desktop's twelve switches for one agent. Read-only unless the
 *  server lists `agent-access-write-v1`; then a switch this login may
 *  change can be turned OFF, after a confirm. With
 *  `agent-access-signed-on-v1` too, on iOS, an OFF switch may be turned ON
 *  through a signed approval: request-on, then the native approval screen
 *  (it is the confirm, and runs Face ID itself). Every write, done or
 *  refused, re-reads the row (`onChanged`). Every tap says something under
 *  its own switch: why it can't change, that it's asking, or what the
 *  server or the approval answered. */
export function AgentAccessPanel({
  scope,
  row,
  agentName,
  identity,
  onChanged,
}: {
  scope: ServerScope;
  row: Row;
  agentName: string;
  identity: Identity;
  onChanged: () => Promise<unknown> | void;
}) {
  const writeOn = agentAccessWriteOn(scope);
  const product = productNameOf(scope);
  const switches = agentAccessSwitches(row, isMemberRole(identity), product);
  const signedOn = agentAccessSignedOnOn(scope);
  const ios = isIosWebView();
  const ctx = { writeOn, signedOn, ios, identity };
  const [ask, setAsk] = useState<AccessSwitch | null>(null);
  const [busy, setBusy] = useState(false);
  // The one line shown, under the switch it is about.
  const [said, setSaid] = useState<{ id: string; line: RowLine } | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const workspace = accessWorkspaceOf(row);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const say = (id: string, text: string | null, tone: RowLine["tone"] = "error") => {
    if (live.current) setSaid(text ? { id, line: { text, tone } } : null);
  };
  const reread = async () => {
    try {
      await onChanged();
    } catch {
      /* the row keeps what it shows */
    }
  };

  const asking = useRef(false);
  const turnOn = async (sw: AccessSwitch) => {
    // One request at a time: a tap while one is out says so.
    if (asking.current || busy) {
      if (pending !== sw.id) say(sw.id, ONE_AT_A_TIME, "note");
      return;
    }
    // Re-checked at the moment of sending.
    if (!switchGate(sw, switches, ctx).tappable) {
      say(sw.id, switchTapReason(sw, switches, ctx) ?? TURN_ON_FROM_DESKTOP, "note");
      return;
    }
    const body = accessOnRequestBody(workspace, sw, ctx);
    if (!body) {
      say(sw.id, workspace ? TURN_ON_FROM_DESKTOP : WORKSPACE_UNKNOWN);
      void reread();
      return;
    }
    asking.current = true;
    let url = "";
    let login = "";
    try {
      url = scope.httpBase();
      login = scope.username();
    } catch {
      /* no saved entry: the failure line below */
    }
    setBusy(true);
    setSaid(null);
    setPending(sw.id);
    let line: string | null = null;
    try {
      const r = await scopedFetch(scope, "/cli/agent-access/request-on", {
        method: "POST",
        body: JSON.stringify(body),
        headers: { "Content-Type": "application/json" },
        timeoutMs: 15000,
      });
      if (!r.ok) {
        line = requestOnRefusalText(r.text, r.status, login, cliNameOf(scope));
      } else {
        const id = requestOnIdOf(r.text);
        if (!id || !url) {
          line = APPROVAL_FAILED;
        } else {
          // No confirm and no localAuth here: the native screen is the
          // confirm and runs Face ID itself.
          if (live.current) setPending(null);
          const done = await openApproval(scope.id, url, id);
          line = approvalOutcomeText(done.outcome);
        }
      }
    } catch {
      line = UNREACHABLE;
    } finally {
      asking.current = false;
      if (live.current) {
        setBusy(false);
        setPending(null);
      }
    }
    say(sw.id, line);
    await reread();
  };

  const turnOff = async (sw: AccessSwitch) => {
    // Re-checked at the moment of sending: never anything but OFF.
    const gated = switchGate(sw, switches, ctx).tappable;
    const body = gated ? accessOffBody(workspace, sw) : null;
    if (!body) {
      setAsk(null);
      if (!gated) say(sw.id, switchTapReason(sw, switches, ctx) ?? TURN_OFF_FROM_DESKTOP, "note");
      else {
        say(sw.id, WORKSPACE_UNKNOWN);
        void reread();
      }
      return;
    }
    setBusy(true);
    setSaid(null);
    let line: string | null = null;
    try {
      // The device owner confirms (Face ID, passcode fallback) after the
      // confirm and before anything is sent. Not passed: nothing is sent
      // and the switch stays on.
      const check = await confirmWithDevice(deviceReason(sw.label, agentName));
      if (check !== "ok") {
        say(sw.id, deviceCheckText(check));
        return;
      }
      try {
        const r = await scopedFetch(scope, "/cli/agent-access/set", {
          method: "POST",
          body: JSON.stringify(body),
          headers: { "Content-Type": "application/json" },
          timeoutMs: 15000,
        });
        if (!r.ok) line = accessRefusalText(r.text, r.status);
      } catch {
        line = UNREACHABLE;
      }
      say(sw.id, line);
      await reread();
    } finally {
      if (live.current) {
        setBusy(false);
        setAsk(null);
      }
    }
  };

  /** A tap on a switch that can't change: say why under it. When who this
   *  is isn't known, ask the server again. */
  const explain = (sw: AccessSwitch) => {
    if (busy || asking.current) {
      // Its own request is out: "Asking the server…" already shows.
      if (pending !== sw.id) say(sw.id, ONE_AT_A_TIME, "note");
      return;
    }
    say(sw.id, switchTapReason(sw, switches, ctx) ?? (sw.on ? TURN_OFF_FROM_DESKTOP : TURN_ON_FROM_DESKTOP), "note");
    if (writeOn && (!identity || identity.unverified)) {
      void ensureIdentity(scope, { fresh: true }).catch(() => undefined);
    }
  };

  if (!switches.length) return null;

  return (
    <section style={{ marginTop: 20 }} data-testid="agent-permissions-group">
      <h2 className="text-[12px] uppercase tracking-wide font-normal" style={{ color: MUTED, padding: "0 16px 6px" }}>
        Permissions
      </h2>
      {writeOn && identity?.unverified ? (
        // whoami failed: every switch is locked until it reads. Said once
        // here (not only on a tap), with a way to ask again.
        <p className="text-[13px]" style={{ color: MUTED, padding: "0 16px 8px", lineHeight: 1.35 }} data-testid="agent-access-identity">
          {IDENTITY_UNREAD}{" "}
          <button
            type="button"
            className="bg-transparent border-0 p-0 text-[13px]"
            style={{ color: "var(--color-accent-text)" }}
            onClick={() => void ensureIdentity(scope, { fresh: true }).catch(() => undefined)}
            data-testid="agent-access-identity-retry"
          >
            Try again
          </button>
        </p>
      ) : null}
      <div className="k2-tile" data-radius="group" style={{ borderRadius: "var(--radius-group)" }} data-testid="agent-access-switches">
        {switches.map((sw, i) => {
          // 5d: one heading over its per-core sub-switches.
          const coresStart = sw.group === "app_cores" && switches[i - 1]?.group !== "app_cores";
          const inCores = sw.group === "app_cores" && !coresStart;
          return (
            <div key={sw.id}>
              {coresStart ? (
                <div className="text-[15px]" style={{ padding: "12px 16px 2px", borderTop: i ? HAIRLINE : undefined }} data-testid="agent-access-cores">
                  {APP_CORES_LABEL}
                </div>
              ) : null}
              <SwitchRow
                sw={sw}
                divider={i > 0 && !coresStart && !inCores}
                gate={switchGate(sw, switches, ctx)}
                line={pending === sw.id ? { text: ASKING_SERVER, tone: "note" } : said?.id === sw.id ? said.line : null}
                onAsk={() => {
                  if (busy) return explain(sw);
                  setSaid(null);
                  if (sw.on) setAsk(sw);
                  else void turnOn(sw);
                }}
                onExplain={() => explain(sw)}
              />
            </div>
          );
        })}
      </div>
      {!writeOn ? (
        <p className="text-[13px]" style={{ color: MUTED, padding: "8px 16px 0", lineHeight: 1.35 }} data-testid="agent-access-desktop-line">
          To change these, use {product} on your desktop.
        </p>
      ) : null}
      {ask ? (
        <ConfirmOff
          title={confirmOffTitle(ask.label, agentName)}
          busy={busy}
          onYes={() => void turnOff(ask)}
          onNo={() => setAsk(null)}
        />
      ) : null}
    </section>
  );
}

