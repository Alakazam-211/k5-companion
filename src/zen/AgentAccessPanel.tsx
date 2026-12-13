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
  confirmOffTitle,
  deviceReason,
  isMemberRole,
  MASTER_ALLOWED_NOTE,
  requestOnIdOf,
  requestOnRefusalText,
  switchGate,
  type SwitchGate,
} from "./agentAccess";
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
type Identity = { owner?: boolean; role?: string | null } | null;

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

function SwitchRow({
  sw,
  divider,
  gate,
  onAsk,
}: {
  sw: AccessSwitch;
  divider: boolean;
  gate: SwitchGate;
  onAsk: () => void;
}) {
  const labelId = `agent-access-${sw.id.replace(/[^a-z0-9_-]/gi, "-")}`;
  const sub = !!sw.parent || !!sw.group;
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
          testId={`agent-access-switch-${sw.id}`}
        />
      </div>
      {sw.masterAllowed ? (
        <span className="text-[12px]" style={{ color: MUTED, paddingBottom: 6, lineHeight: 1.3 }} data-testid="agent-access-master">
          {MASTER_ALLOWED_NOTE}
        </span>
      ) : null}
      {gate.note ? (
        <span className="text-[12px]" style={{ color: MUTED, paddingBottom: 6, lineHeight: 1.3 }} data-testid="agent-access-note">
          {gate.note}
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
 *  refused, re-reads the row (`onChanged`). */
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
  const [error, setError] = useState<string | null>(null);
  const workspace = accessWorkspaceOf(row);

  const asking = useRef(false);
  const turnOn = async (sw: AccessSwitch) => {
    // One request at a time (a second tap while the screen is up is ignored).
    if (asking.current || busy) return;
    // Re-checked at the moment of sending.
    const body = switchGate(sw, switches, ctx).tappable ? accessOnRequestBody(workspace, sw, ctx) : null;
    if (!body) return;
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
    setError(null);
    try {
      const r = await scopedFetch(scope, "/cli/agent-access/request-on", {
        method: "POST",
        body: JSON.stringify(body),
        headers: { "Content-Type": "application/json" },
        timeoutMs: 15000,
      });
      if (!r.ok) {
        setError(requestOnRefusalText(r.text, r.status, login, cliNameOf(scope)));
      } else {
        const id = requestOnIdOf(r.text);
        if (!id || !url) {
          setError(APPROVAL_FAILED);
        } else {
          // No confirm and no localAuth here: the native screen is the
          // confirm and runs Face ID itself.
          const done = await openApproval(scope.id, url, id);
          setError(approvalOutcomeText(done.outcome));
        }
      }
    } catch {
      setError("Couldn't reach the server. Try again.");
    }
    asking.current = false;
    setBusy(false);
    await onChanged();
  };

  const turnOff = async (sw: AccessSwitch) => {
    // Re-checked at the moment of sending: never anything but OFF.
    const body = switchGate(sw, switches, ctx).tappable ? accessOffBody(workspace, sw) : null;
    if (!body) {
      setAsk(null);
      return;
    }
    setBusy(true);
    setError(null);
    // The device owner confirms (Face ID, passcode fallback) after the
    // confirm and before anything is sent. Not passed: nothing is sent and
    // the switch stays on.
    const check = await confirmWithDevice(deviceReason(sw.label, agentName));
    if (check !== "ok") {
      setError(deviceCheckText(check));
      setBusy(false);
      setAsk(null);
      return;
    }
    try {
      const r = await scopedFetch(scope, "/cli/agent-access/set", {
        method: "POST",
        body: JSON.stringify(body),
        headers: { "Content-Type": "application/json" },
        timeoutMs: 15000,
      });
      if (!r.ok) setError(accessRefusalText(r.text, r.status));
    } catch {
      setError("Couldn't reach the server. Try again.");
    }
    setBusy(false);
    setAsk(null);
    await onChanged();
  };

  if (!switches.length) return null;

  return (
    <section style={{ marginTop: 20 }} data-testid="agent-permissions-group">
      <h2 className="text-[12px] uppercase tracking-wide font-normal" style={{ color: MUTED, padding: "0 16px 6px" }}>
        Permissions
      </h2>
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
                onAsk={() => (sw.on ? setAsk(sw) : void turnOn(sw))}
              />
            </div>
          );
        })}
      </div>
      {error ? (
        <p role="alert" className="text-[13px]" style={{ color: "var(--color-status-error-text)", padding: "8px 16px 0", lineHeight: 1.35 }} data-testid="agent-access-error">
          {error}
        </p>
      ) : null}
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

