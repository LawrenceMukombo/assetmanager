#!/usr/bin/env node
/**
 * VENDOR-ONLY LICENSE GENERATOR CLI (Ed25519)
 * ---------------------------------------------------------------------------
 * Keep your private key (vendor-private.pem) strictly on YOUR build/admin
 * laptop. NEVER commit vendor-private.pem to Git or include it in any client
 * delivery ZIP. Ship ONLY the public key (LICENSE_PUBLIC_KEY).
 *
 * Commands:
 *   1. Generate vendor keypair (one-time):
 *      node scripts/license-tool.mjs init-keys --out ./vendor-keys
 *
 *   2. Issue a signed license key for a client installation:
 *      node scripts/license-tool.mjs issue \
 *        --key ./vendor-keys/vendor-private.pem \
 *        --org "PNG Forest Authority" \
 *        --machine "INST-XXXX-XXXX-XXXX-XXXX" \
 *        --tier enterprise \
 *        --expires 2027-12-31 \
 *        --max-users 100 \
 *        --max-assets 10000 \
 *        --max-orgs 1
 *
 *   3. Verify / inspect any license key:
 *      node scripts/license-tool.mjs verify \
 *        --pub ./vendor-keys/vendor-public.pem \
 *        --license "AMLIC1...."
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const PREFIX = "AMLIC1";

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token.startsWith("--")) {
      const key = token.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith("--")) {
        args[key] = next;
        i++;
      } else {
        args[key] = true;
      }
    } else {
      args._.push(token);
    }
  }
  return args;
}

function cmdInitKeys(args) {
  const outDir = path.resolve(String(args.out || "./vendor-keys"));
  fs.mkdirSync(outDir, { recursive: true });
  const privPath = path.join(outDir, "vendor-private.pem");
  const pubPath = path.join(outDir, "vendor-public.pem");

  if (fs.existsSync(privPath) && !args.force) {
    console.error(`[ABORT] Private key already exists at ${privPath}. Pass --force to overwrite (this invalidates prior licenses).`);
    process.exit(1);
  }

  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519", {
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });

  fs.writeFileSync(privPath, privateKey, { mode: 0o600 });
  fs.writeFileSync(pubPath, publicKey, { mode: 0o644 });

  const singleLinePub = publicKey
    .replace(/-----BEGIN PUBLIC KEY-----/g, "")
    .replace(/-----END PUBLIC KEY-----/g, "")
    .replace(/\s+/g, "");

  console.log("=== Ed25519 Vendor Keypair Generated ===");
  console.log(`Private key (KEEP SECRET, NEVER SHARE): ${privPath}`);
  console.log(`Public key  (SHIP WITH APP):            ${pubPath}`);
  console.log("");
  console.log("Add this line to each client server's .env file:");
  console.log(`LICENSE_PUBLIC_KEY=${singleLinePub}`);
  console.log("LICENSE_ENFORCEMENT=strict");
}

function cmdIssue(args) {
  const privPath = path.resolve(String(args.key || "./vendor-keys/vendor-private.pem"));
  if (!fs.existsSync(privPath)) {
    console.error(`[ERROR] Private key not found at ${privPath}. Run 'init-keys' first.`);
    process.exit(1);
  }

  const org = String(args.org || "").trim();
  const machine = String(args.machine || "").trim();
  if (!org) {
    console.error("[ERROR] --org <Organization Name> is required.");
    process.exit(1);
  }
  if (!machine) {
    console.error('[ERROR] --machine <INST-XXXX-XXXX-XXXX-XXXX or "*"> is required.');
    process.exit(1);
  }

  const tier = String(args.tier || "enterprise").toLowerCase();
  if (!["trial", "standard", "enterprise", "sovereign"].includes(tier)) {
    console.error("[ERROR] --tier must be one of: trial, standard, enterprise, sovereign.");
    process.exit(1);
  }

  const nowIso = new Date().toISOString();
  const year = new Date().getUTCFullYear();
  const randomSuffix = crypto.randomBytes(3).toString("hex").toUpperCase();
  const licenseId = String(args.id || `LIC-${year}-${randomSuffix}`);

  let expiresAt = null;
  if (args.expires && String(args.expires).toLowerCase() !== "never") {
    const parsed = new Date(String(args.expires));
    if (Number.isNaN(parsed.getTime())) {
      console.error(`[ERROR] Invalid --expires date: ${args.expires} (use YYYY-MM-DD or 'never')`);
      process.exit(1);
    }
    expiresAt = parsed.toISOString();
  }

  const parseOptInt = (v) => {
    if (v === undefined || v === "" || String(v).toLowerCase() === "unlimited") return null;
    const n = Number(v);
    if (!Number.isInteger(n) || n <= 0) {
      console.error(`[ERROR] Invalid integer quota value: ${v}`);
      process.exit(1);
    }
    return n;
  };

  const payload = {
    v: 1,
    licenseId,
    issuedTo: org,
    contactEmail: args.email ? String(args.email).trim() : null,
    tier,
    machineFingerprint: machine === "*" ? "*" : machine.toUpperCase(),
    issuedAt: nowIso,
    expiresAt,
    graceDays: args["grace-days"] !== undefined ? Number(args["grace-days"]) : 14,
    maxOrganizations: parseOptInt(args["max-orgs"]),
    maxUsers: parseOptInt(args["max-users"]),
    maxAssets: parseOptInt(args["max-assets"]),
    allowedModules: args.modules ? String(args.modules).split(",").map((s) => s.trim()).filter(Boolean) : null,
  };

  const payloadB64 = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const privateKey = crypto.createPrivateKey(fs.readFileSync(privPath, "utf8"));
  const sigB64 = crypto.sign(null, Buffer.from(payloadB64, "utf8"), privateKey).toString("base64url");
  const licenseKey = `${PREFIX}.${payloadB64}.${sigB64}`;

  console.log("=== Signed License Key Issued ===");
  console.log(JSON.stringify(payload, null, 2));
  console.log("");
  console.log("LICENSE KEY (send this string to the client IT administrator):");
  console.log(licenseKey);
}

function cmdVerify(args) {
  const pubPath = path.resolve(String(args.pub || "./vendor-keys/vendor-public.pem"));
  const license = String(args.license || args._[1] || "").trim().replace(/\s+/g, "");
  if (!fs.existsSync(pubPath)) {
    console.error(`[ERROR] Public key not found at ${pubPath}.`);
    process.exit(1);
  }
  if (!license) {
    console.error("[ERROR] --license <AMLIC1....> is required.");
    process.exit(1);
  }
  const parts = license.split(".");
  if (parts.length !== 3 || parts[0] !== PREFIX) {
    console.error("[INVALID] Malformed license format.");
    process.exit(1);
  }
  const [, payloadB64, sigB64] = parts;
  const publicKey = crypto.createPublicKey(fs.readFileSync(pubPath, "utf8"));
  const ok = crypto.verify(null, Buffer.from(payloadB64, "utf8"), publicKey, Buffer.from(sigB64, "base64url"));
  if (!ok) {
    console.error("[INVALID] Cryptographic Ed25519 signature verification FAILED.");
    process.exit(1);
  }
  const payload = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8"));
  console.log("[VALID] Ed25519 signature verified.");
  console.log(JSON.stringify(payload, null, 2));
}

const args = parseArgs(process.argv.slice(2));
const cmd = args._[0];

if (cmd === "init-keys") {
  cmdInitKeys(args);
} else if (cmd === "issue") {
  cmdIssue(args);
} else if (cmd === "verify") {
  cmdVerify(args);
} else {
  console.log("Usage:");
  console.log("  node scripts/license-tool.mjs init-keys [--out ./vendor-keys]");
  console.log('  node scripts/license-tool.mjs issue --key ./vendor-keys/vendor-private.pem --org "Org Name" --machine "INST-..." [--tier enterprise] [--expires 2027-12-31] [--max-users 100] [--max-assets 10000] [--max-orgs 1]');
  console.log('  node scripts/license-tool.mjs verify --pub ./vendor-keys/vendor-public.pem --license "AMLIC1...."');
  process.exit(1);
}
