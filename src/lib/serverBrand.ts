// A SERVER's product name and command name, as that server's own
// `/boot-status` says them (`productName`, `cliName`; K2 0.46.15+). The
// product is being renamed K2 → K5 server by server: a K5 phone on an old
// K2 server says "K2" for that server's things, a K2 phone on a K5 server
// says "K5". This phone app's OWN name is lib/brand, never this.
//
// The values live on the scope (`scope.productName()` / `scope.cliName()`,
// api/scope); these helpers read them safely from anything scope-shaped.
// No imports beyond types, so tests that mock api/scope keep them.

import type { ServerScope } from "../api/scope";

/** The product name of a server that never said one (before 0.46.15, not
 *  read yet, unreachable, no server at all): it is K2. */
export const DEFAULT_PRODUCT_NAME = "K2";
/** The command name of such a server. */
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
 *  method, a removed server, no scope at all → "K2". */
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

/** A product name argument as given, else "K2" (copy helpers take an
 *  optional product so a caller with no server in hand reads K2). */
export function productOr(product: string | null | undefined): string {
  return parseBrandName(product) ?? DEFAULT_PRODUCT_NAME;
}
