// A person's own computer sounds on one server (K5 0.47.7,
// `notify-sound-v1`), chosen from the phone: one agent's switch on the agent
// settings page, every agent's on the server settings page. They are about
// the desktop app only: this phone's notifications keep their sound, and
// the words here say so. Which sound and how loud stay with the desktop.
//
// Hidden on a server without the feature, for a Voice & Chat only login,
// and where the server refused the choices (stores/notifyPrefs
// `soundClosed`). Nothing is drawn until the choices were read once: a
// failed read never shows a made-up "on".

import { useEffect, useState, type ReactNode } from "react";
import type { NotifyPrefs, NotifySoundWhen } from "../api/client";
import { ensureBootStatus, notifySoundOn, onBootInfo, scopeFor, type ServerScope } from "../api/scope";
import { isVoiceChatScope } from "../api/serverRole";
import {
  ownSoundChoices,
  soundSourceText,
  useNotifyPrefsStore,
  workspacePrefFor,
  type SoundClosed,
} from "../stores/notifyPrefs";
import { useServersStore } from "../stores/servers";
import { followNotifyPrefs } from "./NotifyBell";
import { Segments, Switch } from "./ZenSettings";

const MUTED = "var(--color-text-muted)";
const HAIRLINE = "0.5px solid var(--color-wash-2)";
const RED = "var(--color-status-error-text)";

/** A read that failed is tried again after this, then twice as long each
 *  time, at most `READ_AGAIN_MAX_MS` (as the desktop). */
export const READ_AGAIN_MS = 5_000;
export const READ_AGAIN_MAX_MS = 60_000;

const WHEN: readonly { value: NotifySoundWhen; label: string }[] = [
  { value: "done", label: "Finishes" },
  { value: "needs_you", label: "Needs me" },
  { value: "both", label: "Both" },
];

type Every = "default" | "on" | "off";
const EVERY: readonly { value: Every; label: string }[] = [
  { value: "default", label: "Default" },
  { value: "on", label: "All on" },
  { value: "off", label: "All off" },
];

/** Does this server keep sound choices? Follows its `/boot-status`. */
function useSoundFeature(scope: ServerScope): boolean {
  const [on, setOn] = useState(() => notifySoundOn(scope));
  useEffect(() => {
    let live = true;
    const read = () => {
      if (live) setOn(notifySoundOn(scope));
    };
    read();
    const off = onBootInfo((id) => {
      if (id === scope.id) read();
    });
    void ensureBootStatus(scope).then(read, () => {});
    return () => {
      live = false;
      off();
    };
  }, [scope]);
  return on;
}

/** This login's prefs on `scope`'s server, kept fresh while shown: read on
 *  open, after a change anywhere, when the socket or the app comes back,
 *  after a new sign-in, and again after a failed read. */
function useComputerSounds(scope: ServerScope): { prefs: NotifyPrefs | null; closed: SoundClosed | null } {
  const id = scope.id;
  const feature = useSoundFeature(scope);
  const token = useServersStore((s) => s.tokens[id] ?? "");
  const on = feature && !!token && !isVoiceChatScope(scope);
  const prefs = useNotifyPrefsStore((s) => s.prefs[id]);
  const closed = useNotifyPrefsStore((s) => s.soundClosed[id]);

  useEffect(() => {
    if (!on) return;
    const store = useNotifyPrefsStore.getState();
    let live = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let pause = READ_AGAIN_MS;
    const read = async () => {
      if (timer) clearTimeout(timer);
      timer = null;
      const got = await store.load(id);
      if (!live) return;
      if (got !== "later") {
        pause = READ_AGAIN_MS;
        return;
      }
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => void read(), pause);
      pause = Math.min(pause * 2, READ_AGAIN_MAX_MS);
    };
    void read();
    const unfollow = followNotifyPrefs(id);
    const onVisible = () => {
      if (document.visibilityState === "visible") void read();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      live = false;
      if (timer) clearTimeout(timer);
      unfollow();
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [id, on, token]);

  if (!on) return { prefs: null, closed: null };
  return { prefs: closed ? null : prefs ?? null, closed: closed ?? null };
}

/** A page just opened doesn't start with an old "Could not save". Only
 *  then: a line about a change a new session dropped has to stay. */
function useFreshErrors(serverId: string): void {
  useEffect(() => useNotifyPrefsStore.getState().clearSoundError(serverId), [serverId]);
}

function Note({ children, error = false, testId }: { children: ReactNode; error?: boolean; testId: string }) {
  return (
    <span
      className="text-[13px]"
      style={{ color: error ? RED : MUTED, lineHeight: 1.35, overflowWrap: "anywhere" }}
      role={error ? "alert" : undefined}
      data-testid={testId}
    >
      {children}
    </span>
  );
}

function SoundSection({ label, testId, children }: { label: string; testId: string; children: ReactNode }) {
  return (
    <section style={{ marginTop: 20 }} data-testid={testId}>
      <h2 className="text-[12px] uppercase tracking-wide font-normal" style={{ color: MUTED, padding: "0 16px 6px" }}>
        {label}
      </h2>
      <div className="k2-tile" data-radius="group" style={{ borderRadius: "var(--radius-group)" }}>
        {children}
      </div>
    </section>
  );
}

/** "Sound on your computers" for one agent, on its settings page and in the
 *  chat's agent drawer. */
export function AgentSoundGroup({ scope, projectId }: { scope: ServerScope; projectId: string }) {
  const { prefs } = useComputerSounds(scope);
  useFreshErrors(scope.id);
  const failed = useNotifyPrefsStore((s) => s.soundErrors[scope.id] ?? null);
  const ws = workspacePrefFor(prefs ?? undefined, { projectId });
  if (!ws || ws.sound === undefined) return null;
  const error = failed?.at === projectId ? failed.text : null;
  const labelId = "agent-sound-label";
  const noteId = "agent-sound-note";
  const set = (v: boolean | null) => void useNotifyPrefsStore.getState().setAgentSound(scope.id, projectId, v);
  return (
    <SoundSection label="Your sounds" testId="agent-sound-group">
      <div className="flex flex-col" style={{ padding: "6px 12px 10px 16px" }}>
        <div className="flex items-center justify-between" style={{ minHeight: 44, gap: 12 }}>
          <span id={labelId} className="min-w-0 text-[15px]" style={{ lineHeight: 1.3 }}>
            Sound on your computers
          </span>
          <Switch
            on={ws.sound}
            disabled={false}
            labelledBy={labelId}
            describedBy={noteId}
            onToggle={() => set(!ws.sound)}
            testId="agent-sound-switch"
          />
        </div>
        <span id={noteId} className="flex flex-col" style={{ gap: 2 }}>
          <Note testId="agent-sound-source">{soundSourceText(ws)}</Note>
          <Note testId="agent-sound-note">Only for you. Notifications on your phone stay as they are.</Note>
        </span>
        {error ? (
          <Note error testId="agent-sound-error">
            {error}
          </Note>
        ) : null}
        {ws.soundSource === "user" ? (
          <button
            type="button"
            className="self-start bg-transparent border-0 text-[15px]"
            style={{ minHeight: 44, padding: 0, marginBottom: -8, color: "var(--color-accent-text)" }}
            aria-label="Reset sound on your computers"
            onClick={() => set(null)}
            data-testid="agent-sound-reset"
          >
            Reset
          </button>
        ) : null}
      </div>
    </SoundSection>
  );
}

/** Sound for every agent on a server, and what makes one. Starts over with
 *  each session: a question one login left open is not the next one's. */
export function ServerSoundsGroup({ serverId }: { serverId: string }) {
  const session = useServersStore((s) => s.tokens[serverId] ?? "");
  useFreshErrors(serverId);
  return <ServerSounds key={session} serverId={serverId} />;
}

function ServerSounds({ serverId }: { serverId: string }) {
  const { prefs, closed } = useComputerSounds(scopeFor(serverId));
  const failed = useNotifyPrefsStore((s) => s.soundErrors[serverId] ?? null);
  /** Waiting for a yes: this would replace the choices per agent. */
  const [asking, setAsking] = useState<Every | null>(null);
  const own = prefs ? ownSoundChoices(prefs) : 0;
  useEffect(() => {
    if (own === 0) setAsking(null);
  }, [own]);
  const label = "Sounds on your computers";
  if (closed?.why === "reserved" && closed.hint) {
    return (
      <SoundSection label={label} testId="server-sounds">
        <p className="text-[13px]" style={{ padding: "11px 16px", lineHeight: 1.35 }}>
          <Note testId="server-sounds-closed">{closed.hint}</Note>
        </p>
      </SoundSection>
    );
  }
  const sound = prefs?.sound;
  if (!prefs || !sound) return null;

  const store = useNotifyPrefsStore.getState();
  const now: Every = sound.all === null ? "default" : sound.all ? "on" : "off";
  const when = sound.when === null ? sound.default.when : sound.when;
  const send = (v: Every) => void store.setEveryAgentSound(serverId, v === "default" ? null : v === "on");
  const pick = (v: Every) => {
    if (own > 0) setAsking(v);
    else if (v !== now) send(v);
  };
  const agents = own === 1 ? "1 agent" : `${own} agents`;
  const everyId = `server-sounds-every-${serverId}`;
  const whenId = `server-sounds-when-${serverId}`;

  return (
    <SoundSection label={label} testId="server-sounds">
      <div className="flex flex-col" style={{ padding: "11px 12px 12px 16px", gap: 8 }} data-testid="server-sounds-every">
        <span id={everyId} className="text-[17px]">
          Sound for every agent
        </span>
        <Segments
          labelledBy={everyId}
          options={EVERY}
          value={asking ?? now}
          onPick={pick}
          testId="server-sounds-every-segments"
          optionTestId="server-sounds-every"
        />
        {asking ? (
          <div data-testid="server-sounds-confirm">
            <p className="text-[13px]" style={{ color: MUTED, lineHeight: 1.35 }} role="status">
              This replaces your own choice for {agents}.
            </p>
            <div className="flex" style={{ gap: 10, marginTop: 10 }}>
              <button
                type="button"
                className="flex-1 text-[17px] k2-tile"
                data-radius="pill"
                style={{ minHeight: 40, borderRadius: "var(--radius-pill)", color: "var(--color-text-primary)" }}
                onClick={() => setAsking(null)}
                data-testid="server-sounds-confirm-cancel"
              >
                Cancel
              </button>
              <button
                type="button"
                className="flex-1 text-[17px] font-semibold k2-filled-button"
                data-radius="pill"
                style={{ minHeight: 40, borderRadius: "var(--radius-pill)" }}
                onClick={() => {
                  setAsking(null);
                  send(asking);
                }}
                data-testid="server-sounds-confirm-replace"
              >
                Replace
              </button>
            </div>
          </div>
        ) : (
          <Note testId="server-sounds-every-note">
            Includes agents added later. Default follows what this server's admins set.
            {own > 0 ? ` You chose for ${agents} yourself.` : ""}
          </Note>
        )}
        {failed?.at === "all" ? (
          <Note error testId="server-sounds-every-error">
            {failed.text}
          </Note>
        ) : null}
      </div>
      {when ? (
        <div
          className="flex flex-col"
          style={{ padding: "11px 12px 12px 16px", gap: 8, borderTop: HAIRLINE }}
          data-testid="server-sounds-when-row"
        >
          <span id={whenId} className="text-[17px]">
            Make a sound when an agent
          </span>
          <Segments
            labelledBy={whenId}
            options={WHEN}
            value={when}
            onPick={(v) => {
              if (v !== when) void store.setSoundWhen(serverId, v);
            }}
            testId="server-sounds-when-segments"
            optionTestId="server-sounds-when"
          />
          {failed?.at === "when" ? (
            <Note error testId="server-sounds-when-error">
              {failed.text}
            </Note>
          ) : null}
        </div>
      ) : null}
      <p className="text-[13px]" style={{ padding: "11px 16px", borderTop: HAIRLINE, lineHeight: 1.35 }}>
        <Note testId="server-sounds-note">Only for you. Notifications on your phone stay as they are.</Note>
      </p>
    </SoundSection>
  );
}
