import { useEffect, useState } from "react";
import { subdomainOfServerUrl } from "../lib/avatarCache";
import {
  badgeTotalsSupported,
  getBadgeDiagnostics,
  summarizeBadgeDiagnostics,
  type BadgeDiagnosticsSummary,
} from "../lib/badgeTotals";
import { useServersStore } from "../stores/servers";
import { e2eDiagnostics, type E2eDiagnostics } from "../lib/pushE2e";
import { mountainTime } from "./threadModel";
import { usePhoneClock24 } from "./TimeText";

const MUTED = "var(--color-text-muted)";
const HAIRLINE = "0.5px solid var(--color-wash-2)";

/** "Oct 17 3:04 PM", as every other time in the app, or "Never". */
export function formatLastReceived(ms: number | null): string {
  return mountainTime(ms) || "Never";
}

/** Server settings → Notifications → "Diagnostics": how many badge pushes
 *  this phone actually received from the server (silent badge pushes and
 *  alert pushes carrying totals; APNs may throttle or drop the silent
 *  ones, so only the phone can tell). Read-only, collapsed by default,
 *  shown only where badge totals work (push available on iOS) and for a
 *  `<label>.k2.dev` server. Counts load when opened. */
export function BadgeDiagnosticsRow({ serverId }: { serverId: string }) {
  const url = useServersStore((s) => s.servers.find((x) => x.id === serverId)?.url ?? null);
  const subdomain = subdomainOfServerUrl(url);
  const [supported, setSupported] = useState(false);
  const [open, setOpen] = useState(false);
  const [summary, setSummary] = useState<BadgeDiagnosticsSummary | null>(null);
  const [sealed, setSealed] = useState<E2eDiagnostics | null>(null);
  const [loading, setLoading] = useState(false);
  usePhoneClock24();

  useEffect(() => {
    let live = true;
    void badgeTotalsSupported().then((ok) => {
      if (live) setSupported(ok);
    });
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    if (!open || !subdomain) return;
    let live = true;
    setLoading(true);
    void getBadgeDiagnostics().then((d) => {
      if (!live) return;
      setSummary(summarizeBadgeDiagnostics(d, subdomain));
      setLoading(false);
    });
    void e2eDiagnostics().then((d) => {
      if (live) setSealed(d);
    });
    return () => {
      live = false;
    };
  }, [open, subdomain]);

  if (!supported || !subdomain) return null;
  const panelId = `server-settings-badge-diag-${serverId}`;
  return (
    <div style={{ borderTop: HAIRLINE }} data-testid="server-settings-badge-diagnostics">
      <button
        type="button"
        className="w-full flex items-center justify-between text-left text-[15px]"
        style={{ minHeight: 40, padding: "9px 16px", color: MUTED }}
        aria-expanded={open}
        aria-controls={panelId}
        data-testid="server-settings-badge-diagnostics-toggle"
        onClick={() => setOpen((v) => !v)}
      >
        <span>Diagnostics</span>
        <svg
          width="12"
          height="12"
          viewBox="0 0 24 24"
          fill="none"
          stroke={MUTED}
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden
          style={{ transform: open ? "rotate(90deg)" : undefined, transition: "transform 120ms" }}
        >
          <polyline points="9 18 15 12 9 6" />
        </svg>
      </button>
      {open ? (
        <div
          id={panelId}
          className="text-[13px]"
          style={{ padding: "0 16px 10px", color: MUTED, lineHeight: 1.5 }}
          data-testid="server-settings-badge-diagnostics-panel"
        >
          {loading || !summary ? (
            <span>Loading…</span>
          ) : (
            <>
              <DiagLine
                label="Today"
                value={`${summary.today.silent} silent · ${summary.today.alert} alert`}
                testId="badge-diag-today"
              />
              <DiagLine
                label="Last 7 days"
                value={`${summary.week.silent} silent · ${summary.week.alert} alert`}
                testId="badge-diag-week"
              />
              <DiagLine
                label="Last received"
                value={formatLastReceived(summary.lastAt)}
                testId="badge-diag-last"
              />
              {sealed?.available ? <SealedLines d={sealed} serverId={serverId} subdomain={subdomain} /> : null}
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}

function DiagLine({ label, value, testId }: { label: string; value: string; testId: string }) {
  return (
    <div className="flex justify-between" style={{ gap: 12 }}>
      <span>{label}</span>
      <span className="text-right" data-testid={testId}>
        {value}
      </span>
    </div>
  );
}

/** K2 0.46.3 encrypted pushes: this server's key (id only, never the key)
 *  and the last sealed pushes from it (result, kind, size; never text). */
function SealedLines({ d, serverId, subdomain }: { d: E2eDiagnostics; serverId: string; subdomain: string }) {
  const keys = d.keys.filter((k) => k.server === serverId);
  const current = keys.find((k) => k.retireAt == null) ?? null;
  const pushes = d.pushes
    .filter((p) => p.server === subdomain || (p.result !== "ok" && !p.server))
    .slice(0, 5);
  return (
    <>
      <DiagLine
        label="Encryption key"
        value={
          current
            ? `${current.keyId.slice(0, 8)} · ${current.enclave ? "Secure Enclave" : "software"}`
            : "None"
        }
        testId="badge-diag-e2e-key"
      />
      {pushes.map((p, i) => (
        <DiagLine
          key={i}
          label={formatLastReceived(typeof p.at === "number" ? p.at * 1000 : null)}
          value={`${String(p.kind ?? "")} · ${String(p.result ?? "")} · ${String(p.e2eLength ?? "")}`}
          testId="badge-diag-e2e-push"
        />
      ))}
    </>
  );
}
