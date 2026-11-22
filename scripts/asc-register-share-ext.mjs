#!/usr/bin/env node
// Register the Share extension's App ID and make its App Store profile,
// through the App Store Connect API (the same key release.sh uses).
//
//   node scripts/asc-register-share-ext.mjs --dry-run      what it would do (reads only)
//   node scripts/asc-register-share-ext.mjs                App ID + App Groups capability
//   node scripts/asc-register-share-ext.mjs --group-assigned
//                                                          ... and the profile(s)
//
// Options:
//   --dry-run         read only: list what exists and print every change it would make
//   --group-assigned  the App Group is assigned to the App ID in the developer portal
//                     (the API can turn App Groups on but can't pick the group): make
//                     the profiles, and check they carry the group
//   --dev             also the development profile ("K2 Companion Share Dev", every
//                     enabled iPhone/iPad, the Apple Development certificates)
//   --replace         delete and remake a profile that exists but lacks the App Group
//   --cert <id>       the Apple Distribution certificate's API id (default: the
//                     newest valid one)
//   --no-install      don't copy the profiles into this Mac's profile folders
//
// Credentials: ASC_API_KEY and ASC_API_ISSUER from the environment or
// .env.local; the key at ~/private_keys/AuthKey_<ASC_API_KEY>.p8.
//
// Idempotent: an App ID, capability or profile that's already right is left
// alone. Nothing is deleted without --replace.

import { createPrivateKey, sign } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const BUNDLE_ID = "com.alakazamlabs.k2so.companion.Share";
const BUNDLE_NAME = "K2 Companion Share";
const APP_GROUP = "group.com.alakazamlabs.k2so.companion";
const STORE_PROFILE = "K2 Companion Share App Store";
const DEV_PROFILE = "K2 Companion Share Dev";
const API = "https://api.appstoreconnect.apple.com";

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const option = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const DRY = flag("--dry-run");
const GROUP_ASSIGNED = flag("--group-assigned");
const DEV = flag("--dev");
const REPLACE = flag("--replace");
const INSTALL = !flag("--no-install");
const CERT = option("--cert");

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function say(line) {
  console.log(line);
}

function would(line) {
  say(`  ${DRY ? "would" : "→"} ${line}`);
}

// ── Credentials ──────────────────────────────────────────────────────

function readEnvLocal() {
  const out = {};
  const file = join(root, ".env.local");
  if (!existsSync(file)) return out;
  for (const raw of readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/.exec(raw);
    if (!m) continue;
    out[m[1]] = m[2].replace(/^(['"])(.*)\1$/, "$2");
  }
  return out;
}

const env = { ...readEnvLocal(), ...process.env };
const KEY_ID = env.ASC_API_KEY;
const ISSUER = env.ASC_API_ISSUER;
if (!KEY_ID || !ISSUER) {
  console.error("Set ASC_API_KEY and ASC_API_ISSUER (environment or .env.local).");
  process.exit(2);
}
const keyPath = join(homedir(), "private_keys", `AuthKey_${KEY_ID}.p8`);
if (!existsSync(keyPath)) {
  console.error(`No API key at ${keyPath}.`);
  process.exit(2);
}
const privateKey = createPrivateKey(readFileSync(keyPath, "utf8"));

function b64url(buf) {
  return Buffer.from(buf).toString("base64").replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
}

function token() {
  const now = Math.floor(Date.now() / 1000);
  const head = b64url(JSON.stringify({ alg: "ES256", kid: KEY_ID, typ: "JWT" }));
  const body = b64url(JSON.stringify({ iss: ISSUER, iat: now, exp: now + 15 * 60, aud: "appstoreconnect-v1" }));
  const sig = sign("sha256", Buffer.from(`${head}.${body}`), { key: privateKey, dsaEncoding: "ieee-p1363" });
  return `${head}.${body}.${b64url(sig)}`;
}

async function asc(method, path, body) {
  const res = await fetch(API + path, {
    method,
    headers: { Authorization: `Bearer ${token()}`, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  const json = text ? JSON.parse(text) : {};
  if (!res.ok) {
    const why = (json.errors ?? []).map((e) => `${e.title}: ${e.detail}`).join("; ") || text;
    throw new Error(`${method} ${path} → ${res.status} ${why}`);
  }
  return json;
}

/** Every page of a list. */
async function all(path) {
  const out = [];
  let next = path;
  while (next) {
    const page = await asc("GET", next.replace(API, ""));
    out.push(...(page.data ?? []));
    next = page.links?.next ?? null;
  }
  return out;
}

// ── Steps ────────────────────────────────────────────────────────────

async function ensureBundleId() {
  const found = (await all(`/v1/bundleIds?filter[identifier]=${encodeURIComponent(BUNDLE_ID)}&limit=200`)).find(
    (b) => b.attributes?.identifier === BUNDLE_ID
  );
  if (found) {
    say(`✓ App ID ${BUNDLE_ID} exists (${found.id}).`);
    return found.id;
  }
  would(`register App ID ${BUNDLE_ID} ("${BUNDLE_NAME}", iOS).`);
  if (DRY) return null;
  const made = await asc("POST", "/v1/bundleIds", {
    data: { type: "bundleIds", attributes: { identifier: BUNDLE_ID, name: BUNDLE_NAME, platform: "IOS" } },
  });
  say(`✓ App ID registered (${made.data.id}).`);
  return made.data.id;
}

async function ensureAppGroups(bundleId) {
  if (bundleId) {
    const caps = await all(`/v1/bundleIds/${bundleId}/bundleIdCapabilities`);
    if (caps.some((c) => c.attributes?.capabilityType === "APP_GROUPS")) {
      say("✓ App Groups capability is on.");
      return;
    }
  }
  would("turn on the App Groups capability.");
  if (DRY || !bundleId) return;
  await asc("POST", "/v1/bundleIdCapabilities", {
    data: {
      type: "bundleIdCapabilities",
      attributes: { capabilityType: "APP_GROUPS" },
      relationships: { bundleId: { data: { type: "bundleIds", id: bundleId } } },
    },
  });
  say("✓ App Groups capability turned on.");
}

async function pickCertificates(type) {
  const certs = (await all(`/v1/certificates?filter[certificateType]=${type}&limit=200`)).filter(
    (c) => new Date(c.attributes?.expirationDate ?? 0) > new Date()
  );
  if (type === "DISTRIBUTION" && CERT) {
    const hit = certs.find((c) => c.id === CERT);
    if (!hit) throw new Error(`No valid Apple Distribution certificate with id ${CERT}.`);
    return [hit];
  }
  certs.sort((a, b) => new Date(b.attributes.expirationDate) - new Date(a.attributes.expirationDate));
  if (!certs.length) throw new Error(`No valid ${type} certificate on this team.`);
  return type === "DISTRIBUTION" ? [certs[0]] : certs;
}

/** The profile's embedded plist (the signed blob carries it as text). */
function profileGroups(base64) {
  const text = Buffer.from(base64, "base64").toString("latin1");
  const m = /<key>com\.apple\.security\.application-groups<\/key>\s*<array>([\s\S]*?)<\/array>/.exec(text);
  if (!m) return [];
  return [...m[1].matchAll(/<string>([^<]*)<\/string>/g)].map((x) => x[1]);
}

function profileUuid(base64) {
  const text = Buffer.from(base64, "base64").toString("latin1");
  return /<key>UUID<\/key>\s*<string>([^<]+)<\/string>/.exec(text)?.[1] ?? null;
}

function install(name, base64) {
  if (!INSTALL) return;
  const uuid = profileUuid(base64);
  if (!uuid) {
    say(`  ! ${name}: no UUID in the profile; not installed.`);
    return;
  }
  const bytes = Buffer.from(base64, "base64");
  for (const dir of [
    join(homedir(), "Library", "MobileDevice", "Provisioning Profiles"),
    join(homedir(), "Library", "Developer", "Xcode", "UserData", "Provisioning Profiles"),
  ]) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${uuid}.mobileprovision`), bytes);
  }
  say(`  installed ${name} (${uuid}) in MobileDevice and Xcode UserData.`);
}

async function ensureProfile(bundleId, name, profileType, certType) {
  const existing = (await all(`/v1/profiles?filter[name]=${encodeURIComponent(name)}&limit=200`)).filter(
    (p) => p.attributes?.name === name
  );
  const active = existing.find((p) => p.attributes?.profileState === "ACTIVE");
  if (active) {
    const groups = profileGroups(active.attributes.profileContent ?? "");
    if (groups.includes(APP_GROUP)) {
      say(`✓ Profile "${name}" exists (${active.id}) and carries ${APP_GROUP}.`);
      if (!DRY) install(name, active.attributes.profileContent);
      return;
    }
    say(`! Profile "${name}" (${active.id}) lacks ${APP_GROUP} (it has: ${groups.join(", ") || "none"}).`);
    if (!REPLACE) {
      say("  Run again with --replace once the group is assigned in the portal.");
      return;
    }
    would(`delete profile ${active.id} ("${name}").`);
    if (!DRY) await asc("DELETE", `/v1/profiles/${active.id}`);
  }
  const certs = await pickCertificates(certType);
  say(`  certificate${certs.length > 1 ? "s" : ""}: ${certs.map((c) => `${c.attributes.name} ${c.id} (to ${c.attributes.expirationDate.slice(0, 10)})`).join(", ")}`);
  let devices = [];
  if (profileType === "IOS_APP_DEVELOPMENT") {
    devices = (await all("/v1/devices?filter[status]=ENABLED&limit=200")).filter((d) =>
      ["IPHONE", "IPAD"].includes(d.attributes?.deviceClass)
    );
    say(`  devices: ${devices.length}`);
  }
  would(`create ${profileType} profile "${name}" for ${BUNDLE_ID}.`);
  if (DRY || !bundleId) return;
  const relationships = {
    bundleId: { data: { type: "bundleIds", id: bundleId } },
    certificates: { data: certs.map((c) => ({ type: "certificates", id: c.id })) },
  };
  if (devices.length) relationships.devices = { data: devices.map((d) => ({ type: "devices", id: d.id })) };
  const made = await asc("POST", "/v1/profiles", {
    data: { type: "profiles", attributes: { name, profileType }, relationships },
  });
  const content = made.data.attributes.profileContent;
  const groups = profileGroups(content);
  say(`✓ Profile "${name}" created (${made.data.id}).`);
  if (!groups.includes(APP_GROUP)) {
    say(`! It lacks ${APP_GROUP}: assign the group to ${BUNDLE_ID} in the portal, then run with --group-assigned --replace.`);
    return;
  }
  install(name, content);
}

async function main() {
  say(`App Store Connect: ${BUNDLE_ID}${DRY ? " (dry run: nothing is changed)" : ""}`);
  const bundleId = await ensureBundleId();
  await ensureAppGroups(bundleId);
  if (!GROUP_ASSIGNED) {
    say("");
    say("Next, in the developer portal (the API can't do this):");
    say(`  Identifiers → ${BUNDLE_ID} → App Groups → Configure → check ${APP_GROUP} only → Save.`);
    say("Then run this again with --group-assigned to make the profile(s).");
    return;
  }
  await ensureProfile(bundleId, STORE_PROFILE, "IOS_APP_STORE", "DISTRIBUTION");
  if (DEV) await ensureProfile(bundleId, DEV_PROFILE, "IOS_APP_DEVELOPMENT", "DEVELOPMENT");
  say("");
  say("release.sh exports com.alakazamlabs.k2so.companion.Share with \"K2 Companion Share App Store\".");
}

main().catch((e) => {
  console.error(`Error: ${e.message}`);
  process.exit(1);
});
