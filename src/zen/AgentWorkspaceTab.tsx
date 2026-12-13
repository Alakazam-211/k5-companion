import { useEffect, useState, type ReactNode } from "react";
import type { ServerScope } from "../api/scope";
import { scopedFetch } from "../api/scopedFetch";
import { canCreateWorkspace } from "./newWorkspace";
import {
  okData,
  parseApiKeyNames,
  parseAppHistory,
  parseApps,
  parseConnections,
  parseHeartbeats,
  parseInboxCount,
  parsePublished,
  parseReminders,
  parseWorktrees,
  sectionView,
  WS_SECTION_FLOOR,
  WS_SECTION_TITLE,
  type Read,
  type WsItem,
  type WsSectionId,
} from "./agentWorkspace";

const MUTED = "var(--color-text-muted)";
const HAIRLINE = "0.5px solid var(--color-wash-2)";

type Row = Record<string, unknown>;
type Identity = { owner?: boolean; role?: string | null } | null;

type RouteId =
  | "heartbeats"
  | "heartbeatsArchived"
  | "reminders"
  | "connections"
  | "apps"
  | "publish"
  | "leftovers"
  | "apiKeys"
  | "inbox";

/** Which reads each section needs (Worktrees reads none: the row). */
const SECTION_ROUTES: Record<WsSectionId, RouteId[]> = {
  heartbeats: ["heartbeats", "heartbeatsArchived", "reminders"],
  connections: ["connections"],
  apps: ["apps"],
  published: ["publish", "leftovers"],
  api: ["apiKeys"],
  worktrees: [],
  inbox: ["inbox"],
};

const SECTIONS: WsSectionId[] = ["heartbeats", "connections", "apps", "published", "api", "worktrees", "inbox"];

function routeOf(id: RouteId, path: string): { path: string; query?: Record<string, string> } {
  switch (id) {
    case "heartbeats":
      return { path: "/cli/heartbeat/list", query: { project: path } };
    case "heartbeatsArchived":
      return { path: "/cli/heartbeat/list-archived", query: { project: path } };
    case "reminders":
      return { path: "/cli/heartbeat/reminder/list", query: { project: path } };
    case "connections":
      return { path: "/cli/connections", query: { action: "list", project: path } };
    case "apps":
      return { path: "/cli/app/list", query: { workspace: path } };
    case "publish":
      return { path: "/cli/publish/list", query: { project: path } };
    case "leftovers":
      return { path: "/cli/publish/leftovers", query: { project: path } };
    case "apiKeys":
      return { path: "/cli/api-keys/list" };
    case "inbox":
      return { path: "/cli/inbox/list", query: { project: path } };
  }
}

/** One GET as a Read. The body is never logged (the API keys' route). */
async function read(scope: ServerScope, path: string, query?: Record<string, string>): Promise<Read> {
  try {
    const r = await scopedFetch(scope, path, { query, timeoutMs: 15000 });
    if (r.status === 403) return { state: "forbidden" };
    if (!r.ok) return { state: "error" };
    try {
      return { state: "ok", data: JSON.parse(r.text) };
    } catch {
      return { state: "error" };
    }
  } catch {
    return { state: "error" };
  }
}

function Items({ items, empty }: { items: WsItem[]; empty: string }) {
  if (!items.length) {
    return (
      <div className="text-[14px]" style={{ color: MUTED, padding: "12px 16px" }} data-testid="ws-empty">
        {empty}
      </div>
    );
  }
  return (
    <>
      {items.map((it, i) => (
        <div key={it.key} style={{ padding: "10px 16px", borderTop: i ? HAIRLINE : undefined }} data-testid="ws-item">
          <div className="text-[15px] truncate">{it.title}</div>
          {it.sub ? (
            <div className="text-[12px] truncate" style={{ color: MUTED, marginTop: 2 }}>
              {it.sub}
            </div>
          ) : null}
        </div>
      ))}
    </>
  );
}

function AppRow({ scope, app, divider }: { scope: ServerScope; app: WsItem & { appId: string }; divider: boolean }) {
  const [open, setOpen] = useState(false);
  const [history, setHistory] = useState<Read | null>(null);
  const toggle = () => {
    const next = !open;
    setOpen(next);
    if (next && !history) {
      setHistory({ state: "loading" });
      void read(scope, "/cli/app/history", { app: app.appId, limit: "10" }).then(setHistory);
    }
  };
  return (
    <div style={{ borderTop: divider ? HAIRLINE : undefined }} data-testid="ws-app">
      <button
        type="button"
        className="w-full text-left bg-transparent border-0 flex items-center justify-between"
        style={{ padding: "10px 16px", gap: 12, color: "var(--color-text-primary)" }}
        aria-expanded={open}
        onClick={toggle}
        data-testid="ws-app-toggle"
      >
        <span className="min-w-0">
          <span className="block text-[15px] truncate">{app.title}</span>
          {app.sub ? (
            <span className="block text-[12px] truncate" style={{ color: MUTED, marginTop: 2 }}>
              {app.sub}
            </span>
          ) : null}
        </span>
        <span className="shrink-0 text-[12px]" style={{ color: MUTED }}>
          {open ? "Hide deploys" : "Deploys"}
        </span>
      </button>
      {open ? (
        <div style={{ paddingLeft: 16 }} data-testid="ws-app-history">
          {history?.state === "ok" ? (
            <Items items={parseAppHistory(history.data)} empty="No deploys yet." />
          ) : history?.state === "loading" ? null : (
            <div className="text-[13px]" style={{ color: MUTED, padding: "8px 16px 12px" }}>
              Couldn't load its deploys.
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}

function Section({ id, children }: { id: WsSectionId; children: ReactNode }) {
  return (
    <section style={{ marginTop: 20 }} data-testid={`ws-section-${id}`}>
      <h2 className="text-[12px] uppercase tracking-wide font-normal" style={{ color: MUTED, padding: "0 16px 6px" }}>
        {WS_SECTION_TITLE[id]}
      </h2>
      <div className="k2-tile" data-radius="group" style={{ borderRadius: "var(--radius-group)" }}>
        {children}
      </div>
    </section>
  );
}

const QUIET_ERROR = "Couldn't load this.";

/** The Workspace tab: the desktop WorkspacePanel's sections, to read.
 *  A section shows only when this login's role meets its routes' floor;
 *  one refused with 403 is hidden, one that fails otherwise says so
 *  quietly. */
export function AgentWorkspaceTab({ scope, row, identity }: { scope: ServerScope; row: Row; identity: Identity }) {
  const path = typeof row.path === "string" ? row.path : "";
  const shown = SECTIONS.filter((id) => canCreateWorkspace(identity, WS_SECTION_FLOOR[id]));
  const wanted = [...new Set(shown.flatMap((id) => SECTION_ROUTES[id]))];
  const wantedKey = wanted.join(",");
  const [reads, setReads] = useState<Partial<Record<RouteId, Read>>>({});

  useEffect(() => {
    if (!path) return;
    let live = true;
    const ids = wantedKey ? (wantedKey.split(",") as RouteId[]) : [];
    setReads(Object.fromEntries(ids.map((id) => [id, { state: "loading" } as Read])));
    for (const id of ids) {
      const r = routeOf(id, path);
      void read(scope, r.path, r.query).then((out) => {
        if (live) setReads((prev) => ({ ...prev, [id]: out }));
      });
    }
    return () => {
      live = false;
    };
  }, [scope, path, wantedKey]);

  const readsOf = (id: WsSectionId) => SECTION_ROUTES[id].map((r) => reads[r] ?? ({ state: "loading" } as Read));

  return (
    <div data-testid="agent-workspace-tab">
      {shown.map((id) => {
        if (id === "worktrees") {
          return (
            <Section key={id} id={id}>
              <Items items={parseWorktrees(row)} empty="No worktrees." />
            </Section>
          );
        }
        const view = sectionView(readsOf(id));
        if (view === "hidden") return null;
        if (view === "loading") {
          return (
            <Section key={id} id={id}>
              <div className="text-[14px]" style={{ color: MUTED, padding: "12px 16px" }}>
                Loading…
              </div>
            </Section>
          );
        }
        if (view === "error") {
          return (
            <Section key={id} id={id}>
              <div className="text-[14px]" style={{ color: MUTED, padding: "12px 16px" }} data-testid="ws-error">
                {QUIET_ERROR}
              </div>
            </Section>
          );
        }
        return (
          <Section key={id} id={id}>
            {id === "heartbeats" ? (
              <Items
                items={[
                  ...parseHeartbeats(okData(reads.heartbeats)),
                  ...parseReminders(okData(reads.reminders)),
                  ...parseHeartbeats(okData(reads.heartbeatsArchived), true),
                ]}
                empty="No heartbeats."
              />
            ) : id === "connections" ? (
              <Items items={parseConnections(okData(reads.connections))} empty="No connected agents." />
            ) : id === "apps" ? (
              (() => {
                const apps = parseApps(okData(reads.apps));
                return apps.length ? (
                  apps.map((a, i) => <AppRow key={a.key} scope={scope} app={a} divider={i > 0} />)
                ) : (
                  <Items items={[]} empty="No Apps." />
                );
              })()
            ) : id === "published" ? (
              <Items items={parsePublished(okData(reads.publish), okData(reads.leftovers))} empty="Nothing published." />
            ) : id === "api" ? (
              <Items items={parseApiKeyNames(okData(reads.apiKeys), row)} empty="No API keys for this workspace." />
            ) : (
              <InboxCount data={okData(reads.inbox)} />
            )}
            {readsOf(id).some((r) => r.state === "error") ? (
              <div className="text-[12px]" style={{ color: MUTED, padding: "0 16px 10px" }} data-testid="ws-error">
                Some of this couldn't load.
              </div>
            ) : null}
          </Section>
        );
      })}
    </div>
  );
}

function InboxCount({ data }: { data: unknown }) {
  const n = parseInboxCount(data);
  return (
    <div className="flex items-center justify-between text-[15px]" style={{ minHeight: 44, padding: "10px 16px" }} data-testid="ws-inbox-count">
      <span>Items</span>
      <span style={{ color: MUTED }}>{n === null ? "—" : n}</span>
    </div>
  );
}
