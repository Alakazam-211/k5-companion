// Theme preview only: `sheet=<name>` mounts one real sheet or page over the
// screen, with made-up data, its fields filled (long, so the ends show).

import { useEffect, type ReactNode } from "react";
import permissionConfirm from "../test/fixtures/permission-cards-0463/approver-confirm__pending__cards2.json";
import type { FeedbackShow } from "../api/feedback";
import { noteBootStatus, scopeFor } from "../api/scope";
import { useFeedbackStore } from "../stores/feedback";
import { AgentIconSheet } from "../zen/AgentIconSheet";
import { AgentSettingsPage } from "../zen/AgentSettingsPage";
import { FocusGroupPicker } from "../zen/FocusGroupPicker";
import { GitAccessSetupSheet } from "../zen/GitAccessSetupSheet";
import { OverlayAddServer } from "../zen/OverlayAddServer";
import { PermissionConfirmSheet } from "../zen/PermissionConfirmSheet";
import { ServerSettingsPage } from "../zen/ServerSettingsPage";
import { TicketView } from "../zen/TicketView";
import { useZenStore } from "../zen/zenStore";
import { SERVER_ID } from "./fixtures";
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

type Step = { tap: string } | { type: string; in: string } | { show: string };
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
  "ticket-agreed": [{ tap: "[data-testid=ticket-status]" }, { tap: "[data-testid=status-answered]" }],
};

const SHEETS: Record<string, () => ReactNode> = {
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
    else if ("show" in step) await show(step.show);
    else document.querySelectorAll<HTMLInputElement>(step.in).forEach((el) => type(el, step.type));
    await wait(250);
  }
  (document.activeElement as HTMLElement | null)?.blur();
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
