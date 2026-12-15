import { posixNormalize } from "./workspacePath";

/** Live GET /cli/companion/sessions (companion-shaped GlobalSession[]).
 *  A sidecar is a non-main tab. Overlay addr is parentHandle/agentName. */
export type SessionSidecarInput = {
  cwd?: unknown;
  workspaceName?: unknown;
  agentName?: unknown;
  label?: unknown;
  isMainChat?: unknown;
  tabId?: unknown;
  projectId?: unknown;
  /** The workspace the daemon filed this PTY under (longest registered
   *  path prefix of its cwd); same value as `projectId`. */
  workspaceId?: unknown;
  terminalId?: unknown;
};

export type OverlaySidecar = {
  addr: string;
  path: string;
  name: string;
  chatTitle: string;
  tabId?: string;
  projectId?: string;
  terminalId?: string;
  /** False for a Sessions drawer History row: no host PTY now. */
  hostLive?: boolean;
  /** Harness to respawn the host with (History rows). Absent = Claude. */
  launch?: { command: string; args: string[] } | null;
};

export type MainForSidecar = {
  path: string;
  name: string;
  addr: string | null;
};

/** Next unused `handle/N` from addrs the SERVER already listed.
 *  The old composer always opened `handle/1` even when that sidecar
 *  already existed — twice could never make a second. */
export function nextSidecarAddr(baseAddr: string, existingAddrs: string[]): string {
  const handle = (baseAddr || "").trim().split("/")[0];
  if (!handle) return "";
  const escaped = handle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`^${escaped}/(\\d+)$`);
  const used = new Set<number>();
  for (const raw of existingAddrs) {
    const m = (raw || "").trim().match(re);
    if (m) used.add(Number(m[1]));
  }
  let n = 1;
  while (used.has(n)) n += 1;
  return `${handle}/${n}`;
}

/** `v` when it is a sidecar address (`handle/N`), else null. */
export function validSidecarAddress(v: unknown): string | null {
  const address = typeof v === "string" ? v.trim() : "";
  const parts = address.split("/");
  return parts.length === 2 && parts[0] && isOverlaySidecarSuffix(parts[1]) ? address : null;
}

/** The sidecar's address as the spawn answered it. A server that answers
 *  `address` (`byAddress`, its `sidecarSpawnAddress` key): that, as-is, or
 *  null when it is missing or malformed (never built from its `agentName`,
 *  the PTY's `tab-…` key). An older server: its `agentName` (the workspace
 *  handle added when it has none), and the suffix the phone asked for only
 *  when the answer names nothing. */
export function sidecarAddrFromSpawn(
  baseAddr: string,
  asked: string,
  data: { agentName?: unknown; address?: unknown } | null | undefined,
  byAddress = false
): string | null {
  if (byAddress) return validSidecarAddress(data?.address);
  const handle = (baseAddr || "").trim().split("/")[0];
  const name = (typeof data?.agentName === "string" ? data.agentName.trim() : "") || asked;
  return name.includes("/") ? name : `${handle}/${name}`;
}

/** One row of `GET /cli/sidecar/list`, as far as the phone reads it. */
export type ListedSidecar = {
  address: string;
  state: "live" | "asleep" | null;
  harness: string | null;
  sessionId: string | null;
};

/** `GET /cli/sidecar/list`'s sidecars, rows without a valid address
 *  dropped; null when the answer is not that shape. */
export function parseSidecarList(data: unknown): ListedSidecar[] | null {
  const rows = (data as { sidecars?: unknown } | null)?.sidecars;
  if (!Array.isArray(rows)) return null;
  const out: ListedSidecar[] = [];
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const r = row as Record<string, unknown>;
    const address = validSidecarAddress(r.address);
    if (!address) continue;
    out.push({
      address,
      state: r.state === "live" || r.state === "asleep" ? r.state : null,
      harness: asText(r.harness) || null,
      sessionId: asText(r.sessionId) || null,
    });
  }
  return out;
}

export function sidecarSuffix(addr: string): string {
  const parts = (addr || "").split("/");
  return parts.slice(1).join("/");
}

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Overlay sidecar suffix (`1`, `reviewer`). Desktop PTY tabs (`tab-<uuid>`,
 *  heartbeat `…:hb:…`) are not overlay addrs — listing them is QA FAIL 2e76f7f. */
export function isOverlaySidecarSuffix(suffix: string): boolean {
  const s = (suffix || "").trim();
  if (!s) return false;
  if (s.includes(":")) return false;
  if (/^tab-/i.test(s)) return false;
  if (UUID.test(s)) return false;
  return true;
}

export function parseCompanionSessions(data: unknown): SessionSidecarInput[] | null {
  if (Array.isArray(data)) {
    return data.filter((item) => item && typeof item === "object") as SessionSidecarInput[];
  }
  if (
    data &&
    typeof data === "object" &&
    Array.isArray((data as { sessions?: unknown }).sessions)
  ) {
    return ((data as { sessions: unknown[] }).sessions).filter(
      (item) => item && typeof item === "object"
    ) as SessionSidecarInput[];
  }
  return null;
}

function asText(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

/**
 * Sidecar rows from the live session list. Line 1 is the parent workspace
 * name; line 2 is the session's own label (or the addr suffix). Never
 * invent `${parent} / 1`.
 */
export function sidecarsFromSessions(
  sessions: SessionSidecarInput[],
  mains: MainForSidecar[]
): OverlaySidecar[] {
  const byPath = new Map<string, MainForSidecar>();
  for (const m of mains) {
    const key = posixNormalize((m.path || "").trim());
    const addr = (m.addr || "").trim();
    if (!key || !addr || addr.includes("/")) continue;
    byPath.set(key, m);
  }
  const out: OverlaySidecar[] = [];
  const seen = new Set<string>();
  for (const s of sessions) {
    if (s.isMainChat === true) continue;
    const suffix = asText(s.agentName);
    if (!suffix) continue;
    const key = posixNormalize(asText(s.cwd));
    const parent = key ? byPath.get(key) : undefined;
    if (!parent?.addr) continue;
    if (suffix === parent.addr) continue;
    const addr = suffix.includes("/") ? suffix : `${parent.addr}/${suffix}`;
    if (addr === parent.addr || seen.has(addr)) continue;
    if (!isOverlaySidecarSuffix(sidecarSuffix(addr))) continue;
    seen.add(addr);
    const label = asText(s.label);
    const fromAddr = sidecarSuffix(addr) || addr;
    const chatTitle =
      label && label.toLowerCase() !== "main chat tab" ? label : fromAddr;
    const tabId = asText(s.tabId);
    const projectId = asText(s.projectId);
    const terminalId = asText(s.terminalId);
    out.push({
      addr,
      path: parent.path,
      name: parent.name,
      chatTitle,
      ...(tabId ? { tabId } : {}),
      ...(projectId ? { projectId } : {}),
      ...(terminalId ? { terminalId } : {}),
    });
  }
  return out;
}

/** The pre-multi-server key (one list for whatever server was active).
 *  Adopted once by the active server, then removed (MA6 / MA8). */
export const SIDECAR_STORAGE_KEY = "k2-zen-sidecar-addrs";

/** Per-server key: `k2-zen-sidecar-addrs.<serverId>`. A sidecar addr is
 *  only an identity on its own server. */
export function sidecarStorageKey(serverId: string): string {
  return `${SIDECAR_STORAGE_KEY}.${serverId}`;
}

/** The command a sidecar's host PTY runs (`claude …`, `codex …`). */
export type SidecarLaunch = { command: string; args: string[] };

/** A stored or passed launch, or null when it is not one: a non-empty
 *  command and string args only (missing args = none). */
export function parseSidecarLaunch(v: unknown): SidecarLaunch | null {
  if (!v || typeof v !== "object") return null;
  const raw = v as { command?: unknown; args?: unknown };
  const command = typeof raw.command === "string" ? raw.command.trim() : "";
  if (!command) return null;
  if (raw.args === undefined) return { command, args: [] };
  if (!Array.isArray(raw.args) || !raw.args.every((a) => typeof a === "string")) return null;
  return { command, args: [...(raw.args as string[])] };
}

export type RememberedSidecar = {
  addr: string;
  path: string;
  name: string;
  chatTitle: string;
  /** What the host PTY was started with (a Codex sidecar). Absent on
   *  entries saved before it was kept, and for desktop (Claude) sidecars. */
  launch?: SidecarLaunch;
};

function parseRemembered(raw: string | null): RememberedSidecar[] {
  if (!raw) return [];
  const parsed = JSON.parse(raw) as unknown;
  if (!Array.isArray(parsed)) return [];
  const out: RememberedSidecar[] = [];
  for (const item of parsed) {
    if (!item || typeof item !== "object") continue;
    const row = item as Partial<RememberedSidecar>;
    const addr = typeof row.addr === "string" ? row.addr.trim() : "";
    const path = typeof row.path === "string" ? row.path.trim() : "";
    if (!addr || !path) continue;
    if (!isOverlaySidecarSuffix(sidecarSuffix(addr))) continue;
    const launch = parseSidecarLaunch(row.launch);
    out.push({
      addr,
      path,
      name: typeof row.name === "string" ? row.name : "",
      chatTitle: typeof row.chatTitle === "string" ? row.chatTitle : sidecarSuffix(addr),
      ...(launch ? { launch } : {}),
    });
  }
  return out;
}

/** `serverId`'s remembered sidecars. `adoptLegacy` (the active server
 *  only) moves a pre-multi-server list under this server first. */
export function readRememberedSidecars(
  serverId: string,
  opts: { adoptLegacy?: boolean } = {}
): RememberedSidecar[] {
  if (!serverId) return [];
  try {
    const key = sidecarStorageKey(serverId);
    let raw = localStorage.getItem(key);
    if (opts.adoptLegacy) {
      const legacy = localStorage.getItem(SIDECAR_STORAGE_KEY);
      if (legacy !== null) {
        if (raw === null) {
          localStorage.setItem(key, legacy);
          raw = legacy;
        }
        localStorage.removeItem(SIDECAR_STORAGE_KEY);
      }
    }
    return parseRemembered(raw);
  } catch {
    return [];
  }
}

export function writeRememberedSidecars(serverId: string, rows: RememberedSidecar[]): void {
  if (!serverId) return;
  try {
    localStorage.setItem(sidecarStorageKey(serverId), JSON.stringify(rows));
  } catch {
    /* quota / private mode */
  }
}

/** Drop a server's list (removed, or re-keyed to what may be another daemon). */
export function forgetRememberedSidecars(serverId: string): void {
  try {
    localStorage.removeItem(sidecarStorageKey(serverId));
  } catch {
    /* no storage */
  }
}

/** Remember `row`. Without a launch of its own it keeps the one already
 *  remembered for that addr (a rename must not forget a Codex host). */
export function rememberSidecar(serverId: string, row: RememberedSidecar): void {
  const addr = (row.addr || "").trim();
  const path = (row.path || "").trim();
  if (!serverId || !addr || !path || !isOverlaySidecarSuffix(sidecarSuffix(addr))) return;
  const before = readRememberedSidecars(serverId, { adoptLegacy: true });
  const launch =
    parseSidecarLaunch(row.launch) ?? before.find((r) => r.addr === addr)?.launch ?? null;
  const next = [
    {
      addr,
      path,
      name: (row.name || "").trim(),
      chatTitle: (row.chatTitle || sidecarSuffix(addr)).trim(),
      ...(launch ? { launch } : {}),
    },
    ...before.filter((r) => r.addr !== addr),
  ];
  writeRememberedSidecars(serverId, next);
}

/** The launch remembered for `addr` on `serverId`, or null. */
export function rememberedSidecarLaunch(serverId: string, addr: string): SidecarLaunch | null {
  const want = (addr || "").trim();
  if (!serverId || !want) return null;
  return readRememberedSidecars(serverId).find((r) => r.addr === want)?.launch ?? null;
}

/** Overlay extra chats persist after the Mac tab closes. Parent main
 *  chat must still exist. Do not restore desktop PTY suffixes. */
/** Live session labels win over join-derived suffix titles. */
export function mergeSidecarTitles<
  T extends {
    addr?: string | null;
    chatTitle?: string | null;
    tabId?: string | null;
    projectId?: string | null;
    terminalId?: string | null;
  },
>(rows: T[], sides: OverlaySidecar[]): T[] {
  if (sides.length === 0) return rows;
  const byAddr = new Map(sides.map((s) => [s.addr, s]));
  return rows.map((r) => {
    const addr = (r.addr || "").trim();
    const side = addr ? byAddr.get(addr) : undefined;
    if (!side) return r;
    return {
      ...r,
      chatTitle: side.chatTitle,
      tabId: side.tabId || r.tabId,
      projectId: side.projectId || r.projectId,
      terminalId: side.terminalId || r.terminalId,
    };
  });
}

export function matchSidecarSession(
  addr: string,
  path: string,
  sessions: SessionSidecarInput[],
): SessionSidecarInput | undefined {
  const suffix = sidecarSuffix(addr);
  if (!suffix) return undefined;
  const norm = posixNormalize(path || "") || "";
  return sessions.find((s) => {
    if (s.isMainChat === true) return false;
    const agent = asText(s.agentName);
    const nameHit = agent === suffix || agent === addr || agent.endsWith(`/${suffix}`);
    const pathHit = !norm || (posixNormalize(asText(s.cwd)) || "") === norm;
    return nameHit && pathHit;
  });
}

/** Line-two title GET /cli/companion/sessions returns after a Locked
 *  rename (K2 `20c49e2b`+). Pty/Seed titles stay the derived name. */
export function sidecarLiveLabel(session: SessionSidecarInput | undefined): string | null {
  if (!session) return null;
  const label = asText(session.label);
  if (label && label.toLowerCase() !== "main chat tab") return label;
  return asText(session.agentName) || null;
}

export type SidecarRenameTarget = {
  terminalId?: string;
  projectId?: string;
  tabId?: string;
};

/** Live PTY id for POST /cli/sessions/label. Real tab id only when the
 *  session sent one — never the overlay suffix (that 200s set-tab-title
 *  without changing companion/sessions label). */
export function sidecarRenameTarget(opts: {
  addr: string;
  path: string;
  sessions: SessionSidecarInput[];
  projects: { id?: string | null; path?: string | null }[];
  storedTabId?: string | null;
  storedProjectId?: string | null;
  storedTerminalId?: string | null;
}): SidecarRenameTarget | null {
  const session = matchSidecarSession(opts.addr, opts.path, opts.sessions);
  const path = posixNormalize(opts.path || "") || "";
  const terminalId =
    asText(session?.terminalId) || (opts.storedTerminalId || "").trim();
  const projectId =
    asText(session?.projectId) ||
    (opts.storedProjectId || "").trim() ||
    (
      opts.projects.find((p) => (posixNormalize(p.path || "") || "") === path)?.id || ""
    ).trim();
  const tabId = asText(session?.tabId) || (opts.storedTabId || "").trim();
  if (!terminalId && !(projectId && tabId)) return null;
  return {
    ...(terminalId ? { terminalId } : {}),
    ...(projectId ? { projectId } : {}),
    ...(tabId ? { tabId } : {}),
  };
}

export function extrasFromRemembered(
  remembered: RememberedSidecar[],
  already: Set<string>,
  mains: MainForSidecar[]
): OverlaySidecar[] {
  const byPath = new Map<string, MainForSidecar>();
  for (const m of mains) {
    const key = posixNormalize((m.path || "").trim());
    const addr = (m.addr || "").trim();
    if (!key || !addr || addr.includes("/")) continue;
    byPath.set(key, m);
  }
  const out: OverlaySidecar[] = [];
  for (const r of remembered) {
    const addr = (r.addr || "").trim();
    if (!addr || already.has(addr)) continue;
    if (!isOverlaySidecarSuffix(sidecarSuffix(addr))) continue;
    const key = posixNormalize((r.path || "").trim());
    const parent = key ? byPath.get(key) : undefined;
    if (!parent?.addr) continue;
    already.add(addr);
    out.push({
      addr,
      path: parent.path,
      name: parent.name,
      chatTitle: (r.chatTitle || sidecarSuffix(addr)).trim() || sidecarSuffix(addr),
      ...(r.launch ? { launch: r.launch } : {}),
    });
  }
  return out;
}
