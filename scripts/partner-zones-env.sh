#!/usr/bin/env bash
# partner-zones-env.sh: the release builds' check of VITE_K2_SERVED_ZONES,
# the partner zones built into the app (src/lib/partnerZones.ts). Vite
# reads it when it builds the frontend.
#
# The value is private: it never enters the repo, a log or this script's
# output. Locally it lives in the gitignored .env.local (release.sh and
# build-android.sh source it); a remote build gets it only as a vault
# secret (release.sh --remote-build). This script prints only "set" or
# "empty", never the value and never how many zones it holds.
#
# The rule (release builds only; dev, CI and open-source builds don't call
# this and get an empty list):
#   unset          fail closed: the build stops, naming only the variable;
#   set but empty  the build goes on with no partner zones (a release
#                  before a partner's written OK is on file);
#   set            each entry must be a plain zone (like example.com),
#                  joined by commas or spaces; a bad entry stops the build,
#                  naming only its position.
# The variable is exported so every build step (npm run build, the tauri
# build's own beforeBuildCommand) sees the same value.
#
# Usage:
#   source scripts/partner-zones-env.sh
#   require_partner_zones_env

require_partner_zones_env() {
    if [ -z "${VITE_K2_SERVED_ZONES+x}" ]; then
        echo "ERROR: VITE_K2_SERVED_ZONES is not set. A release build needs it set: to the partner zones, or to an empty value for none." >&2
        echo "  Put it in the gitignored .env.local (never commit it). Dev builds don't need it." >&2
        return 1
    fi
    export VITE_K2_SERVED_ZONES
    local raw part zone i=0 any=""
    local -a parts=()
    raw="$(printf '%s' "$VITE_K2_SERVED_ZONES" | tr ',\t\r\n' '    ')"
    # Split on spaces without glob expansion.
    read -r -a parts <<< "$raw" || true
    for part in ${parts[@]+"${parts[@]}"}; do
        i=$((i + 1))
        zone="$(printf '%s' "$part" | tr '[:upper:]' '[:lower:]')"
        zone="${zone%.}"
        if ! [[ "$zone" =~ ^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$ ]]; then
            echo "ERROR: VITE_K2_SERVED_ZONES is malformed: entry $i is not a zone (like example.com). Zones joined by commas or spaces." >&2
            return 1
        fi
        any=1
    done
    if [ -z "$any" ]; then
        echo "  Partner sign-in: no partner zones in this build"
    else
        echo "  Partner sign-in: partner zones set (value not printed)"
    fi
}

# "set" when the value names at least one zone, else "empty" (unset counts
# as empty here; require_partner_zones_env refuses unset first).
partner_zones_state() {
    local raw
    raw="$(printf '%s' "${VITE_K2_SERVED_ZONES:-}" | tr -d ', \t\r\n')"
    if [ -n "$raw" ]; then echo set; else echo empty; fi
}
