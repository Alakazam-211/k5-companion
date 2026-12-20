// An agent's two card switches, in their own group first on its
// Permissions (the agent's settings page and the drawer's Agent tab):
//
//   - "General cards": it may ask its person choices, secrets and the like
//     on a card. Shown while the server lists `card-tiers-v1`.
//   - "Admin permission cards": it may post a card when it needs a setting
//     changed. Shown while the server lists `card-tiers-v1` and its
//     permission cards switch is on (`permission-cards-v1`, and
//     `permissionCards` in the read).
//
// Both are read from `GET /cli/cards/agents?workspace=<id>` (the owner
// token, an Owner or Admin login; anyone else is refused
// `cards_people_only`, and then neither shows: never "off" for a read that
// failed). Both are written like every other switch, one tap through
// `POST /cli/agent-access/set {workspace, toggle, value}` with toggle
// `general_cards` / `permission_cards`: an Owner or Admin, either way
// (the server's role floor). Pure: no fetches here.

import type { AccessSwitch } from "./agentSettings";

/** The group they are drawn in, first on an agent's Permissions: the
 *  desktop's heading for these two together (Settings → Access →
 *  Permission Cards, "Two kinds of card"), General above Admin. */
export const CARDS_GROUP_TITLE = "Two kinds of card";

/** The desktop's words (CardTiersRows / PermissionCardsSection). */
export const GENERAL_CARDS_LABEL = "General cards";
export const GENERAL_CARDS_HINT = "It can ask you choices, secrets and similar questions about your own things.";
export const ADMIN_CARDS_LABEL = "Admin permission cards";
export const ADMIN_CARDS_HINT =
  "It can post a card in its Thread when it needs a setting changed, saying what and why. Nothing changes until the owner or an admin allows it.";
/** Under "General cards" while the server's own General cards switch is off. */
export const GENERAL_CARDS_SERVER_OFF =
  "Off for every agent on this server: the owner turned off \u201cGeneral cards\u201d in Settings \u2192 Access \u2192 Permission Cards.";

/** What `/cli/cards/agents` says of one agent. */
export type CardSwitchState = {
  general: boolean;
  admin: boolean;
  /** The server's General cards switch; null when it didn't say. */
  generalServer: boolean | null;
  /** The server's permission cards switch; null when it didn't say. */
  permissionServer: boolean | null;
};

const obj = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
const boolOrNull = (v: unknown): boolean | null => (typeof v === "boolean" ? v : null);

/** This agent's two switches from a `/cli/cards/agents` answer, or null
 *  when the answer isn't one or doesn't list it (with both values as
 *  true or false). */
export function cardSwitchStateOf(text: string | null | undefined, projectId: string): CardSwitchState | null {
  if (!projectId) return null;
  let body: unknown;
  try {
    body = JSON.parse(text || "");
  } catch {
    return null;
  }
  const o = obj(body);
  if (!o || !Array.isArray(o.agents)) return null;
  for (const raw of o.agents) {
    const r = obj(raw);
    if (!r || r.workspace !== projectId) continue;
    if (typeof r.general !== "boolean" || typeof r.admin !== "boolean") return null;
    return {
      general: r.general,
      admin: r.admin,
      generalServer: boolOrNull(o.generalCards),
      permissionServer: boolOrNull(o.permissionCards),
    };
  }
  return null;
}

/** The route, for this agent. */
export function cardAgentsPath(projectId: string): string {
  return `/cli/cards/agents?workspace=${encodeURIComponent(projectId)}`;
}

export type CardFeatures = {
  /** `card-tiers-v1` listed. */
  tiers: boolean;
  /** `permission-cards-v1` listed. */
  permissionCards: boolean;
};

/** The switches to draw first, General above Admin. Nothing without the
 *  tiers or without a read. */
export function cardSwitches(state: CardSwitchState | null, f: CardFeatures): AccessSwitch[] {
  if (!f.tiers || !state) return [];
  const out: AccessSwitch[] = [
    {
      id: "general_cards",
      label: GENERAL_CARDS_LABEL,
      toggle: "general_cards",
      on: state.general,
      masterAllowed: false,
      hint: GENERAL_CARDS_HINT,
      ...(state.generalServer === false ? { info: GENERAL_CARDS_SERVER_OFF } : {}),
    },
  ];
  if (f.permissionCards && state.permissionServer !== false) {
    out.push({
      id: "permission_cards",
      label: ADMIN_CARDS_LABEL,
      toggle: "permission_cards",
      on: state.admin,
      masterAllowed: false,
      hint: ADMIN_CARDS_HINT,
    });
  }
  return out;
}

/** The toggles this module draws. */
export function isCardToggle(toggle: string): toggle is "general_cards" | "permission_cards" {
  return toggle === "general_cards" || toggle === "permission_cards";
}
