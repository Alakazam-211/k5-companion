// This viewer's permissions in each Home chat conversation (Sew's
// `my_perms`, K2's `myPerms`): read off every answer that carries them
// (`summary` and `channels` rows, the `dm` answer, the `messages` answer)
// and the events socket's `perms` frame, and handed to whoever listens
// (the Home chat store keeps them per server and conversation). Only an
// answer that has the field says anything; absent means nothing is known.

import type { HomeChatMyPerms } from "./homeChatPure";

export type HomeChatPermsNote = { serverId: string; conv: string; myPerms: HomeChatMyPerms };
type Listener = (n: HomeChatPermsNote) => void;

const listeners = new Set<Listener>();

export function onHomeChatPerms(fn: Listener): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export function noteHomeChatPerms(serverId: string, conv: string, myPerms: HomeChatMyPerms): void {
  if (!serverId || !conv) return;
  for (const fn of [...listeners]) {
    try {
      fn({ serverId, conv, myPerms });
    } catch {
      /* a listener never breaks a read */
    }
  }
}
