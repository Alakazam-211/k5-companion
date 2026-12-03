// A SERVER's product name and command name, as that server's own
// `/boot-status` says them (`productName`, `cliName`; K2 0.46.15+, in the
// signed-in view). Shown where the UI names a server's product; never used
// to decide what a server is or can do. A server that hasn't said one (an
// older server, a signed-out view, not read yet) reads as the brand
// (lib/brand APP_NAME). This phone app's OWN name is lib/brand.
//
// The values live on the scope (`scope.productName()` / `scope.cliName()`,
// api/scope); these helpers read them safely from anything scope-shaped.
// No imports beyond types and lib/brand (which imports nothing), so tests
// that mock api/scope keep them.

import type { ServerScope } from "../api/scope";
import { APP_NAME } from "./brand";

/** The product name of a server that never said one (before 0.46.15, a
 *  signed-out view, not read yet, unreachable, no server at all): the
 *  brand's. A name kept from an earlier answer comes first (api/scope). */
export const DEFAULT_PRODUCT_NAME = APP_NAME;
/** The command name of such a server. Commands keep `k2` until the server
 *  says otherwise: an older server's command is k2. */
export const DEFAULT_CLI_NAME = "k2";

/** `productName` / `cliName` from a `/boot-status` body: a non-empty
 *  trimmed string (at most 40 characters), else null. */
export function parseBrandName(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t ? t.slice(0, 40) : null;
}

type BrandSource = Partial<Pick<ServerScope, "productName" | "cliName">> | null | undefined;

/** `scope.productName()`, safe on anything: a test double without the
 *  method, a removed server, no scope at all → DEFAULT_PRODUCT_NAME. */
export function productNameOf(scope: BrandSource): string {
  try {
    const v = typeof scope?.productName === "function" ? scope.productName() : "";
    return parseBrandName(v) ?? DEFAULT_PRODUCT_NAME;
  } catch {
    return DEFAULT_PRODUCT_NAME;
  }
}

/** A command name the phone may put in a command a person will copy and
 *  run: a plain word (`k2`, `k5`), nothing a shell would read as more
 *  than a name. Anything else falls back to "k2": a server can't plant
 *  `;`, `$(…)`, spaces or quotes in a command through its `cliName`. */
const CLI_NAME = /^[a-z][a-z0-9_-]{0,15}$/;

export function parseCliName(v: unknown): string | null {
  const t = parseBrandName(v);
  return t && CLI_NAME.test(t) ? t : null;
}

/** `scope.cliName()`, safe the same way → "k2". Only a plain command
 *  name (parseCliName), never arbitrary text. */
export function cliNameOf(scope: BrandSource): string {
  try {
    const v = typeof scope?.cliName === "function" ? scope.cliName() : "";
    return parseCliName(v) ?? DEFAULT_CLI_NAME;
  } catch {
    return DEFAULT_CLI_NAME;
  }
}

/** A product name argument as given, else DEFAULT_PRODUCT_NAME (copy
 *  helpers take an optional product so a caller with no server in hand
 *  reads the brand). */
export function productOr(product: string | null | undefined): string {
  return parseBrandName(product) ?? DEFAULT_PRODUCT_NAME;
}

/** The product's name before the rename: every release below
 *  RENAMED_IN_VERSION shipped as K2. */
export const PRE_RENAME_PRODUCT_NAME = "K2";
export const RENAMED_IN_VERSION = "0.47.0";

/** Is dotted `v` (`0.46.4`, `v0.46.15-dev`) below RENAMED_IN_VERSION?
 *  Unparseable → false. */
function beforeRename(v: string): boolean {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(v);
  if (!m) return false;
  const x = [Number(m[1]), Number(m[2]), Number(m[3])];
  const y = RENAMED_IN_VERSION.split(".").map(Number);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i];
  return false;
}

/** The product name to put before a version in copy: the server's own
 *  name when it said one; else K2 for a version below 0.47.0 (a minimum
 *  like "needs K2 0.46.4", or an old server's own version: that release
 *  was called K2), else the brand. */
export function productForVersion(version: string, product?: string | null): string {
  return parseBrandName(product) ?? (beforeRename(version) ? PRE_RENAME_PRODUCT_NAME : DEFAULT_PRODUCT_NAME);
}
