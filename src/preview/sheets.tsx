// Theme preview only: `sheet=<name>` mounts one real sheet or page over the
// screen, with made-up data, its fields filled (long, so the ends show).

import { useEffect, type ReactNode } from "react";
import permissionConfirm from "../test/fixtures/permission-cards-0463/approver-confirm__pending__cards2.json";
import type { FeedbackShow } from "../api/feedback";
import { noteBootStatus, scopeFor } from "../api/scope";
import { useFeedbackStore } from "../stores/feedback";
import { AgentIconSheet } from "../zen/AgentIconSheet";
import { AgentDrawerSheet } from "../zen/AgentDrawerSheet";
import { AgentSettingsPage } from "../zen/AgentSettingsPage";
import { FocusGroupPicker } from "../zen/FocusGroupPicker";
import { GitAccessSetupSheet } from "../zen/GitAccessSetupSheet";
import { OverlayAddServer } from "../zen/OverlayAddServer";
import { PermissionConfirmSheet } from "../zen/PermissionConfirmSheet";
import { RightDrawer } from "../zen/RightDrawer";
import { ServerSettingsPage } from "../zen/ServerSettingsPage";
import { SessionsPane } from "../zen/SessionsPane";
import { TicketView } from "../zen/TicketView";
import { useZenStore } from "../zen/zenStore";
import { SERVER_ID } from "./fixtures";
import { TerminalKeysPreview } from "./TerminalKeysPreview";
import { answerPreview, refusePreview } from "./tauriHttpStub";

const noop = () => undefined;
const LONG_NAME = "release-notes-for-the-autumn-launch-of-the-desktop-app";

const ticket = (): FeedbackShow => {
  const now = Math.floor(Date.now() / 1000);
  return {
    id: "t1",
    projectId: "p-aspen",
    sessionId: null,
    sessionKind: null,
    agentName: "aspen",
    kind: "question",
    title: "Which accent should Dusk default to?",
    body: "Gold matches the palette; blue matches the other two.",
    options: ["Gold", "Blue"],
    priority: 2,
    status: "needs_discussion",
    answer: null,
    createdAt: now - 7200,
    updatedAt: now - 600,
    answeredAt: null,
    commentCount: 1,
    assignees: ["sam"],
    hasBrief: false,
    workspace: "Aspen",
    projectPath: "/Users/sam/aspen",
    comments: [{ author: "aspen", body: "Both are drawn in the preview, so you can compare them side by side.", at: now - 600 }],
  } as FeedbackShow;
};

type Step = { tap: string } | { hold: string } | { type: string; in: string } | { show: string };
/** What each needs once it is up: the buttons to press, the fields to fill. */
const STEPS: Record<string, readonly Step[]> = {
  "add-server": [
    { type: "studio-in-the-basement-next-to-the-old-printer.k2.dev", in: "[placeholder$='.dev']" },
    { type: "sam", in: "[placeholder=Username]" },
    { type: "correct-horse-battery-staple-and-more", in: "[placeholder=Password]" },
    { tap: '[aria-label="Show password"]' },
  ],
  pair: [{ tap: "[data-testid=add-server-mode-pair]" }, { type: "K2P-7QX4M-9TRWC-H2VKD-5NPZB", in: "[data-testid=pair-code]" }, { type: "studio-in-the-basement-next-to-the-old-printer.k2.dev", in: "[data-testid=pair-server]" }],
  "focus-groups": [{ tap: "[data-testid=group-pick-new]" }, { type: LONG_NAME, in: "[data-testid=group-new-name]" }],
  "server-settings": [{ tap: "[data-testid=server-settings-pair-open]" }, { type: "correct-horse", in: "[data-testid=server-settings-pair-password]" }],
  "server-remove": [{ tap: "[data-testid=server-settings-remove]" }],
  "edit-server": [{ tap: "[data-testid=add-server-remove]" }],
  "server-sounds": [{ show: "[data-testid=server-sounds]" }],
  "server-sounds-default": [{ show: "[data-testid=server-sounds]" }],
  "server-sounds-confirm": [{ show: "[data-testid=server-sounds]" }, { tap: "[data-testid=server-sounds-every-off]" }, { show: "[data-testid=server-sounds-confirm]" }],
  "server-sounds-refused": [{ show: "[data-testid=server-sounds]" }, { tap: "[data-testid=server-sounds-when-both]" }, { show: "[data-testid=server-sounds-when-error]" }],
  "agent-sound-user": [{ show: "[data-testid=agent-sound-group]" }],
  "agent-sound-all": [{ show: "[data-testid=agent-sound-group]" }],
  "agent-sound-default": [{ show: "[data-testid=agent-sound-group]" }],
  confirm: [{ type: "correct-horse", in: "[data-testid=permission-confirm-password]" }],
  git: [{ type: "1234567", in: "[data-testid=git-access-app-id]" }],
  "terminal-keys-armed": [{ tap: "[data-k2-key=ctrl]" }, { tap: "[data-k2-key=alt]" }],
  "terminal-keys-more": [{ show: "[data-k2-key=pageUp]" }],
  "terminal-keys-ctrl": [{ hold: "[data-k2-key=ctrl]" }],
  "terminal-keys-tmux": [{ hold: "[data-k2-key=ctrl]" }, { show: "[data-k2=key-panel] [aria-label='tmux: Detach']" }],
  "terminal-keys-symbols": [{ hold: "[data-k2-key=slash]" }],
  "ticket-agreed": [{ tap: "[data-testid=ticket-status]" }, { tap: "[data-testid=status-answered]" }],
};

// `access-<state>`: an agent's Permissions (the full settings page), and
// `access-drawer-<state>` the same in the chat's agent drawer. The state's
// tap is made, then the tapped switch is scrolled into view.
const ACCESS_SWITCH: Record<string, string> = {
  owner: "",
  // One tap, while the server hasn't answered yet: "Saving…".
  saving: "agents_manage",
  // An Admin's one tap the server refuses (owner_only).
  refused: "agents_manage",
  // A phone paired before 0.46.20 the owner never kept.
  "session-keep": "agents_manage",
  // 0.46.20: /set asks for the signed approval, then request-on refuses.
  "no-key": "agents_manage",
  "phone-only": "agents_manage",
  member: "agents_manage",
  parent: "apps_manage_full",
  "owner-on": "apps_build",
  unverified: "agents_manage",
  // whoami failed: the line over the switches, no tap.
  "unverified-top": "",
  desktop: "agents_hire",
  // K5 Admin Agents (the Owner): the agent's switch, and its confirm.
  admin: "",
  "admin-confirm": "",
  // The two card switches in their own group, first (card-tiers-v1).
  cards: "",
  // One tap on General cards, while the server hasn't answered yet.
  "cards-saving": "general_cards",
  // A tap on Admin permission cards the server refuses.
  "cards-refused": "permission_cards",
  // A Member the server answers: read-only, the reason on a tap.
  "cards-member": "general_cards",
  // The server's own General cards switch is off.
  "cards-server-off": "",
};
const accessState = (name: string) => name.replace(/^access-(drawer-)?/, "");
const accessSteps = (name: string): readonly Step[] => {
  const id = ACCESS_SWITCH[accessState(name)];
  const sel = (x: string) => `[data-testid=agent-access-switch-${x}]`;
  if (accessState(name) === "unverified-top") return [{ show: "[data-testid=agent-access-identity]" }];
  if (accessState(name).startsWith("cards")) {
    const group = "[data-testid=agent-cards-group]";
    return id ? [{ show: group }, { tap: sel(id) }, { show: group }] : [{ show: group }];
  }
  if (!id) return [{ show: sel("agents_manage") }];
  return [{ show: sel(id) }, { tap: sel(id) }, { show: sel(id) }];
};
const accessPage = () => <AgentSettingsPage scope={scopeFor(SERVER_ID)} projectId="p-alpha" name="Alpha" onBack={noop} />;
const accessDrawer = () => (
  <div style={{ position: "absolute", inset: 0 }}>
    <AgentDrawerSheet
      scope={scopeFor(SERVER_ID)}
      agent={useZenStore.getState().agents[0]}
      target={{ projectId: "p-alpha", path: "/Users/alpha/alpha", name: "Alpha" }}
      onChangeIcon={noop}
      onClose={noop}
    />
  </div>
);
for (const state of Object.keys(ACCESS_SWITCH)) {
  STEPS[`access-${state}`] = accessSteps(`access-${state}`);
  STEPS[`access-drawer-${state}`] = accessSteps(`access-drawer-${state}`);
}
const ADMIN_SWITCH = "[data-testid=admin-agent-row-switch]";
const CONFIRM_STEPS: readonly Step[] = [
  { show: "[data-testid=permission-confirm-password]" },
  { type: "correct-horse", in: "[data-testid=permission-confirm-password]" },
];
STEPS["access-admin"] = [{ show: "[data-testid=admin-agent-row]" }];
STEPS["access-drawer-admin"] = [{ show: "[data-testid=admin-agent-row]" }];
STEPS["access-admin-confirm"] = [{ show: ADMIN_SWITCH }, { tap: ADMIN_SWITCH }, ...CONFIRM_STEPS];
STEPS["access-drawer-admin-confirm"] = [{ show: ADMIN_SWITCH }, { tap: ADMIN_SWITCH }, ...CONFIRM_STEPS];
// The server's Admin Agents switch (the Owner), and its confirm.
STEPS["server-admin-agents"] = [{ show: "[data-testid=admin-agents-group]" }];
STEPS["server-admin-agents-confirm"] = [
  { show: "[data-testid=admin-agents-row-switch]" },
  { tap: "[data-testid=admin-agents-row-switch]" },
  ...CONFIRM_STEPS,
];

/** `server-admin-agents…`: a server that can have Admin Agents, its switch
 *  off, and the Owner signed in. */
function seedAdminAgents(name: string): void {
  noteBootStatus(SERVER_ID, { version: "0.47.7", productName: "K5", features: ["companion-pairing-v1", "admin-agent-setup-v1"] });
  answerPreview("/cli/admin-agent/beta", { ok: true, on: false, available: true, ready: true, notReady: [] });
  if (name.endsWith("-confirm")) {
    refusePreview("POST", "/cli/admin-agent/beta", 403, {
      ok: false,
      error: { code: "vault_presence_required", hint: "turning Admin Agents on or off for this server needs a check" },
      confirm: { action: "admin-agents", secretId: "beta-on" },
    });
  }
}

/** `access-…`: an iPhone (the 0.46.20 fallback's approval is native
 *  there), a server with both switch capabilities (none for `desktop`),
 *  the agent's row, who this login is, and what `/set` answers. */
function seedAccess(name: string): void {
  const state = accessState(name);
  try {
    Object.defineProperty(navigator, "userAgent", { configurable: true, get: () => "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X)" });
  } catch {
    /* the preview's own agent */
  }
  const admin = state.startsWith("admin");
  const cards = state.startsWith("cards");
  noteBootStatus(SERVER_ID, {
    version: admin ? "0.47.7" : "0.47.6",
    ...(admin ? { productName: "K5" } : {}),
    features:
      state === "desktop"
        ? ["companion-pairing-v1"]
        : [
            "companion-pairing-v1",
            "agent-access-write-v1",
            "agent-access-signed-on-v1",
            ...(admin ? ["admin-agents-v1", "admin-agent-setup-v1"] : []),
            ...(cards ? ["card-tiers-v1", "permission-cards-v1"] : []),
          ],
  });
  if (cards) {
    answerPreview("/cli/cards/agents", {
      agents: [{ workspace: "p-alpha", handle: "alpha", name: "Alpha", general: true, admin: false }],
      cardTiers: true,
      generalCards: state !== "cards-server-off",
      permissionCards: true,
    });
    if (state === "cards-refused") {
      refusePreview("POST", "/cli/agent-access/set", 403, {
        ok: false,
        error: { code: "role_required", hint: "only the owner or an Admin turns an agent's permissions on" },
      });
    }
  }
  if (admin) {
    answerPreview("/cli/admin-agent/list", { ok: true, on: true, agents: [{ workspace: "p-beta", direct: [] }] });
    if (state === "admin-confirm") {
      refusePreview("POST", "/cli/admin-agent/switch", 403, {
        ok: false,
        error: { code: "vault_presence_required", hint: "turning one agent's Admin Agent switch on or off needs a check" },
        confirm: { action: "admin-agent", secretId: "p-alpha:on" },
      });
    }
  }
  answerPreview("/cli/projects/list", [
    {
      id: "p-alpha",
      path: "/Users/alpha/alpha",
      handle: "alpha",
      defaultAgent: "claude",
      completionSoundEnabled: 1,
      allowRemoteInstruct: 1,
      dnsManageEnabled: 0,
      mailManageEnabled: 0,
      dbAgentAccess: "write",
      agentsCanManageSkin: 0,
      agentsCanManageAppsFull: 0,
      agentsCanManageAppUsers: 0,
      appCores: "[]",
      agentsCanManageAgents: 0,
      agentsCanHireAgents: 1,
      agentsCanManageVault: 0,
      agentsCanUseCompute: 1,
      agentsCanOperateCompute: 0,
      agentsCanManageProjects: 1,
      agentsCanCreateConnections: 0,
      masterAllows: ["remote_instruct"],
    },
  ]);
  const role = state === "member" || state === "cards-member" ? "member" : state === "owner-on" || state === "refused" ? "admin" : "owner";
  answerPreview("/cli/auth/whoami", { username: "alpha", owner: false, role, mustChangePassword: false });
  if (state.startsWith("unverified")) refusePreview("GET", "/cli/auth/whoami", 503, { ok: false, error: { code: "unavailable", hint: "" } });
  if (state === "refused") {
    refusePreview("POST", "/cli/agent-access/set", 403, {
      ok: false,
      error: { code: "owner_only", hint: "only the server's owner turns this on (Settings → Workspaces / Agents → <agent> → Permissions)" },
    });
  }
  if (state === "session-keep") {
    refusePreview("POST", "/cli/agent-access/set", 403, {
      ok: false,
      code: "device_session_ended",
      reason: "owner_keep_required",
      error: { code: "device_session_ended", hint: "This phone needs one step", details: { reason: "owner_keep_required" } },
    });
  }
  if (state === "no-key" || state === "phone-only") {
    refusePreview("POST", "/cli/agent-access/set", 403, {
      ok: false,
      error: { code: "phone_on_needs_signed_approval", hint: "turning this on from a phone takes a signed approval" },
    });
  }
  if (state === "no-key") {
    refusePreview("POST", "/cli/agent-access/request-on", 403, {
      ok: false,
      error: { code: "no_enrolled_key", hint: "this phone has no Face ID approver key on this server yet. run k5 approve keys enrol --login <you> and follow it" },
    });
  }
  if (state === "phone-only") {
    refusePreview("POST", "/cli/agent-access/request-on", 403, {
      ok: false,
      error: { code: "phone_only", hint: "request-on is for a paired phone's sign-in; at the desktop, turn a permission on with POST /cli/agent-access/set" },
    });
  }
}

/** `sessions`: an agent with others beside it; `sessions-alone`: only the
 *  main agent; `sessions-other`: another one is on screen. */
function seedSessions(name: string): void {
  const agent = useZenStore.getState().agents[0];
  const at = (terminalId: string, agentName: string, label: string, command: string | null, isMainChat = false) => ({
    workspaceName: agent.name, workspaceId: "w1", workspaceColor: "#000", cwd: agent.path, terminalId, agentName, label, command, isMainChat,
  });
  const main = at("t-main", agent.addr ?? "", "main", "claude", true);
  const others = [at("t-1", "reviewer", "Code review", "claude"), at("t-2", "docs", "", "codex"), at("t-3", "tab-6b1c", "zsh", null)];
  answerPreview("/cli/companion/sessions", name === "sessions-alone" ? [main] : [main, ...others]);
  const now = Date.now();
  answerPreview("/cli/sessions/list-for-workspace", []);
  answerPreview("/cli/companion/presets", []);
  answerPreview("/cli/chat/custom-names", {});
  answerPreview("/cli/thread/latest", {});
  answerPreview("/cli/chat/list", [
    { sessionId: "0a0b0c0d-0000-4000-8000-000000000001", provider: "claude", title: "Plan the autumn launch", timestamp: now - 7_200_000, archived: false },
  ]);
}
function SessionsDrawerPreview({ other = false }: { other?: boolean }) {
  const agent = useZenStore((s) => s.agents[0]);
  return (
    <RightDrawer open label="Sessions" testId="sessions-pane" onClose={noop} closeSelector='[data-testid="sessions-close"]' returnFocusSelector="body">
      <SessionsPane agent={other ? { ...agent, addr: `${agent.addr}/reviewer` } : agent} onClose={noop} onOpenTerminal={noop} />
    </RightDrawer>
  );
}

const SHEETS: Record<string, () => ReactNode> = {
  sessions: () => <SessionsDrawerPreview />,
  "sessions-alone": () => <SessionsDrawerPreview />,
  "sessions-other": () => <SessionsDrawerPreview other />,
  "add-server": () => <OverlayAddServer onCancel={noop} />,
  pair: () => <OverlayAddServer onCancel={noop} />,
  "agent-icon": () => <AgentIconSheet agent={useZenStore.getState().agents[0]} target={{ projectId: "p-aspen", path: "/Users/sam/aspen", name: "Aspen" }} onClose={noop} />,
  "focus-groups": () => (
    <FocusGroupPicker
      agentName="Aspen"
      groups={[
        { id: "g1", name: "Launch", color: "#0a84ff" },
        { id: "g2", name: "Billing", color: "#30d158" },
      ]}
      currentId="g1"
      onPick={noop}
      onCreate={async () => true}
      onClose={noop}
    />
  ),
  "server-settings": () => <ServerSettingsPage serverId={SERVER_ID} onBack={noop} onOpenUsage={noop} />,
  "edit-server": () => <OverlayAddServer editingId={SERVER_ID} onCancel={noop} />,
  "server-remove": () => <ServerSettingsPage serverId={SERVER_ID} onBack={noop} onOpenUsage={noop} />,
  "server-sounds": () => <ServerSettingsPage serverId={SERVER_ID} onBack={noop} onOpenUsage={noop} />,
  "server-admin-agents": () => <ServerSettingsPage serverId={SERVER_ID} onBack={noop} onOpenUsage={noop} />,
  "server-admin-agents-confirm": () => <ServerSettingsPage serverId={SERVER_ID} onBack={noop} onOpenUsage={noop} />,
  "server-sounds-default": () => <ServerSettingsPage serverId={SERVER_ID} onBack={noop} onOpenUsage={noop} />,
  "server-sounds-confirm": () => <ServerSettingsPage serverId={SERVER_ID} onBack={noop} onOpenUsage={noop} />,
  "server-sounds-refused": () => <ServerSettingsPage serverId={SERVER_ID} onBack={noop} onOpenUsage={noop} />,
  "agent-sound-user": () => <AgentSettingsPage scope={scopeFor(SERVER_ID)} projectId="p-alpha" name="Alpha" onBack={noop} />,
  "agent-sound-all": () => <AgentSettingsPage scope={scopeFor(SERVER_ID)} projectId="p-alpha" name="Alpha" onBack={noop} />,
  "agent-sound-default": () => <AgentSettingsPage scope={scopeFor(SERVER_ID)} projectId="p-alpha" name="Alpha" onBack={noop} />,
  confirm: () => (
    <PermissionConfirmSheet
      scope={scopeFor(SERVER_ID)}
      action="app-approve"
      requestId="pr_preview"
      headline={permissionConfirm.choice.action.view.whatChanges}
      onConfirmed={async () => null}
      onCancel={noop}
    />
  ),
  git: () => <GitAccessSetupSheet scope={scopeFor(SERVER_ID)} onDone={noop} onCancel={noop} />,
  ...Object.fromEntries(Object.keys(ACCESS_SWITCH).flatMap((state) => [
    [`access-${state}`, accessPage],
    [`access-drawer-${state}`, accessDrawer],
  ])),
  "terminal-keys": () => <TerminalKeysPreview />,
  "terminal-keys-armed": () => <TerminalKeysPreview />,
  "terminal-keys-more": () => <TerminalKeysPreview />,
  "terminal-keys-ctrl": () => <TerminalKeysPreview />,
  "terminal-keys-tmux": () => <TerminalKeysPreview />,
  "terminal-keys-symbols": () => <TerminalKeysPreview />,
  ticket: () => <TicketView id="t1" linked onBack={noop} />,
  "ticket-agreed": () => <TicketView id="t1" linked onBack={noop} />,
};

const wait = (ms: number) => new Promise((r) => window.setTimeout(r, ms));
/** Scroll to what a step opens, once it is there. */
async function show(selector: string): Promise<void> {
  for (let i = 0; i < 200 && !document.querySelector(selector); i++) await wait(100);
  const el = document.querySelector(selector);
  if (!el) console.error(`The preview never showed ${selector}`);
  el?.scrollIntoView({ block: "center" });
}
function type(el: HTMLInputElement, text: string): void {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(el, text);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

/** `server-sounds…` and `agent-sound-…`: this person's computer sounds. */
function seedSounds(name: string): void {
  noteBootStatus(SERVER_ID, { version: "0.48.0", features: ["thread-push-v1", "notify-sound-v1"] });
  const from = name === "agent-sound-all" ? "all" : name.endsWith("-default") ? "default" : "user";
  const agent = (id: string, sound: boolean, soundSource: string) => ({
    projectId: `p-${id}`, name: id, handle: id, threadPush: true, source: "fallback", sound, soundSource,
  });
  const rest = from === "user" ? "default" : from;
  answerPreview("/cli/notify/prefs", {
    ok: true, principal: "sam", aliases: [], server: { enabled: true, source: "fallback" }, default: true, devices: 1, push: "ready",
    workspaces: [agent("alpha", from === "default", from), agent("beta", from !== "all", from), agent("gamma", from !== "all", rest)],
    sound: { all: from === "all" ? false : null, when: from === "default" ? null : "needs_you", tone: null, volume: 35, default: { on: true, when: "done", tone: "chime", volume: 50 } },
  });
  answerPreview("/cli/projects/list", [
    { id: "p-alpha", handle: "alpha", defaultAgent: "claude", defaultModel: null, completionSoundEnabled: 1, allowRemoteInstruct: 1 },
  ]);
  if (name === "server-sounds-refused") {
    refusePreview("POST", "/cli/notify/prefs", 503, { ok: false, error: { code: "not_ready", hint: "Not ready yet" } });
  }
}

/** Before anything mounts: what the server would say. */
export function seedSheet(name: string | null): void {
  if (!name) return;
  if (name.includes("-sound")) seedSounds(name);
  else noteBootStatus(SERVER_ID, { version: "0.48.0", features: ["companion-pairing-v1"] });
  // (The app has a few requests out at once: one that never answers holds its place.)
  answerPreview("/cli/auth/whoami", { username: "sam", role: "owner", mustChangePassword: false });
  if (name.startsWith("sessions")) seedSessions(name);
  if (name.startsWith("access-")) seedAccess(name);
  if (name.startsWith("server-admin-agents")) seedAdminAgents(name);
  answerPreview("/cli/vault/confirm/start", { methods: ["connect-password"], expiresIn: 60 });
  answerPreview("/cli/feedback/show", ticket());
  answerPreview("/cli/feedback/users", { users: ["sam", "ana", "ben"] });
}

export async function openSheet(name: string | null): Promise<void> {
  if (!name) return;
  if (name.startsWith("ticket")) useFeedbackStore.setState({ openId: "t1", openItem: ticket(), openError: null });
  await wait(300);
  for (const step of STEPS[name] ?? []) {
    if ("tap" in step) document.querySelector<HTMLElement>(step.tap)?.click();
    else if ("hold" in step) {
      const key = document.querySelector(step.hold);
      key?.scrollIntoView({ inline: "center", block: "nearest" });
      await wait(100);
      key?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    }
    else if ("show" in step) await show(step.show);
    else document.querySelectorAll<HTMLInputElement>(step.in).forEach((el) => type(el, step.type));
    await wait(250);
  }
  // (The key row's look goes with its focus: armed keys, an open panel.)
  if (!name.startsWith("terminal-keys")) (document.activeElement as HTMLElement | null)?.blur();
}

export function PreviewSheet({ name }: { name: string }) {
  useEffect(() => {
    if (!SHEETS[name]) console.error(`No sheet "${name}" in the preview: ${Object.keys(SHEETS).join(", ")}`);
  }, [name]);
  return (
    <div className="zen-font" data-preview-sheet="" style={{ position: "fixed", inset: 0, zIndex: 50 }}>
      {SHEETS[name]?.()}
    </div>
  );
}
