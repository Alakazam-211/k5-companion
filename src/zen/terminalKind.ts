import { canResume } from "./historyWake";
import { normalizeHarness } from "./llmHarness";
import { llmIconId } from "./llmIcons";
import { canSidecar, type ActiveLlm } from "./llmPresets";

/** What runs in a terminal, for the terminal page's input:
 *  - `agent`: an LLM session — "message the agent" (safe send) makes sense;
 *  - `shell`: a plain terminal — direct typing only;
 *  - `unknown`: the sessions list hasn't shown this PTY yet. */
export type TerminalKind = "agent" | "shell" | "unknown";

/** An LLM harness id we know: one with a vendored mark (`llmIcons`, which
 *  also catches `agy` / Antigravity), a resume grammar (`RESUME_GRAMMAR`)
 *  or an overlay sidecar host (`SIDECAR_HARNESSES`). `normalizeHarness`
 *  alone is not enough: it returns any program (`vim`, `python`). */
export function isKnownLlmHarness(harness: string | null | undefined): boolean {
  const h = (harness || "").trim();
  if (!h) return false;
  return llmIconId(h) !== null || canResume(h) || canSidecar(h);
}

/** Harness ids of the server's enabled presets (a custom one's program,
 *  `clawg`, counts as an LLM there). */
export function presetHarnessSet(llms: ActiveLlm[] | null | undefined): ReadonlySet<string> {
  const out = new Set<string>();
  for (const l of llms ?? []) if (l.harness) out.add(l.harness);
  return out;
}

/** An `agentName` a plain tab carries (K2 `companion_routes.rs`): none,
 *  `shell` (the daemon's name for a synthetic `terminal-…` spawn),
 *  `terminal-…`, or a desktop / phone tab `tab-<id>`. Anything else names
 *  an agent's PTY: an overlay sidecar (`1`, `reviewer`), the pinned main
 *  chat (keyed by its project id), a heartbeat (`…:hb:…`), or a worktree
 *  agent. */
function isPlainTabName(agentName: unknown): boolean {
  const name = typeof agentName === "string" ? agentName.trim() : "";
  if (!name || name === "shell") return true;
  return /^tab-/i.test(name) || /^terminal-/i.test(name);
}

export type TerminalKindInput = {
  /** The PTY's row from GET /cli/companion/sessions; absent = not listed
   *  (yet). */
  session?: {
    command?: unknown;
    isMainChat?: unknown;
    agentName?: unknown;
  } | null;
  /** The activity snapshot's `harness` for this PTY (the LLM K2 sees
   *  there; it also catches `claude` started by hand in a shell). */
  activityHarness?: string | null;
  /** Enabled presets' harnesses; null = not loaded (only asked for when
   *  the session runs a program we don't know). */
  presetHarnesses?: ReadonlySet<string> | null;
  /** The page was opened as an agent's own terminal: a Zen row whose
   *  Thread is this PTY, or (old servers with no `isMainChat`) the
   *  agent's Terminal button. */
  agentTerminal?: boolean;
};

/** Classify a terminal. Agent signals win; with none, a listed session is
 *  a shell, an unlisted one unknown. Erring to `agent` keeps the old
 *  behaviour (toggle shown), so every doubtful case leans that way. */
export function classifyTerminal(input: TerminalKindInput): TerminalKind {
  const { session, activityHarness, presetHarnesses, agentTerminal } = input;
  if (agentTerminal) return "agent";
  // Activity rows carry a harness only for an LLM K2 detected in the PTY.
  if (normalizeHarness(activityHarness)) return "agent";
  if (!session) return "unknown";
  if (session.isMainChat === true) return "agent";
  if (!isPlainTabName(session.agentName)) return "agent";
  const program = normalizeHarness(session.command);
  if (!program) return "shell";
  if (isKnownLlmHarness(program)) return "agent";
  // A program we don't know: an enabled preset's makes it an agent; until
  // the presets are read we can't tell.
  if (!presetHarnesses) return "unknown";
  return presetHarnesses.has(program) ? "agent" : "shell";
}

/** Does classifying this session need the server's presets? Only when it
 *  runs a program we don't know and nothing else says agent. */
export function needsPresets(input: Omit<TerminalKindInput, "presetHarnesses">): boolean {
  return classifyTerminal({ ...input, presetHarnesses: null }) === "unknown" && !!input.session;
}
