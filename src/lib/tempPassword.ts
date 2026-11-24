// A login with a temporary password the phone can't replace itself (the
// server offers no route for it, or refuses the change for a reason that
// isn't what the person typed). Then this one sentence says what works,
// instead of a generic refusal. No imports: every layer uses it.

/** Where "Set your new password" can't take the person forward. */
export const TEMP_PASSWORD_HELP =
  "This password is temporary. Sign in on the desktop and choose a new one, then pair from Settings → Network → Companion with a QR code.";

/** A server body that says the login must change its password first. */
export function saysPasswordChangeRequired(text: string): boolean {
  return /password_change_required/i.test(text);
}

/** Error codes that mean "not this login, not from here", never the
 *  person's input: owner_only, admin_only, not_allowed, forbidden, … */
export function isNotAllowedCode(code: string): boolean {
  return /^(?:[a-z]+_only|not_allowed|[a-z_]*_not_allowed|forbidden|not_permitted|permission_denied|password_fixed|password_change_required)$/i.test(
    code.trim()
  );
}
