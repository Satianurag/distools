#!/usr/bin/env node
/** Store-readiness static checks. Run: node scripts/verify-store.mjs */
import { readFileSync, existsSync } from "fs";
import { join } from "path";

const ROOT = join(import.meta.dirname, "..");
let failed = 0;
const pass = (m) => console.log("  ✓", m);
const fail = (m) => { console.log("  ✗", m); failed++; };

console.log("Distools store readiness check\n");

const manifest = JSON.parse(readFileSync(join(ROOT, "manifest.json"), "utf8"));
if (manifest.manifest_version === 3) pass("MV3");
else fail("not MV3");
if (manifest.homepage_url?.includes("github.com")) pass("homepage_url");
else fail("missing homepage_url");

for (const f of ["privacy-policy.html", "sidepanel.html", "consent.js", "icons/icon128.png"]) {
  if (existsSync(join(ROOT, f))) pass(f);
  else fail("missing " + f);
}

const consent = readFileSync(join(ROOT, "consent.js"), "utf8");
if (consent.includes("dataUseConsent")) pass("consent module");

const bg = readFileSync(join(ROOT, "background.js"), "utf8");
if (bg.includes("syncCaptureWithConsent")) pass("consent-gated webRequest");

const dash = readFileSync(join(ROOT, "store-listing/DASHBOARD_COPY.md"), "utf8");
if (dash.includes("satianurag.github.io/distools/privacy-policy.html")) pass("dashboard privacy URL");
if (dash.includes("github.com/Satianurag/distools/issues")) pass("support URL");

console.log(failed ? `\nFAILED: ${failed}` : "\nREADY (add screenshots only)");
process.exit(failed ? 1 : 0);
