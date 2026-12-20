import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { agentAccessSignedOnOn, agentAccessWriteOn, type ServerScope } from "../api/scope";
import { scopedFetch } from "../api/scopedFetch";
import {
  accessOnRequestBody,
  accessRefusalText,
  accessSetBody,
  accessWorkspaceOf,
  APPROVAL_FAILED,
  approvalOutcomeText,
  ASKING_SERVER,
  IDENTITY_UNREAD,
  isMemberRole,
  MASTER_ALLOWED_NOTE,
  ONE_AT_A_TIME,
  PHONE_ON_CODE,
  refusalCodeOf,
  requestOnIdOf,
  requestOnRefusalText,
  SAVING,
  signedOnFallback,
  switchGate,
  switchTapReason,
  TURN_OFF_FROM_DESKTOP,
  TURN_ON_FROM_DESKTOP,
  UNREACHABLE,
  WORKSPACE_UNKNOWN,
  type SwitchGate,
} from "./agentAccess";
import { ensureIdentity } from "../lib/sessionAuthor";
import { endedSessionCode } from "../lib/endedSession";
import { openApproval } from "./approvals";
import { cliNameOf, productNameOf } from "../lib/serverBrand";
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
 *  `reload` (after a switch write). Tied to the server and the agent it was
 *  read for: another agent (or server) shown starts from nothing, and an
 *  answer that comes back after that, or after a newer read began, is
 *  dropped. A slow answer never shows one agent's switches under
 *  another's name. */
export function useProjectRow(scope: ServerScope, projectId: string) {
  const key = `${scope.id}\u0000${projectId}`;
  const [held, setHeld] = useState<{ key: string; row: Row | null; failed: boolean }>({ key, row: null, failed: false });
  const live = useRef(true);
  /** The key now asked for, and the newest read's number. */
  const now = useRef(key);
  now.current = key;
  const latest = useRef(0);
  const load = useCallback(async () => {
    const mine = ++latest.current;
    let next: Row | null = null;
    try {
      const r = await scopedFetch(scope, "/cli/projects/list", { timeoutMs: 15000 });
      next = r.ok ? projectRowOf(JSON.parse(r.text), projectId) : null;
    } catch {
      next = null;
    }
    // Gone, another agent now, or a newer read already out: not this one's.
    if (!live.current || now.current !== key || mine !== latest.current) return;
    setHeld((h) => {
      const same = h.key === key;
      if (next) return { key, row: next, failed: false };
      // A failed re-read keeps what was shown.
      if (same && h.row) return h;
      return { key, row: null, failed: true };
    });
  }, [scope, projectId, key]);
  useEffect(() => {
    live.current = true;
    void load();
    return () => {
      live.current = false;
    };
  }, [load]);
  // Only what was read for this server and agent.
  const mine = held.key === key;
  return { row: mine ? held.row : null, failed: mine && held.failed, reload: load };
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

/** A line under one switch: why a tap did nothing (note style), what's
 *  happening, or what went wrong (error style). */
type RowLine = { text: string; tone: "note" | "error" };

function SwitchRow({
  sw,
  divider,
  gate,
  line,
  busy,
  onAsk,
  onExplain,
}: {
  sw: AccessSwitch;
  divider: boolean;
  gate: SwitchGate;
  line: RowLine | null;
  /** Its change is on its way: the switch shows the asked-for state,
   *  dimmed, and a tap waits. */
  busy: boolean;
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
      data-busy={busy ? "1" : undefined}
    >
      <div className="flex items-center justify-between" style={{ gap: 12, minHeight: 44 }}>
        <span id={labelId} className="min-w-0" style={{ opacity: gate.disabled ? 0.5 : 1, lineHeight: 1.3 }}>
          {sw.label}
        </span>
        <Switch
          on={sw.on}
          disabled={gate.disabled}
          readOnly={!gate.tappable}
          busy={busy}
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
 *  change takes one tap, on or off: `POST /cli/agent-access/set` with the
 *  new value, no confirm and no Face ID (K5 0.47.0: the role decides).
 *  While it's on its way the switch shows the asked-for state, dimmed, and
 *  another tap waits; a refusal puts it back with a line under it. Only
 *  when a 0.46.20 server answers `phone_on_needs_signed_approval` does ON
 *  go through its signed approval (request-on, then the native approval
 *  screen), on iOS. Every write, done or refused, re-reads the row
 *  (`onChanged`). Every tap says something under its own switch when it
 *  can't change, or when the server refused. */
export function AgentAccessPanel({
  scope,
  row,
  identity,
  onChanged,
  topRow,
}: {
  scope: ServerScope;
  row: Row;
  /** The agent's name (kept for callers; nothing here asks with it now). */
  agentName?: string;
  identity: Identity;
  onChanged: () => Promise<unknown> | void;
  /** A row drawn first in the Permissions tile (the Admin Agent switch). */
  topRow?: ReactNode;
}) {
  const writeOn = agentAccessWriteOn(scope);
  const product = productNameOf(scope);
  const signedOn = agentAccessSignedOnOn(scope);
  const ios = isIosWebView();
  const ctx = { writeOn, signedOn, ios, identity };
  // A change the server took: shown until the next row arrives (so a
  // re-read that fails still shows the server's answer).
  const [applied, setApplied] = useState<Record<string, boolean>>({});
  useEffect(() => setApplied({}), [row]);
  const switches = agentAccessSwitches(row, isMemberRole(identity), product).map((s) =>
    s.id in applied ? { ...s, on: applied[s.id] } : s
  );
  // The one line shown, under the switch it is about.
  const [said, setSaid] = useState<{ id: string; line: RowLine } | null>(null);
  // The switch whose change is on its way, and the value asked for.
  const [pending, setPending] = useState<{ id: string; value: boolean; line: string } | null>(null);
  const workspace = accessWorkspaceOf(row);
  // The workspace now shown: a late answer for another agent says nothing.
  const shownWorkspace = useRef(workspace);
  shownWorkspace.current = workspace;
  useEffect(() => setSaid(null), [workspace]);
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

  /** 0.46.20's signed approval, after `/set` asked for it: request-on,
   *  then the native approval screen (it is the confirm, and runs Face ID
   *  itself). What to say, or null. */
  const signedApproval = async (sw: AccessSwitch): Promise<string | null> => {
    const body = accessOnRequestBody(workspace, sw, ctx);
    if (!body) return TURN_ON_FROM_DESKTOP;
    let url = "";
    let login = "";
    try {
      url = scope.httpBase();
      login = scope.username();
    } catch {
      /* no saved entry: the failure line below */
    }
    if (live.current) setPending({ id: sw.id, value: false, line: ASKING_SERVER });
    const r = await scopedFetch(scope, "/cli/agent-access/request-on", {
      method: "POST",
      body: JSON.stringify(body),
      headers: { "Content-Type": "application/json" },
      timeoutMs: 15000,
    });
    if (!r.ok) return requestOnRefusalText(r.text, r.status, login, cliNameOf(scope));
    const id = requestOnIdOf(r.text);
    if (!id || !url) return APPROVAL_FAILED;
    if (live.current) setPending(null);
    const done = await openApproval(scope.id, url, id);
    return approvalOutcomeText(done.outcome);
  };

  const asking = useRef(false);
  /** One tap: `/set` with the switch's new value. */
  const change = async (sw: AccessSwitch) => {
    // One change at a time: a tap while one is out says so.
    if (asking.current) {
      if (pending?.id !== sw.id) say(sw.id, ONE_AT_A_TIME, "note");
      return;
    }
    const value = !sw.on;
    // Re-checked at the moment of sending.
    if (!switchGate(sw, switches, ctx).tappable) {
      say(sw.id, switchTapReason(sw, switches, ctx) ?? (value ? TURN_ON_FROM_DESKTOP : TURN_OFF_FROM_DESKTOP), "note");
      return;
    }
    const body = accessSetBody(workspace, sw, value);
    if (!body) {
      say(sw.id, workspace ? (value ? TURN_ON_FROM_DESKTOP : TURN_OFF_FROM_DESKTOP) : WORKSPACE_UNKNOWN);
      void reread();
      return;
    }
    const sentFor = workspace;
    asking.current = true;
    setSaid(null);
    setPending({ id: sw.id, value, line: SAVING });
    let line: string | null = null;
    let took = false;
    try {
      const r = await scopedFetch(scope, "/cli/agent-access/set", {
        method: "POST",
        body: JSON.stringify(body),
        headers: { "Content-Type": "application/json" },
        timeoutMs: 15000,
      });
      if (r.ok) took = true;
      else if (value && r.status === 403 && refusalCodeOf(r.text) === PHONE_ON_CODE && signedOnFallback(ctx)) {
        // Only 0.46.20 answers this, before any write.
        line = await signedApproval(sw);
      } else {
        line = accessRefusalText(r.text, r.status, {
          value,
          signIn: endedSessionCode(scope.id, "device_session_ended") === "signin_required",
        });
      }
    } catch {
      line = UNREACHABLE;
    } finally {
      asking.current = false;
    }
    if (!live.current) return;
    setPending(null);
    // Another agent is shown now: its switches aren't this answer's.
    if (shownWorkspace.current !== sentFor) return;
    if (took) setApplied((a) => ({ ...a, [sw.id]: value }));
    say(sw.id, line);
    await reread();
  };

  /** A tap on a switch that can't change: say why under it. When who this
   *  is isn't known, ask the server again. */
  const explain = (sw: AccessSwitch) => {
    if (asking.current) {
      // Its own change is out: "Saving…" already shows.
      if (pending?.id !== sw.id) say(sw.id, ONE_AT_A_TIME, "note");
      return;
    }
    say(sw.id, switchTapReason(sw, switches, ctx) ?? (sw.on ? TURN_OFF_FROM_DESKTOP : TURN_ON_FROM_DESKTOP), "note");
    if (writeOn && (!identity || identity.unverified)) {
      void ensureIdentity(scope, { fresh: true }).catch(() => undefined);
    }
  };

  if (!switches.length && !topRow) return null;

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
        {topRow}
        {switches.map((sw, i) => {
          // 5d: one heading over its per-core sub-switches.
          const coresStart = sw.group === "app_cores" && switches[i - 1]?.group !== "app_cores";
          const inCores = sw.group === "app_cores" && !coresStart;
          const mine = pending?.id === sw.id ? pending : null;
          const first = i === 0 && !topRow;
          return (
            <div key={sw.id}>
              {coresStart ? (
                <div className="text-[15px]" style={{ padding: "12px 16px 2px", borderTop: first ? undefined : HAIRLINE }} data-testid="agent-access-cores">
                  {APP_CORES_LABEL}
                </div>
              ) : null}
              <SwitchRow
                sw={mine && mine.line === SAVING ? { ...sw, on: mine.value } : sw}
                divider={!first && !coresStart && !inCores}
                gate={switchGate(sw, switches, ctx)}
                busy={!!mine}
                line={mine ? { text: mine.line, tone: "note" } : said?.id === sw.id ? said.line : null}
                onAsk={() => {
                  if (asking.current) return explain(sw);
                  setSaid(null);
                  void change(sw);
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
    </section>
  );
}
