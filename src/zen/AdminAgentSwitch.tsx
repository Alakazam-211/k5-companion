// K5 Admin Agents on the phone, for the server's owner only (owner
// 2026-12-19: "If the user is an owner they can do it."). Where the
// desktop puts them: one agent's switch in its Permissions (the drawer's
// top row, labelled by what it does; Settings' own group, named), and the
// server's switch in the server's settings. An Admin is refused
// `owner_only` by the server, so neither shows for anyone but the Owner.
//
// OFF is one tap. ON: the server asks the Owner to confirm it's them
// (403 `vault_presence_required` with `confirm`); the confirm sheet takes
// their own sign-in password, turns it into a one-use token
// (`/cli/vault/confirm/finish`) and the same request goes again with it.
// Cancel changes nothing and says nothing. The password lives only in the
// sheet's field until it is sent, to that server, in that one request.

import { useCallback, useEffect, useRef, useState } from "react";
import {
  ADMIN_AGENT_DRAWER_LABEL,
  ADMIN_AGENT_HINT,
  ADMIN_AGENTS_HINT,
  ADMIN_FAILED,
  ADMIN_LOAD_FAILED,
  ADMIN_NO_CHECK,
  adminAgentLabel,
  adminAgentsLabel,
  readAdminAgent,
  readAdminAgents,
  setAdminAgent,
  setAdminAgents,
  type AdminAnswer,
  type AdminConfirm,
  type AdminServerStatus,
} from "../api/adminAgent";
import { adminAgentsAvailable, adminAgentsOn, refreshBootStatus, type ServerScope } from "../api/scope";
import { productNameOf } from "../lib/serverBrand";
import { isServerOwner } from "./agentAccess";
import { PermissionConfirmSheet } from "./PermissionConfirmSheet";
import { Switch } from "./ZenSettings";

const MUTED = "var(--color-text-muted)";
const HAIRLINE = "0.5px solid var(--color-wash-2)";

type Identity = { owner?: boolean; role?: string | null; unverified?: boolean } | null;

/** Does this login see the agent's Admin Agent switch? The Owner, on a
 *  server whose Admin Agents are on. */
export function showAdminAgentSwitch(scope: ServerScope, identity: Identity): boolean {
  return adminAgentsOn(scope) && isServerOwner(identity);
}

/** Does this login see the server's Admin Agents switch? The Owner, on a
 *  server that can have them. */
export function showAdminAgentsSwitch(scope: ServerScope, identity: Identity): boolean {
  return adminAgentsAvailable(scope) && isServerOwner(identity);
}

/** A switch whose ON may ask the Owner to confirm it's them. */
function useConfirmedToggle(send: (on: boolean, token?: string) => Promise<AdminAnswer>, onDone: (on: boolean) => void) {
  const [busy, setBusy] = useState(false);
  /** The state asked for while it's on its way (or the sheet is open). */
  const [target, setTarget] = useState<boolean | null>(null);
  const [line, setLine] = useState<string | null>(null);
  const [ask, setAsk] = useState<(AdminConfirm & { on: boolean }) | null>(null);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const toggle = async (next: boolean) => {
    if (busy) return;
    setBusy(true);
    setTarget(next);
    setLine(null);
    const a = await send(next);
    if (!live.current) return;
    if (a.ok) {
      onDone(next);
      setBusy(false);
      setTarget(null);
    } else if (a.confirm) {
      // Stays busy (and shows what was asked for) while the sheet is open.
      setAsk({ ...a.confirm, on: next });
    } else {
      setLine(a.text);
      setBusy(false);
      setTarget(null);
    }
  };
  const confirmed = async (token: string): Promise<string | null> => {
    const wanted = ask;
    if (!wanted) return null;
    const a = await send(wanted.on, token);
    if (!live.current) return null;
    setAsk(null);
    setBusy(false);
    setTarget(null);
    if (a.ok) onDone(wanted.on);
    else setLine(a.confirm ? ADMIN_FAILED : a.text);
    return null;
  };
  // Cancel: nothing changed, nothing to say.
  const cancel = () => {
    setAsk(null);
    setBusy(false);
    setTarget(null);
  };
  return { busy, target, line, ask, toggle, confirmed, cancel };
}

function loginOf(scope: ServerScope): string | undefined {
  try {
    return scope.username() || undefined;
  } catch {
    return undefined;
  }
}

function Row({
  label,
  hint,
  on,
  busy,
  loaded,
  line,
  note,
  divider,
  onToggle,
  onExplain,
  testId,
}: {
  label: string;
  hint?: string;
  on: boolean;
  busy: boolean;
  loaded: boolean;
  line: string | null;
  note?: string | null;
  divider?: boolean;
  onToggle: () => void;
  onExplain: () => void;
  testId: string;
}) {
  const labelId = `${testId}-label`;
  return (
    <div
      className="flex flex-col text-[15px]"
      style={{ padding: "6px 12px 6px 16px", borderTop: divider ? HAIRLINE : undefined }}
      data-testid={testId}
      data-on={on ? "1" : "0"}
    >
      <div className="flex items-center justify-between" style={{ gap: 12, minHeight: 44 }}>
        <span id={labelId} className="min-w-0" style={{ lineHeight: 1.3 }}>
          {label}
        </span>
        <Switch
          on={on}
          disabled={false}
          readOnly={!loaded}
          busy={busy}
          labelledBy={labelId}
          onToggle={onToggle}
          onExplain={onExplain}
          testId={`${testId}-switch`}
        />
      </div>
      {hint ? (
        <span className="text-[12px]" style={{ color: MUTED, paddingBottom: 6, lineHeight: 1.35 }} data-testid={`${testId}-hint`}>
          {hint}
        </span>
      ) : null}
      {note ? (
        <span className="text-[12px]" style={{ color: MUTED, paddingBottom: 6, lineHeight: 1.35 }} data-testid={`${testId}-note`}>
          {note}
        </span>
      ) : null}
      {line ? (
        <span role="alert" className="text-[13px]" style={{ color: "var(--color-status-error-text)", paddingBottom: 6, lineHeight: 1.35 }} data-testid={`${testId}-error`}>
          {line}
        </span>
      ) : null}
    </div>
  );
}

function Sheet({
  scope,
  ask,
  headline,
  onConfirmed,
  onCancel,
}: {
  scope: ServerScope;
  ask: AdminConfirm;
  headline: string;
  onConfirmed: (token: string) => Promise<string | null>;
  onCancel: () => void;
}) {
  return (
    <PermissionConfirmSheet
      scope={scope}
      action={ask.action}
      requestId={ask.secretId}
      headline={headline}
      title="Confirm it's you"
      allowLabel="Turn on"
      busyLabel="Turning on…"
      loginOnly
      login={loginOf(scope)}
      unavailableText={ADMIN_NO_CHECK}
      zIndex={90}
      onConfirmed={onConfirmed}
      onCancel={onCancel}
    />
  );
}

/** One agent's Admin Agent switch. `compact`: the drawer's top row of
 *  Permissions; else Settings' own group, named, with the hint. The caller
 *  shows it only when `showAdminAgentSwitch`. */
export function AdminAgentSwitch({
  scope,
  projectId,
  agentName,
  compact,
}: {
  scope: ServerScope;
  /** The agent's project id (the routes' `workspace`). */
  projectId: string;
  agentName: string;
  compact: boolean;
}) {
  const product = productNameOf(scope);
  const [on, setOn] = useState<boolean | null>(null);
  const [failed, setFailed] = useState(false);
  const load = useCallback(async () => {
    const v = await readAdminAgent(scope, projectId);
    setOn(v);
    setFailed(v === null);
  }, [scope, projectId]);
  useEffect(() => {
    let live = true;
    setOn(null);
    setFailed(false);
    void readAdminAgent(scope, projectId).then((v) => {
      if (!live) return;
      setOn(v);
      setFailed(v === null);
    });
    return () => {
      live = false;
    };
  }, [scope, projectId]);
  const t = useConfirmedToggle(
    (next, token) => setAdminAgent(scope, projectId, next, token),
    (next) => setOn(next)
  );
  const label = compact ? ADMIN_AGENT_DRAWER_LABEL : adminAgentLabel(product);
  const row = (
    <Row
      label={label}
      hint={compact ? undefined : ADMIN_AGENT_HINT}
      on={t.target ?? on === true}
      busy={t.busy}
      loaded={on !== null}
      line={t.line ?? (failed ? ADMIN_LOAD_FAILED : null)}
      onToggle={() => {
        if (on === null) return;
        void t.toggle(!on);
      }}
      onExplain={() => {
        if (on === null && !t.busy) void load();
      }}
      testId="admin-agent-row"
    />
  );
  const sheet = t.ask ? (
    <Sheet
      scope={scope}
      ask={t.ask}
      headline={`Turn on ${adminAgentLabel(product)} for ${agentName}`}
      onConfirmed={t.confirmed}
      onCancel={t.cancel}
    />
  ) : null;
  if (compact) {
    return (
      <>
        {row}
        {sheet}
      </>
    );
  }
  return (
    <section style={{ marginTop: 20 }} data-testid="admin-agent-group">
      <h2 className="text-[12px] uppercase tracking-wide font-normal" style={{ color: MUTED, padding: "0 16px 6px" }}>
        {adminAgentLabel(product)}
      </h2>
      <div className="k2-tile" data-radius="group" style={{ borderRadius: "var(--radius-group)" }}>
        {row}
      </div>
      {sheet}
    </section>
  );
}

/** The server's Admin Agents switch, in the server's settings. The caller
 *  shows it only when `showAdminAgentsSwitch`. */
export function AdminAgentsGroup({ scope }: { scope: ServerScope }) {
  const product = productNameOf(scope);
  const [status, setStatus] = useState<AdminServerStatus | null>(null);
  const [failed, setFailed] = useState(false);
  const load = useCallback(async () => {
    const s = await readAdminAgents(scope);
    setStatus(s);
    setFailed(s === null);
  }, [scope]);
  useEffect(() => {
    let live = true;
    void readAdminAgents(scope).then((s) => {
      if (!live) return;
      setStatus(s);
      setFailed(s === null);
    });
    return () => {
      live = false;
    };
  }, [scope]);
  const t = useConfirmedToggle(
    (next, token) => setAdminAgents(scope, next, token),
    (next) => {
      setStatus((s) => (s ? { ...s, on: next } : s));
      // The agents' own switches show once the server lists the switch on.
      void refreshBootStatus(scope).catch(() => null);
    }
  );
  const on = status?.on === true;
  const why = status && !on && status.notReady.length ? status.notReady.map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(". ") + "." : null;
  return (
    <section style={{ marginTop: 20 }} data-testid="admin-agents-group">
      <h2 className="text-[12px] uppercase tracking-wide font-normal" style={{ color: MUTED, padding: "0 16px 6px" }}>
        {adminAgentsLabel(product)}
      </h2>
      <div className="k2-tile" data-radius="group" style={{ borderRadius: "var(--radius-group)" }}>
        <Row
          label="Admin Agents on this server"
          hint={ADMIN_AGENTS_HINT}
          on={t.target ?? on}
          busy={t.busy}
          loaded={status !== null}
          line={t.line ?? (failed ? ADMIN_LOAD_FAILED : null)}
          note={why}
          onToggle={() => {
            if (!status) return;
            void t.toggle(!on);
          }}
          onExplain={() => {
            if (!status && !t.busy) void load();
          }}
          testId="admin-agents-row"
        />
      </div>
      {t.ask ? (
        <Sheet
          scope={scope}
          ask={t.ask}
          headline={`Turn on ${adminAgentsLabel(product)} for this server`}
          onConfirmed={t.confirmed}
          onCancel={t.cancel}
        />
      ) : null}
    </section>
  );
}
