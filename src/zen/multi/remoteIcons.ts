// Pictures for rows from other servers (multi-server MA24, new MS43).
//
// A row whose `projects/list` entry has no usable `iconUrl` asks its OWN
// server `GET /cli/projects/get-icon {path, project_id}` — only while that
// server's pool entry is live with a good login, at most once a day per
// (server, project), with a 60 s back-off after a failure. `get-icon`
// writes the daemon's icon cache, so it is never asked on every poll. Not
// gated on `home-avatars-v1` (that key is desktop's local-daemon cache).
//
// The answers live in the agent picture store (`../agentPictures`): kept
// on the device, so a relaunch shows them without asking again; a removed
// or re-keyed server drops its pictures.

import {
  PICTURE_REFRESH_MS,
  PICTURE_RETRY_MS,
  __resetAgentPicturesForTests,
  ensureProjectPicture,
} from "../agentPictures";
import { projectPictureKey, storedProjectPicture, useAgentPictures, type AgentPicture } from "../agentPictureStore";

export const ICON_REFRESH_MS = PICTURE_REFRESH_MS;
export const ICON_FAILURE_BACKOFF_MS = PICTURE_RETRY_MS;

export function iconKey(serverId: string, projectId: string): string {
  return projectPictureKey(serverId, projectId);
}

export function isImageDataUrl(v: unknown): v is string {
  return typeof v === "string" && v.startsWith("data:image/");
}

/** The stored pictures; `remoteIconFor` reads a row's out of them. */
export function useRemoteIcons<T>(select: (s: { icons: Record<string, AgentPicture> }) => T): T {
  return useAgentPictures((s) => select({ icons: s.pics }));
}
useRemoteIcons.getState = () => ({ icons: useAgentPictures.getState().pics });

/** Ask `serverId` for a workspace's picture when due. Never throws. */
export function ensureRemoteIcon(
  serverId: string,
  projectId: string | null,
  path: string | null | undefined,
  now?: () => number
): Promise<void> {
  return ensureProjectPicture(serverId, projectId, path, now);
}

/** The stored picture for a remote row, or null. */
export function remoteIconFor(
  icons: Record<string, AgentPicture>,
  serverId: string,
  projectId: string | null
): string | null {
  return storedProjectPicture(icons, serverId, projectId);
}

/** Tests only. */
export function __resetRemoteIconsForTests(): void {
  __resetAgentPicturesForTests();
}
