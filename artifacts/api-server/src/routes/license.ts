import { Router, type IRouter } from "express";
import { requireAuth, verifyAccessToken } from "../lib/auth";
import {
  activateLicenseKey,
  getLicenseStatus,
} from "../lib/licensing";
import { db, activityLogs } from "@workspace/db";

const router: IRouter = Router();

// Public status endpoint (used by login & activation gate — returns safe metadata only)
router.get("/v1/license/status", async (req, res) => {
  try {
    const status = await getLicenseStatus(false);
    res.json({
      success: true,
      message: "License status retrieved",
      data: {
        valid: status.valid,
        locked: status.locked,
        enforcement: status.enforcement,
        status: status.status,
        message: status.message,
        publicKeyConfigured: status.publicKeyConfigured,
        installationId: status.installationId,
        issuedTo: status.payload?.issuedTo ?? null,
        licenseId: status.payload?.licenseId ?? null,
        tier: status.payload?.tier ?? null,
        expiresAt: status.payload?.expiresAt ?? null,
        daysRemaining: status.daysRemaining,
        graceDaysRemaining: status.graceDaysRemaining,
        activatedAt: status.activatedAt,
      },
    });
  } catch (err) {
    req.log.error({ err }, "Get license status error");
    res.status(500).json({ success: false, message: "Failed to check license status", data: null });
  }
});

// Authenticated full license details + usage counts (Admin only)
router.get("/v1/license/details", requireAuth, async (req, res) => {
  if (!req.user || (req.user.roleName !== "Super Admin" && req.user.roleName !== "Agency Admin")) {
    res.status(403).json({ success: false, message: "Super Admin or Agency Admin role required", data: null });
    return;
  }
  try {
    const status = await getLicenseStatus(true);
    res.json({
      success: true,
      message: "License details retrieved",
      data: status,
    });
  } catch (err) {
    req.log.error({ err }, "Get license details error");
    res.status(500).json({ success: false, message: "Failed to load license details", data: null });
  }
});

// Activate or renew a signed Ed25519 license key.
// When the instance is already licensed & unlocked, requires Super Admin auth.
// When locked (unlicensed/expired), allows activation directly because only a
// vendor-signed Ed25519 key bound to this installationId can pass verification.
router.post("/v1/license/activate", async (req, res) => {
  try {
    const current = await getLicenseStatus(false);
    let actorUserId: string | null = null;

    const authHeader = req.headers.authorization;
    if (authHeader?.startsWith("Bearer ")) {
      try {
        const decoded = verifyAccessToken(authHeader.slice(7));
        actorUserId = decoded.userId;
        if (!current.locked && decoded.roleName !== "Super Admin") {
          res.status(403).json({ success: false, message: "Super Admin role required to replace an active license", data: null });
          return;
        }
      } catch {
        if (!current.locked) {
          res.status(401).json({ success: false, message: "Valid Super Admin authentication required", data: null });
          return;
        }
      }
    } else if (!current.locked) {
      res.status(401).json({ success: false, message: "Super Admin authentication required to update license", data: null });
      return;
    }

    const { licenseKey } = (req.body ?? {}) as { licenseKey?: string };
    if (!licenseKey || typeof licenseKey !== "string" || !licenseKey.trim()) {
      res.status(400).json({ success: false, message: "licenseKey is required", data: null });
      return;
    }

    const result = await activateLicenseKey(licenseKey, actorUserId);
    if (!result.ok) {
      res.status(400).json({
        success: false,
        message: result.message,
        data: result.status,
      });
      return;
    }

    // Audit log entry (non-fatal if fails)
    try {
      await db.insert(activityLogs).values({
        userId: actorUserId,
        actionType: "LICENSE_ACTIVATED",
        entityType: "system",
        entityId: null,
        description: `Activated license ${result.status.payload?.licenseId ?? ""} for ${result.status.payload?.issuedTo ?? "organization"}`,
        metadata: {
          licenseId: result.status.payload?.licenseId,
          tier: result.status.payload?.tier,
          expiresAt: result.status.payload?.expiresAt,
        },
      });
    } catch {
      // ignore audit failure
    }

    res.json({
      success: true,
      message: result.message,
      data: result.status,
    });
  } catch (err) {
    req.log.error({ err }, "Activate license error");
    res.status(500).json({ success: false, message: "Failed to activate license", data: null });
  }
});

export default router;
