// "Return fix": on every return to the app, and when the screen changes,
// what is drawn is compared with what is true (no keyboard = the message
// box is down). One number, shown in the keyboard log (Server settings →
// Diagnostics → Keyboard events), so a build says which fix it carries, and
// a switch to compare with and without on the same build. Off: the
// behavior of the build before it.

/** Which return fix this build carries. */
export const RETURN_FIX = 1;

const FIX_KEY = "k2.kb.returnFix";

function read(): boolean {
  try {
    return typeof localStorage === "undefined" || localStorage.getItem(FIX_KEY) !== "0";
  } catch {
    return true;
  }
}

let on = read();

/** The switch as remembered on this device (default on). */
export function returnFixOn(): boolean {
  return on;
}

export function rememberReturnFix(next: boolean): void {
  on = next;
  try {
    localStorage.setItem(FIX_KEY, next ? "1" : "0");
  } catch {
    /* session only */
  }
}

/** The keyboard log's first line. */
export function returnFixHeader(): string {
  return `Return fix ${RETURN_FIX} · ${on ? "on" : "off"}`;
}

/** Tests only: read the remembered switch again (a fresh start). */
export function __rereadReturnFixForTests(): void {
  on = read();
}
