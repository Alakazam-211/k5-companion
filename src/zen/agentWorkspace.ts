// The agent drawer's Workspace tab (read-only): the desktop's
// WorkspacePanel sections, from K2's own routes. Pure parsers: any shape
// they don't know gives an empty list, never a throw.
//
// Routes (all GET, Member floor unless named):
//   Heartbeats  /cli/heartbeat/list, /cli/heartbeat/list-archived,
//               /cli/heartbeat/reminder/list   ?project=<path>   (bare arrays)
//   Connected   /cli/connections?action=list&project=<path>  {connections:[…]}
//   Apps        /cli/app/list?workspace=<path>  {apps:[…]}; a row's deploys
//               /cli/app/history?app=<appId>&limit=10  {deployments:[…]}
//   Published   /cli/publish/list?project=<path>  {services:[…]},
//               /cli/publish/leftovers?project=<path>  {leftovers:[…]}
//   API         /cli/api-keys/list  {keys:[…]}  OWNER floor; names only
//   Worktrees   the /cli/projects/list row's `workspaces`
//   Inbox       /cli/inbox/list?project=<path>  (bare array; a count)

export type WsItem = { key: string; title: string; sub?: string };

type Obj = Record<string, unknown>;

const obj = (v: unknown): Obj | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : null);
const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const arrayOf = (v: unknown): Obj[] => (Array.isArray(v) ? v.map(obj).filter((x): x is Obj => !!x) : []);
const listIn = (data: unknown, key: string): Obj[] => arrayOf(obj(data)?.[key]);
const off = (v: unknown) => v === false || v === 0 || v === "0";

/** Unique keys, whatever the rows carry. */
function keyed(items: Omit<WsItem, "key">[], prefix: string): WsItem[] {
  return items.map((it, i) => ({ key: `${prefix}:${i}:${it.title}`, ...it }));
}

/** `heartbeat/list` and `list-archived`: `AgentHeartbeat[]`. */
export function parseHeartbeats(data: unknown, archived = false): WsItem[] {
  return keyed(
    arrayOf(data)
      .filter((h) => str(h.name))
      .map((h) => {
        const bits = [str(h.frequency), archived ? "Archived" : off(h.enabled) ? "Off" : ""].filter(Boolean);
        return { title: str(h.name), ...(bits.length ? { sub: bits.join(" · ") } : {}) };
      }),
    archived ? "hb-archived" : "hb"
  );
}

/** `heartbeat/reminder/list`: `text` is the title; when it fires while
 *  pending, else how it ended. */
export function parseReminders(data: unknown): WsItem[] {
  return keyed(
    arrayOf(data)
      .filter((r) => str(r.text) || str(r.name))
      .map((r) => {
        const state = str(r.state);
        const when = state === "pending" || !state ? str(r.fireAt) : state;
        return { title: str(r.text) || str(r.name), sub: when ? `Reminder · ${when}` : "Reminder" };
      }),
    "reminder"
  );
}

/** `connections?action=list`: local and federated peers. */
export function parseConnections(data: unknown): WsItem[] {
  return keyed(
    listIn(data, "connections")
      .map((c) => {
        if (c.remote === true) {
          const title = str(c.displayName) || str(c.agent) || str(c.address);
          const host = str(c.host);
          return { title, sub: host ? `Another server · ${host}` : "Another server" };
        }
        return { title: str(c.projectName) || str(c.path), sub: c.reachable === false ? "Unreachable" : "Connected" };
      })
      .filter((c) => c.title),
    "conn"
  );
}

/** `app/list?workspace=`: one row per App (`appId`). */
export function parseApps(data: unknown): (WsItem & { appId: string })[] {
  const rows = listIn(data, "apps")
    .filter((a) => str(a.appId))
    .map((a) => {
      const state = str(a.state);
      return { appId: str(a.appId), title: str(a.label) || str(a.appId), ...(state ? { sub: state } : {}) };
    });
  return rows.map((r, i) => ({ key: `app:${i}:${r.appId}`, ...r }));
}

/** `app/history?app=`: its deploys, newest first as sent. */
export function parseAppHistory(data: unknown): WsItem[] {
  return keyed(
    listIn(data, "deployments").map((d) => {
      const seed = str(d.toSeed).slice(0, 12);
      const what = [str(d.kind), str(d.result)].filter(Boolean).join(" · ");
      const actor = str(d.actor);
      return { title: [seed, what].filter(Boolean).join(" ") || "Deploy", ...(actor ? { sub: `by ${actor}` } : {}) };
    }),
    "deploy"
  );
}

/** `publish/list` and `publish/leftovers`: published services, then the
 *  leftover addresses. */
export function parsePublished(services: unknown, leftovers: unknown): WsItem[] {
  const svc = listIn(services, "services")
    .filter((s) => str(s.name))
    .map((s) => {
      const bits = [str(s.cmd) === "(app)" ? "App" : "", str(s.status), str(s.url)].filter(Boolean);
      return { title: str(s.name), ...(bits.length ? { sub: bits.join(" · ") } : {}) };
    });
  const left = listIn(leftovers, "leftovers")
    .map((l) => {
      const target = str(l.target);
      return { title: str(l.url) || str(l.label), sub: target ? `Left over → ${target}` : "Left over" };
    })
    .filter((l) => l.title);
  return keyed([...svc, ...left], "pub");
}

/** The desktop's API key grant: `"*"` all, a JSON array of workspace
 *  names, else none. */
function keyGrants(raw: unknown, slug: string): boolean {
  const t = str(raw);
  if (!t) return false;
  if (t === "*") return true;
  try {
    const v = JSON.parse(t) as unknown;
    const needle = slug.trim().toLowerCase();
    return Array.isArray(v) && !!needle && v.some((s) => typeof s === "string" && s.trim().toLowerCase() === needle);
  } catch {
    return false;
  }
}

/** The name the desktop matches key grants on: the workspace's name,
 *  else its folder. */
export function workspaceGrantSlug(row: Obj): string {
  const name = str(row.name);
  if (name) return name;
  const parts = str(row.path).replace(/\/+$/, "").split(/[/\\]/);
  return parts[parts.length - 1] || str(row.path);
}

/** `api-keys/list`: the NAMES of the live keys this workspace may use.
 *  Only `label` is read; nothing else from a key row leaves here. */
export function parseApiKeyNames(data: unknown, row: Obj): WsItem[] {
  const slug = workspaceGrantSlug(row);
  return keyed(
    listIn(data, "keys")
      .filter((k) => !k.revokedAt && keyGrants(k.allowedWorkspaces, slug))
      .map((k) => ({ title: str(k.label) || "(no label)" })),
    "key"
  );
}

/** The row's `workspaces`: its worktrees (not the main checkout). The
 *  desktop's title: the name without an `agent/<x>/` prefix, else the
 *  branch. */
export function parseWorktrees(row: Obj): WsItem[] {
  return keyed(
    arrayOf(row.workspaces)
      .filter((w) => str(w.worktreePath) && str(w.type) !== "main")
      .map((w) => {
        const branch = str(w.branch);
        const title = str(w.name).replace(/^agent\/[^/]+\//, "") || branch || "worktree";
        return { title, ...(branch && branch !== title ? { sub: branch } : {}) };
      }),
    "wt"
  );
}

/** `inbox/list`: how many items, or null when the body isn't a list. */
export function parseInboxCount(data: unknown): number | null {
  if (Array.isArray(data)) return data.length;
  const items = obj(data)?.items;
  return Array.isArray(items) ? items.length : null;
}

/** Each section's routes and the role its reads need. */
export type WsSectionId = "heartbeats" | "connections" | "apps" | "published" | "api" | "worktrees" | "inbox";

export const WS_SECTION_FLOOR: Record<WsSectionId, "member" | "owner"> = {
  heartbeats: "member",
  connections: "member",
  apps: "member",
  published: "member",
  api: "owner",
  worktrees: "member",
  inbox: "member",
};

export const WS_SECTION_TITLE: Record<WsSectionId, string> = {
  heartbeats: "Heartbeats",
  connections: "Connected Agents",
  apps: "Apps",
  published: "Published",
  api: "API",
  worktrees: "Worktrees",
  inbox: "Inbox",
};

/** One read's outcome. */
export type Read = { state: "loading" } | { state: "ok"; data: unknown } | { state: "forbidden" } | { state: "error" };

/** A section's look from its reads: hidden when every read was refused
 *  for the role (403); a quiet error when one failed otherwise; else its
 *  rows. Loading until every read is in. */
export function sectionView(reads: Read[]): "loading" | "hidden" | "error" | "ok" {
  if (reads.some((r) => r.state === "loading")) return "loading";
  if (reads.length && reads.every((r) => r.state === "forbidden")) return "hidden";
  if (reads.some((r) => r.state === "ok")) return "ok";
  return "error";
}

/** A read's body as JSON, or undefined. */
export function okData(r: Read | undefined): unknown {
  return r && r.state === "ok" ? r.data : undefined;
}
