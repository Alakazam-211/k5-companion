// The words the app uses about server ADDRESSES (placeholders, examples,
// the not-hosted warning). The one place they live, apart from the
// product name (lib/brand), so either can change without touching the
// other. Which hosts count as hosted is lib/hostedZones, not this file.

/** The example address in placeholders and hints. */
export const EXAMPLE_HOST = "your-name.k5.dev";

/** A typed address that isn't one. */
export const ADDRESS_EXAMPLE_ERROR = `Enter a server address like ${EXAMPLE_HOST}`;

/** Pairing with an address outside the hosted zones. */
export const NOT_HOSTED_PAIR_WARNING = "This isn't a hosted server address. Only pair with a computer you own or trust.";

/** A hosted zone's own site (`k5.dev`, `app.k5.dev`) given as a server. */
export const ZONE_SITE_ERROR = `That's the website, not a server. Enter a server address like ${EXAMPLE_HOST}`;
