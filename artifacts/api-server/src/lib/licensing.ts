import crypto from "node:crypto";
import os from "node:os";
import fs from "node:fs";
import type { Request, Response, NextFunction } from "express";
import { eq, isNull, sql } from "drizzle-orm";
import { db, systemLicense, users, assets, agencies } from "@workspace/db";
import { logger } from "./logger";

export type LicenseTier = "trial" | "standard" | "enterprise" | "sovereign";

export interface LicensePayload {
  v: 1;
  licenseId: string;
  issuedTo: string;
  contactEmail?: string | null;
  tier: LicenseTier;
  machineFingerprint: string; // "INST-XXXX-XXXX-XXXX-XXXX" or "*"
  issuedAt: string; // ISO date
  expiresAt: string | null; // ISO date or null for perpetual
  graceDays?: number;
  maxOrganizations?: number | null;
  maxUsers?: number | null;
  maxAssets?: number | null;
  allowedModules?: string[] | null;
}

export type LicenseStateCode =
  | "active"
  | "grace_period"
  | "unlicensed"
  | "expired"
  | "machine_mismatch"
  | "clock_tampered"
  | "invalid_signature"
  | "public_key_missing";

export interface LicenseStatus {
  valid: boolean;
  locked: boolean;
  enforcement: "strict" | "grace" | "off";
  status: LicenseStateCode;
  message: string;
  publicKeyConfigured: boolean;
  installationId: string;
  payload: LicensePayload | null;
  daysRemaining: number | null;
  graceDaysRemaining: number | null;
  activatedAt: string | null;
  usage?: {
    users: number;
    assets: number;
    organizations: number;
  };
}

const LICENSE_PREFIX = "AMLIC1";
const CLOCK_ROLLBACK_TOLERANCE_MS = 24 * 60 * 60 * 1000; // 24 hours

let ensuredTable = false;
let cachedStatus: { status: LicenseStatus; cachedAt: number } | null = null;
const CACHE_TTL_MS = 30_000;

export function invalidateLicenseCache(): void {
  cachedStatus = null;
}

export function getEnforcementMode(): "strict" | "grace" | "off" {
  const raw = (process.env.LICENSE_ENFORCEMENT || "grace").trim().toLowerCase();
  if (raw === "strict" || raw === "off" || raw === "grace") return raw;
  return "grace";
}

function loadPublicKeyPem(): string | null {
  const inline = process.env.LICENSE_PUBLIC_KEY?.trim();
  if (inline) {
    return inline.includes("BEGIN PUBLIC KEY")
      ? inline.replace(/\\n/g, "\n")
      : `-----BEGIN PUBLIC KEY-----\n${inline}\n-----END PUBLIC KEY-----`;
  }
  const keyFile = process.env.LICENSE_PUBLIC_KEY_FILE?.trim();
  if (keyFile && fs.existsSync(keyFile)) {
    try {
      return fs.readFileSync(keyFile, "utf8").trim();
    } catch {
      return null;
    }
  }
  return null;
}

function readOsMachineId(): string {
  // Linux machine-id
  for (const p of ["/etc/machine-id", "/var/lib/dbus/machine-id"]) {
    try {
      if (fs.existsSync(p)) {
        const val = fs.readFileSync(p, "utf8").trim();
        if (val) return val;
      }
    } catch {
      // ignore
    }
  }
  // Stable hardware/network traits (cross-platform including Windows)
  const macs: string[] = [];
  const ifaces = os.networkInterfaces();
  for (const list of Object.values(ifaces)) {
    if (!list) continue;
    for (const iface of list) {
      if (!iface.internal && iface.mac && iface.mac !== "00:00:00:00:00:00") {
        macs.push(iface.mac.toLowerCase());
      }
    }
  }
  macs.sort();
  return [
    os.hostname().toLowerCase(),
    os.platform(),
    os.arch(),
    macs[0] || "no-mac",
  ].join("|");
}

export function computeMachineFingerprint(installationSalt: string): string {
  const raw = `${readOsMachineId()}::${installationSalt}`;
  const hash = crypto.createHash("sha256").update(raw).digest("hex").toUpperCase();
  return `INST-${hash.slice(0, 4)}-${hash.slice(4, 8)}-${hash.slice(8, 12)}-${hash.slice(12, 16)}`;
}

async function ensureLicenseTable(): Promise<void> {
  if (ensuredTable) return;
  try {
    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS system_license (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        installation_salt varchar(128) NOT NULL,
        machine_fingerprint varchar(64),
        license_key text,
        license_id varchar(120),
        issued_to varchar(255),
        tier varchar(50),
        expires_at timestamp,
        activated_at timestamp,
        activated_by uuid,
        last_seen_at timestamp NOT NULL DEFAULT now(),
        created_at timestamp NOT NULL DEFAULT now(),
        updated_at timestamp NOT NULL DEFAULT now()
      );
    `);
    ensuredTable = true;
  } catch (err) {
    logger.warn({ err }, "License: could not ensure system_license table");
  }
}

async function getOrCreateLicenseRow() {
  await ensureLicenseTable();
  const [existing] = await db.select().from(systemLicense).limit(1);
  if (existing) return existing;

  const salt = crypto.randomBytes(24).toString("hex");
  const fp = computeMachineFingerprint(salt);
  const [created] = await db
    .insert(systemLicense)
    .values({
      installationSalt: salt,
      machineFingerprint: fp,
      lastSeenAt: new Date(),
    })
    .returning();
  return created;
}

export function verifySignedLicenseKey(
  rawKey: string,
  currentInstallationId: string,
  lastSeenAt?: Date | null,
): {
  valid: boolean;
  status: LicenseStateCode;
  message: string;
  payload: LicensePayload | null;
  daysRemaining: number | null;
  graceDaysRemaining: number | null;
} {
  const publicKeyPem = loadPublicKeyPem();
  if (!publicKeyPem) {
    return {
      valid: false,
      status: "public_key_missing",
      message: "Server LICENSE_PUBLIC_KEY is not configured.",
      payload: null,
      daysRemaining: null,
      graceDaysRemaining: null,
    };
  }

  const trimmed = rawKey.trim().replace(/\s+/g, "");
  const parts = trimmed.split(".");
  if (parts.length !== 3 || parts[0] !== LICENSE_PREFIX) {
    return {
      valid: false,
      status: "invalid_signature",
      message: "Malformed license key format. Expected AMLIC1.<payload>.<signature>.",
      payload: null,
      daysRemaining: null,
      graceDaysRemaining: null,
    };
  }

  const [, payloadB64, sigB64] = parts;
  let sigOk = false;
  try {
    const publicKey = crypto.createPublicKey(publicKeyPem);
    const sigBuf = Buffer.from(sigB64, "base64url");
    sigOk = crypto.verify(null, Buffer.from(payloadB64, "utf8"), publicKey, sigBuf);
  } catch {
    sigOk = false;
  }

  if (!sigOk) {
    return {
      valid: false,
      status: "invalid_signature",
      message: "License signature verification failed. Key may be corrupted or unauthorized.",
      payload: null,
      daysRemaining: null,
      graceDaysRemaining: null,
    };
  }

  let payload: LicensePayload;
  try {
    const decoded = Buffer.from(payloadB64, "base64url").toString("utf8");
    payload = JSON.parse(decoded) as LicensePayload;
    if (payload.v !== 1 || !payload.licenseId || !payload.issuedTo || !payload.machineFingerprint) {
      throw new Error("Incomplete payload");
    }
  } catch {
    return {
      valid: false,
      status: "invalid_signature",
      message: "License payload is malformed.",
      payload: null,
      daysRemaining: null,
      graceDaysRemaining: null,
    };
  }

  // Hardware / installation binding check
  if (
    payload.machineFingerprint !== "*" &&
    payload.machineFingerprint.toUpperCase() !== currentInstallationId.toUpperCase()
  ) {
    return {
      valid: false,
      status: "machine_mismatch",
      message: `This license is bound to installation ${payload.machineFingerprint}, not this server (${currentInstallationId}).`,
      payload,
      daysRemaining: null,
      graceDaysRemaining: null,
    };
  }

  // Anti-clock-rollback check
  const now = Date.now();
  if (lastSeenAt && now < lastSeenAt.getTime() - CLOCK_ROLLBACK_TOLERANCE_MS) {
    return {
      valid: false,
      status: "clock_tampered",
      message: "System clock appears to have been rolled back. Restore accurate server time to continue.",
      payload,
      daysRemaining: null,
      graceDaysRemaining: null,
    };
  }

  // Expiry & grace period check
  if (payload.expiresAt) {
    const expMs = new Date(payload.expiresAt).getTime();
    if (!Number.isFinite(expMs)) {
      return {
        valid: false,
        status: "invalid_signature",
        message: "License expiration timestamp is invalid.",
        payload,
        daysRemaining: null,
        graceDaysRemaining: null,
      };
    }

    const diffMs = expMs - now;
    const daysRemaining = Math.ceil(diffMs / (24 * 60 * 60 * 1000));
    const graceDays = typeof payload.graceDays === "number" && payload.graceDays >= 0 ? payload.graceDays : 14;

    if (diffMs < 0) {
      const daysPast = Math.floor(Math.abs(diffMs) / (24 * 60 * 60 * 1000));
      const graceRemaining = graceDays - daysPast;
      if (graceRemaining > 0) {
        return {
          valid: true,
          status: "grace_period",
          message: `License expired on ${payload.expiresAt.slice(0, 10)}. ${graceRemaining} day(s) remaining in grace period.`,
          payload,
          daysRemaining,
          graceDaysRemaining: graceRemaining,
        };
      }
      return {
        valid: false,
        status: "expired",
        message: `License expired on ${payload.expiresAt.slice(0, 10)} and the grace period has ended. Please renew.`,
        payload,
        daysRemaining,
        graceDaysRemaining: 0,
      };
    }

    return {
      valid: true,
      status: "active",
      message: `Licensed to ${payload.issuedTo} (${payload.tier}).`,
      payload,
      daysRemaining,
      graceDaysRemaining: null,
    };
  }

  return {
    valid: true,
    status: "active",
    message: `Perpetual license active for ${payload.issuedTo} (${payload.tier}).`,
    payload,
    daysRemaining: null,
    graceDaysRemaining: null,
  };
}

export async function getLicenseUsage(): Promise<{ users: number; assets: number; organizations: number }> {
  const [[uRow], [aRow], [oRow]] = await Promise.all([
    db.select({ count: sql<number>`count(*)::int` }).from(users).where(eq(users.active, true)),
    db.select({ count: sql<number>`count(*)::int` }).from(assets).where(isNull(assets.deletedAt)),
    db.select({ count: sql<number>`count(*)::int` }).from(agencies).where(eq(agencies.active, true)),
  ]);
  return {
    users: Number(uRow?.count ?? 0),
    assets: Number(aRow?.count ?? 0),
    organizations: Number(oRow?.count ?? 0),
  };
}

export async function getLicenseStatus(includeUsage = false): Promise<LicenseStatus> {
  if (!includeUsage && cachedStatus && Date.now() - cachedStatus.cachedAt < CACHE_TTL_MS) {
    return cachedStatus.status;
  }

  const enforcement = getEnforcementMode();
  const publicKeyConfigured = Boolean(loadPublicKeyPem());
  const row = await getOrCreateLicenseRow();
  const installationId = computeMachineFingerprint(row.installationSalt);

  // Advance monotonic high-water clock if current time is newer
  const now = new Date();
  if (!row.lastSeenAt || now.getTime() > row.lastSeenAt.getTime() + 60_000) {
    db.update(systemLicense)
      .set({ lastSeenAt: now, updatedAt: now })
      .where(eq(systemLicense.id, row.id))
      .catch(() => {});
  }

  const rawKey = row.licenseKey || process.env.LICENSE_KEY || null;
  let result: LicenseStatus;

  if (!rawKey) {
    result = {
      valid: false,
      locked: enforcement === "strict",
      enforcement,
      status: publicKeyConfigured ? "unlicensed" : "public_key_missing",
      message: publicKeyConfigured
        ? "No license key installed. Send your Installation ID to your software vendor to obtain an activation key."
        : "Server LICENSE_PUBLIC_KEY is not configured yet.",
      publicKeyConfigured,
      installationId,
      payload: null,
      daysRemaining: null,
      graceDaysRemaining: null,
      activatedAt: null,
    };
  } else {
    const verification = verifySignedLicenseKey(rawKey, installationId, row.lastSeenAt);
    result = {
      valid: verification.valid,
      locked: enforcement === "strict" && !verification.valid,
      enforcement,
      status: verification.status,
      message: verification.message,
      publicKeyConfigured,
      installationId,
      payload: verification.payload,
      daysRemaining: verification.daysRemaining,
      graceDaysRemaining: verification.graceDaysRemaining,
      activatedAt: row.activatedAt ? row.activatedAt.toISOString() : null,
    };
  }

  if (includeUsage) {
    result.usage = await getLicenseUsage();
  } else {
    cachedStatus = { status: result, cachedAt: Date.now() };
  }

  return result;
}

export async function activateLicenseKey(
  rawKey: string,
  activatedByUserId: string | null,
): Promise<{ ok: boolean; status: LicenseStatus; message: string }> {
  const row = await getOrCreateLicenseRow();
  const installationId = computeMachineFingerprint(row.installationSalt);
  const verification = verifySignedLicenseKey(rawKey, installationId, row.lastSeenAt);

  if (!verification.valid || !verification.payload) {
    return {
      ok: false,
      status: await getLicenseStatus(true),
      message: verification.message,
    };
  }

  const now = new Date();
  await db
    .update(systemLicense)
    .set({
      licenseKey: rawKey.trim().replace(/\s+/g, ""),
      machineFingerprint: installationId,
      licenseId: verification.payload.licenseId,
      issuedTo: verification.payload.issuedTo,
      tier: verification.payload.tier,
      expiresAt: verification.payload.expiresAt ? new Date(verification.payload.expiresAt) : null,
      activatedAt: now,
      activatedBy: activatedByUserId,
      lastSeenAt: now,
      updatedAt: now,
    })
    .where(eq(systemLicense.id, row.id));

  invalidateLicenseCache();
  const updatedStatus = await getLicenseStatus(true);
  return {
    ok: true,
    status: updatedStatus,
    message: `License activated successfully for ${verification.payload.issuedTo}.`,
  };
}

export async function checkLicenseQuota(
  resource: "users" | "assets" | "organizations",
): Promise<{ allowed: boolean; message?: string }> {
  const status = await getLicenseStatus(false);
  if (!status.payload) return { allowed: true };

  const limit =
    resource === "users"
      ? status.payload.maxUsers
      : resource === "assets"
      ? status.payload.maxAssets
      : status.payload.maxOrganizations;

  if (limit == null || limit <= 0) return { allowed: true };

  const usage = await getLicenseUsage();
  if (usage[resource] >= limit) {
    return {
      allowed: false,
      message: `License limit reached: your ${status.payload.tier} license allows up to ${limit} ${resource} (currently ${usage[resource]}). Contact your vendor to upgrade.`,
    };
  }
  return { allowed: true };
}

export function enforceLicenseMiddleware(req: Request, res: Response, next: NextFunction): void {
  // Always allow health checks, authentication, public org branding, and license activation endpoints
  const p = req.path;
  if (
    p === "/healthz" ||
    p.startsWith("/v1/license") ||
    p.startsWith("/v1/auth") ||
    p === "/v1/public/organization"
  ) {
    next();
    return;
  }

  if (getEnforcementMode() !== "strict") {
    next();
    return;
  }

  getLicenseStatus(false)
    .then((status) => {
      if (status.locked) {
        res.status(402).json({
          success: false,
          code: "LICENSE_REQUIRED",
          message: status.message,
          data: {
            status: status.status,
            installationId: status.installationId,
          },
        });
        return;
      }
      next();
    })
    .catch((err) => {
      req.log?.error({ err }, "License middleware error");
      next();
    });
}
