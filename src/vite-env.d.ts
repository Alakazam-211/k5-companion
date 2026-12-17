/// <reference types="vite/client" />

// Brings in Vite's ambient module declarations for asset imports
// (`*.png`, `*.svg`, …) so `tsc` type-checks `import logo from "./x.png"`
// the same way Vite resolves it at build time.

interface ImportMetaEnv {
  /** The partner zones built into the app (lib/partnerZones). Private:
   *  never logged or shown. Unset or empty: no partner zones. */
  readonly VITE_K2_SERVED_ZONES?: string;
}
