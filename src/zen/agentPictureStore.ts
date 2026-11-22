import { create } from "zustand";

// What the agent picture store holds, and how an avatar reads it. No
// network and no device storage here (that is `agentPictures.ts`), so an
// avatar can import it cheaply.
//
// An avatar's `iconUrl` is one of:
//   - a `data:image/…` URL: drawn as is;
//   - an http(s) URL: drawn from the stored copy once one was downloaded
//     (no network on a relaunch), else the URL itself;
//   - `k2-picture:<key>`: a row that names its picture only by rev
//     (`project-icons-rev-v1`); drawn from the stored copy, initials
//     until there is one.

export type AgentPictureKind = "project" | "group";

export type AgentPicture = {
  /** `projectPictureKey` / `groupPictureKey`. */
  key: string;
  serverId: string;
  kind: AgentPictureKind;
  /** The workspace (project) id or the group id. */
  id: string;
  /** The rev it was stored under: the server's `iconRev` / ETag when it
   *  sends one, else a hash of the picture or its URL ("" unknown). */
  rev: string;
  /** Where it came from: "inline" (a list row's data URL), the http(s)
   *  URL it was downloaded from, "get-icon" or "group". */
  src: string;
  /** The picture as a data URL; null: the server says there is none. */
  url: string | null;
  /** When the server last confirmed it (ms). Eviction goes oldest first. */
  fetchedAt: number;
};

export const PICTURE_REF = "k2-picture:";

export function projectPictureKey(serverId: string, projectId: string): string {
  return `${serverId}|p:${projectId}`;
}

export function groupPictureKey(serverId: string, groupId: string): string {
  return `${serverId}|g:${groupId}`;
}

/** The `iconUrl` a by-rev row carries: the stored picture under `key`. */
export function pictureRef(key: string): string {
  return `${PICTURE_REF}${key}`;
}

export function isPictureRef(v: unknown): v is string {
  return typeof v === "string" && v.startsWith(PICTURE_REF) && v.length > PICTURE_REF.length;
}

/** A workspace's or group's profile colour, as its server last listed it. */
export type AgentColor = {
  /** `projectPictureKey` / `groupPictureKey`. */
  key: string;
  serverId: string;
  kind: AgentPictureKind;
  id: string;
  /** `#rrggbb` (or what `workspaceColorOf` accepts). */
  color: string;
  /** When it last changed (ms). Eviction goes oldest first. */
  at: number;
};

type State = {
  /** key → picture. */
  pics: Record<string, AgentPicture>;
  /** A downloaded http(s) URL → its stored data URL. */
  bySrc: Record<string, string>;
  /** key → profile colour. */
  colors: Record<string, string>;
};

export const useAgentPictures = create<State>(() => ({ pics: {}, bySrc: {}, colors: {} }));

function isHttp(v: string): boolean {
  return /^https?:\/\//i.test(v);
}

/** `bySrc` for a set of pictures. */
export function srcIndexOf(pics: Record<string, AgentPicture>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const p of Object.values(pics)) if (p.url && isHttp(p.src)) out[p.src] = p.url;
  return out;
}

/** What an avatar draws for `iconUrl` (null: initials). */
export function shownIcon(state: State, iconUrl: string | null | undefined): string | null {
  if (!iconUrl) return null;
  if (iconUrl.startsWith(PICTURE_REF)) return state.pics[iconUrl.slice(PICTURE_REF.length)]?.url ?? null;
  if (isHttp(iconUrl)) return state.bySrc[iconUrl] ?? iconUrl;
  return iconUrl;
}

export function useShownIcon(iconUrl: string | null | undefined): string | null {
  return useAgentPictures((s) => shownIcon(s, iconUrl));
}

/** A row's stored picture for (server, workspace), or null. */
export function storedProjectPicture(
  pics: Record<string, AgentPicture>,
  serverId: string,
  projectId: string | null | undefined
): string | null {
  if (!projectId) return null;
  return pics[projectPictureKey(serverId, projectId)]?.url ?? null;
}

/** A workspace's stored profile colour on `serverId`, or null. */
export function storedProjectColor(
  colors: Record<string, string>,
  serverId: string | null | undefined,
  projectId: string | null | undefined
): string | null {
  if (!serverId || !projectId) return null;
  return colors[projectPictureKey(serverId, projectId)] ?? null;
}

/** A group's stored profile colour on `serverId`, or null. */
export function storedGroupColor(
  colors: Record<string, string>,
  serverId: string | null | undefined,
  groupId: string | null | undefined
): string | null {
  if (!serverId || !groupId) return null;
  return colors[groupPictureKey(serverId, groupId)] ?? null;
}
