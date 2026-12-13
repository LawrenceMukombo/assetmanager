import { Router, type Request } from "express";
import { eq, and, desc, sql, inArray, isNotNull } from "drizzle-orm";
import {
  db,
  tenants,
  provinces,
  districts,
  facilities,
  assets,
  assetTransfers,
  userScope,
  agencies,
  organizationSettings,
} from "@workspace/db";
import { requireAuth } from "../lib/auth";
import { ICA_PRESENCE_NAMES } from "../lib/icaPresence";
import {
  listAvailableCountryPresets,
  seedCountryLocationsForTenant,
} from "../lib/countryLocations";

const router = Router();

function canManageLocations(roleName?: string): boolean {
  return roleName === "Super Admin" || roleName === "Agency Admin" || roleName === "National Asset Controller";
}

/**
 * Resolves the active country/tenant scope for the current request so that
 * every country/organization ONLY sees and modifies its own regions, provinces,
 * districts, and facilities — preventing cross-country data leaks.
 */
async function resolveActiveTenantContext(req: Request): Promise<{
  tenantId: string | null;
  countryCode: string | null;
  countryName: string | null;
}> {
  const user = req.user;
  const activeAgencyId =
    user?.agencyId ||
    ((user?.roleName === "Super Admin" || user?.scopeLevel === "national") &&
    typeof req.headers["x-active-agency-id"] === "string" &&
    req.headers["x-active-agency-id"] !== "all"
      ? req.headers["x-active-agency-id"]
      : null);

  let settingsRow:
    | { tenantId: string | null; countryCode: string | null; countryName: string | null }
    | undefined;
  let agencyTenantId: string | null = null;

  if (activeAgencyId) {
    const [[ag], [orgSet]] = await Promise.all([
      db.select({ tenantId: agencies.tenantId }).from(agencies).where(eq(agencies.id, activeAgencyId)).limit(1),
      db
        .select({
          tenantId: organizationSettings.tenantId,
          countryCode: organizationSettings.countryCode,
          countryName: organizationSettings.countryName,
        })
        .from(organizationSettings)
        .where(eq(organizationSettings.agencyId, activeAgencyId))
        .orderBy(desc(organizationSettings.updatedAt))
        .limit(1),
    ]);
    agencyTenantId = ag?.tenantId ?? null;
    settingsRow = orgSet;
  } else {
    const [globalSet] = await db
      .select({
        tenantId: organizationSettings.tenantId,
        countryCode: organizationSettings.countryCode,
        countryName: organizationSettings.countryName,
      })
      .from(organizationSettings)
      .where(sql`${organizationSettings.agencyId} IS NULL`)
      .orderBy(desc(organizationSettings.updatedAt))
      .limit(1);
    settingsRow = globalSet;
  }

  const countryCode = settingsRow?.countryCode?.trim().toUpperCase() || null;
  const countryName = settingsRow?.countryName?.trim() || null;

  // If a specific country code is configured (e.g. ZMB, KEN, RWA, GHA, PNG),
  // strictly resolve/create that country's dedicated tenant so each country
  // only sees its own geographic hierarchy.
  if (countryCode && countryCode !== "GLOBAL") {
    const [countryTenant] = await db
      .select({ id: tenants.id, code: tenants.code, name: tenants.name })
      .from(tenants)
      .where(eq(tenants.code, countryCode))
      .limit(1);

    if (countryTenant) {
      return { tenantId: countryTenant.id, countryCode: countryTenant.code, countryName: countryName || countryTenant.name };
    }

    const [createdTenant] = await db
      .insert(tenants)
      .values({ code: countryCode, name: countryName || countryCode, active: true })
      .onConflictDoNothing()
      .returning();

    if (createdTenant) {
      return { tenantId: createdTenant.id, countryCode: createdTenant.code, countryName: createdTenant.name };
    }
  }

  const fallbackTenantId = settingsRow?.tenantId || agencyTenantId || null;
  if (fallbackTenantId) {
    const [t] = await db.select().from(tenants).where(eq(tenants.id, fallbackTenantId)).limit(1);
    return { tenantId: fallbackTenantId, countryCode: t?.code ?? countryCode, countryName: t?.name ?? countryName };
  }

  // Last-resort fallback: first tenant in database
  const [firstTenant] = await db.select().from(tenants).limit(1);
  return {
    tenantId: firstTenant?.id ?? null,
    countryCode: firstTenant?.code ?? countryCode,
    countryName: firstTenant?.name ?? countryName,
  };
}

// Returns the curated facility-name allowlist for an agency, or null when no
// allowlist is defined. PNGICA is restricted to ICSA presence sites only.
async function getAgencyFacilityNameAllowlist(agencyId: string | null | undefined): Promise<string[] | null> {
  if (!agencyId) return null;
  const [row] = await db.select({ code: agencies.agencyCode }).from(agencies).where(eq(agencies.id, agencyId)).limit(1);
  if (!row) return null;
  if (row.code === "PNGICA") return ICA_PRESENCE_NAMES;
  return null;
}

// ─── COUNTRY PRESETS & AUTO-POPULATE ─────────────────────────────────────────

router.get("/v1/locations/country-presets", requireAuth, async (req, res) => {
  try {
    const ctx = await resolveActiveTenantContext(req);
    res.json({
      success: true,
      message: "Country presets retrieved",
      data: {
        activeTenantId: ctx.tenantId,
        activeCountryCode: ctx.countryCode,
        activeCountryName: ctx.countryName,
        presets: listAvailableCountryPresets(),
      },
    });
  } catch (err) {
    req.log.error({ err }, "Country presets error");
    res.status(500).json({ success: false, message: "Internal server error", data: null });
  }
});

router.post("/v1/locations/populate-country", requireAuth, async (req, res) => {
  try {
    if (!canManageLocations(req.user?.roleName)) {
      res.status(403).json({ success: false, message: "Administrative privileges required to populate country locations", data: null });
      return;
    }

    const ctx = await resolveActiveTenantContext(req);
    if (!ctx.tenantId) {
      res.status(400).json({ success: false, message: "No active country/tenant configured", data: null });
      return;
    }

    const requestedCode = typeof req.body?.countryCode === "string" && req.body.countryCode.trim()
      ? req.body.countryCode.trim().toUpperCase()
      : ctx.countryCode;

    if (!requestedCode) {
      res.status(400).json({ success: false, message: "No countryCode specified or configured for this organization", data: null });
      return;
    }

    const result = await seedCountryLocationsForTenant(ctx.tenantId, requestedCode);
    if (!result.presetFound) {
      res.status(404).json({
        success: false,
        message: `No built-in preset available for country code '${requestedCode}'. You can add locations manually or upload a CSV.`,
        data: result,
      });
      return;
    }

    res.json({
      success: true,
      message: `Populated ${result.provincesCreated} province(s) and ${result.districtsCreated} district(s) for ${requestedCode}.`,
      data: result,
    });
  } catch (err) {
    req.log.error({ err }, "Populate country locations error");
    res.status(500).json({ success: false, message: "Failed to populate country locations", data: null });
  }
});

// ─── REGIONS ─────────────────────────────────────────────────────────────────

router.get("/v1/locations/regions", requireAuth, async (req, res) => {
  try {
    const ctx = await resolveActiveTenantContext(req);
    if (!ctx.tenantId) {
      res.json({ success: true, message: "Regions retrieved", data: [] });
      return;
    }

    const rows = await db
      .select({
        region:        provinces.region,
        province_id:   provinces.id,
        province_name: provinces.provinceName,
        province_code: provinces.provinceCode,
      })
      .from(provinces)
      .where(and(eq(provinces.tenantId, ctx.tenantId), eq(provinces.active, true), isNotNull(provinces.region)))
      .orderBy(provinces.region, provinces.provinceName);

    // Group by region
    const regionMap: Record<string, { name: string; provinces: { id: string; provinceName: string; provinceCode: string }[] }> = {};
    for (const row of rows) {
      const rName = row.region!;
      if (!regionMap[rName]) regionMap[rName] = { name: rName, provinces: [] };
      regionMap[rName].provinces.push({ id: row.province_id, provinceName: row.province_name, provinceCode: row.province_code });
    }

    const data = Object.keys(regionMap)
      .sort((a, b) => a.localeCompare(b))
      .map((r) => regionMap[r]);

    res.json({ success: true, message: "Regions retrieved", data });
  } catch (err) {
    req.log.error({ err }, "Regions error");
    res.status(500).json({ success: false, message: "Internal server error", data: null });
  }
});

// ─── PROVINCES ───────────────────────────────────────────────────────────────

router.get("/v1/locations/provinces", requireAuth, async (req, res) => {
  try {
    const user = req.user!;
    const ctx = await resolveActiveTenantContext(req);
    if (!ctx.tenantId) {
      res.json({ success: true, message: "Provinces retrieved", data: [] });
      return;
    }

    if (user.scopeLevel === "national" || user.scopeLevel === "agency" || user.agencyId) {
      const rows = await db
        .select()
        .from(provinces)
        .where(and(eq(provinces.tenantId, ctx.tenantId), eq(provinces.active, true)))
        .orderBy(provinces.provinceName);
      res.json({ success: true, message: "Provinces retrieved", data: rows });
      return;
    }

    if (user.provinceId) {
      const rows = await db
        .select()
        .from(provinces)
        .where(and(eq(provinces.tenantId, ctx.tenantId), eq(provinces.active, true), eq(provinces.id, user.provinceId)))
        .orderBy(provinces.provinceName);
      res.json({ success: true, message: "Provinces retrieved", data: rows });
      return;
    }

    if (user.districtId) {
      const [district] = await db
        .select({ provinceId: districts.provinceId })
        .from(districts)
        .where(eq(districts.id, user.districtId))
        .limit(1);
      if (district) {
        const rows = await db
          .select()
          .from(provinces)
          .where(and(eq(provinces.tenantId, ctx.tenantId), eq(provinces.active, true), eq(provinces.id, district.provinceId)))
          .orderBy(provinces.provinceName);
        res.json({ success: true, message: "Provinces retrieved", data: rows });
        return;
      }
    }

    if (user.facilityId) {
      const [facilityRow] = await db
        .select({ districtId: facilities.districtId })
        .from(facilities)
        .where(eq(facilities.id, user.facilityId))
        .limit(1);
      if (facilityRow) {
        const [district] = await db
          .select({ provinceId: districts.provinceId })
          .from(districts)
          .where(eq(districts.id, facilityRow.districtId))
          .limit(1);
        if (district) {
          const rows = await db
            .select()
            .from(provinces)
            .where(and(eq(provinces.tenantId, ctx.tenantId), eq(provinces.active, true), eq(provinces.id, district.provinceId)))
            .orderBy(provinces.provinceName);
          res.json({ success: true, message: "Provinces retrieved", data: rows });
          return;
        }
      }
    }

    res.json({ success: true, message: "Provinces retrieved", data: [] });
  } catch (err) {
    req.log.error({ err }, "Get provinces error");
    res.status(500).json({ success: false, message: "Internal server error", data: null });
  }
});

router.post("/v1/locations/provinces", requireAuth, async (req, res) => {
  try {
    if (!canManageLocations(req.user?.roleName)) {
      res.status(403).json({ success: false, message: "Administrative privileges required to create provinces", data: null });
      return;
    }
    const ctx = await resolveActiveTenantContext(req);
    if (!ctx.tenantId) {
      res.status(400).json({ success: false, message: "No active country/tenant configured", data: null });
      return;
    }

    const {
      provinceName, provinceCode, region, capitalCity, population, areaKm2, description, themeAccentColor,
    } = req.body as {
      provinceName?: string;
      provinceCode?: string;
      region?: string | null;
      capitalCity?: string | null;
      population?: number | null;
      areaKm2?: string | null;
      description?: string | null;
      themeAccentColor?: string | null;
    };

    if (!provinceName?.trim()) {
      res.status(400).json({ success: false, message: "provinceName is required", data: null });
      return;
    }

    const rawCode = (provinceCode?.trim() || provinceName.trim().slice(0, 6)).toUpperCase().replace(/[^A-Z0-9-]/g, "");
    const prefix = ctx.countryCode ? `${ctx.countryCode}-` : "";
    const candidateCode = rawCode.startsWith(prefix) ? rawCode : `${prefix}${rawCode}`;

    const [created] = await db
      .insert(provinces)
      .values({
        tenantId: ctx.tenantId,
        provinceName: provinceName.trim(),
        provinceCode: candidateCode || `${prefix}PROV-${Math.floor(100 + Math.random() * 899)}`,
        region: region?.trim() || null,
        capitalCity: capitalCity?.trim() || null,
        population: population ?? null,
        areaKm2: areaKm2 ?? null,
        description: description?.trim() || null,
        themeAccentColor: themeAccentColor?.trim() || null,
        active: true,
      })
      .returning();

    res.status(201).json({ success: true, message: "Location created", data: created });
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === "23505") {
      res.status(409).json({ success: false, message: "Province/Region code already exists", data: null });
      return;
    }
    req.log.error({ err }, "Create province error");
    res.status(500).json({ success: false, message: "Internal server error", data: null });
  }
});

router.get("/v1/locations/provinces/:id", requireAuth, async (req, res) => {
  try {
    const user = req.user!;
    const provinceId = req.params.id as string;
    const ctx = await resolveActiveTenantContext(req);

    if (user.scopeLevel !== "national" && user.scopeLevel !== "agency" && !user.agencyId) {
      const allowedProvinceId = await resolveUserProvinceId(user);
      if (allowedProvinceId === null || allowedProvinceId !== provinceId) {
        res.status(403).json({ success: false, message: "Access denied: outside your geographic scope", data: null });
        return;
      }
    }

    const [row] = await db
      .select()
      .from(provinces)
      .where(ctx.tenantId ? and(eq(provinces.id, provinceId), eq(provinces.tenantId, ctx.tenantId)) : eq(provinces.id, provinceId))
      .limit(1);
    if (!row) {
      res.status(404).json({ success: false, message: "Province not found", data: null });
      return;
    }
    res.json({ success: true, message: "Province retrieved", data: row });
  } catch (err) {
    req.log.error({ err }, "Get province error");
    res.status(500).json({ success: false, message: "Internal server error", data: null });
  }
});

router.patch("/v1/locations/provinces/:id", requireAuth, async (req, res) => {
  try {
    const user = req.user!;
    if (!canManageLocations(user.roleName)) {
      res.status(403).json({ success: false, message: "Administrative privileges required to update provinces", data: null });
      return;
    }
    const ctx = await resolveActiveTenantContext(req);
    const provinceId = String(req.params.id);
    const {
      flagUrl, themeAccentColor, flagColors, provinceName,
      region, capitalCity, population, areaKm2, description,
    } = req.body as {
      flagUrl?: string | null;
      themeAccentColor?: string | null;
      flagColors?: string[] | null;
      provinceName?: string;
      region?: string | null;
      capitalCity?: string | null;
      population?: number | null;
      areaKm2?: string | null;
      description?: string | null;
    };

    const existing = await db
      .select()
      .from(provinces)
      .where(ctx.tenantId ? and(eq(provinces.id, provinceId), eq(provinces.tenantId, ctx.tenantId)) : eq(provinces.id, provinceId))
      .limit(1);
    if (existing.length === 0) {
      res.status(404).json({ success: false, message: "Province not found in active country", data: null });
      return;
    }

    const validatedColors = Array.isArray(flagColors)
      ? flagColors.filter((c) => typeof c === "string" && /^#[0-9a-fA-F]{6}$/.test(c)).slice(0, 8)
      : flagColors === null ? [] : undefined;

    const [updated] = await db
      .update(provinces)
      .set({
        ...(flagUrl !== undefined ? { flagUrl: flagUrl ?? null } : {}),
        ...(themeAccentColor !== undefined ? { themeAccentColor: themeAccentColor ?? null } : {}),
        ...(validatedColors !== undefined ? { flagColors: validatedColors } : {}),
        ...(provinceName !== undefined ? { provinceName } : {}),
        ...(region !== undefined ? { region: region ?? null } : {}),
        ...(capitalCity !== undefined ? { capitalCity: capitalCity ?? null } : {}),
        ...(population !== undefined ? { population: population ?? null } : {}),
        ...(areaKm2 !== undefined ? { areaKm2: areaKm2 ?? null } : {}),
        ...(description !== undefined ? { description: description ?? null } : {}),
        updatedAt: new Date(),
      })
      .where(eq(provinces.id, provinceId))
      .returning();

    if (!updated) {
      res.status(404).json({ success: false, message: "Province not found", data: null });
      return;
    }
    res.json({ success: true, message: "Province updated", data: updated });
  } catch (err) {
    req.log.error({ err }, "Update province error");
    res.status(500).json({ success: false, message: "Internal server error", data: null });
  }
});

router.delete("/v1/locations/provinces/:id", requireAuth, async (req, res) => {
  try {
    if (!canManageLocations(req.user?.roleName)) {
      res.status(403).json({ success: false, message: "Administrative privileges required to delete provinces", data: null });
      return;
    }
    const ctx = await resolveActiveTenantContext(req);
    const provinceId = String(req.params.id);

    const [existing] = await db
      .select()
      .from(provinces)
      .where(ctx.tenantId ? and(eq(provinces.id, provinceId), eq(provinces.tenantId, ctx.tenantId)) : eq(provinces.id, provinceId))
      .limit(1);

    if (!existing) {
      res.status(404).json({ success: false, message: "Location not found in active country", data: null });
      return;
    }

    const linkedAssets = await db.select({ id: assets.id }).from(assets).where(eq(assets.provinceId, provinceId)).limit(1);
    if (linkedAssets.length > 0) {
      res.status(409).json({
        success: false,
        message: "Cannot delete location: it has assets linked to it. Reassign those assets first.",
        data: null,
      });
      return;
    }

    const childDistricts = await db.select({ id: districts.id }).from(districts).where(eq(districts.provinceId, provinceId));
    if (childDistricts.length > 0) {
      res.status(409).json({
        success: false,
        message: `Cannot delete location: it still has ${childDistricts.length} child district(s)/department(s). Delete them first.`,
        data: null,
      });
      return;
    }

    await db.update(userScope).set({ provinceId: null }).where(eq(userScope.provinceId, provinceId));
    await db.delete(provinces).where(eq(provinces.id, provinceId));

    res.json({ success: true, message: "Location deleted", data: null });
  } catch (err) {
    req.log.error({ err }, "Delete province error");
    res.status(500).json({ success: false, message: "Internal server error", data: null });
  }
});

// ─── DISTRICTS ───────────────────────────────────────────────────────────────

router.get("/v1/locations/provinces/:id/districts", requireAuth, async (req, res) => {
  try {
    const user = req.user!;
    const provinceId = req.params.id as string;
    const ctx = await resolveActiveTenantContext(req);

    // Strictly verify the requested province belongs to the active country/tenant
    if (ctx.tenantId) {
      const [provCheck] = await db
        .select({ id: provinces.id })
        .from(provinces)
        .where(and(eq(provinces.id, provinceId), eq(provinces.tenantId, ctx.tenantId)))
        .limit(1);
      if (!provCheck) {
        res.status(403).json({ success: false, message: "Access denied: location outside active country scope", data: null });
        return;
      }
    }

    if (user.scopeLevel !== "national" && user.scopeLevel !== "agency" && !user.agencyId) {
      const allowedProvinceId = await resolveUserProvinceId(user);
      if (allowedProvinceId === null || allowedProvinceId !== provinceId) {
        res.status(403).json({ success: false, message: "Access denied: outside your geographic scope", data: null });
        return;
      }
    }

    const conditions = [eq(districts.provinceId, provinceId)];
    if (user.scopeLevel !== "national" && user.districtId) {
      conditions.push(eq(districts.id, user.districtId));
    }

    const rows = await db
      .select({
        id: districts.id,
        provinceId: districts.provinceId,
        districtName: districts.districtName,
        districtCode: districts.districtCode,
        population: districts.population,
        areaKm2: districts.areaKm2,
        description: districts.description,
        active: districts.active,
        facilityCount: sql<number>`count(distinct ${facilities.id})::int`,
        assetCount: sql<number>`count(distinct ${assets.id})::int`,
      })
      .from(districts)
      .leftJoin(facilities, eq(facilities.districtId, districts.id))
      .leftJoin(assets, and(eq(assets.districtId, districts.id)))
      .where(and(...conditions))
      .groupBy(districts.id)
      .orderBy(districts.districtName);

    res.json({ success: true, message: "Districts retrieved", data: rows });
  } catch (err) {
    req.log.error({ err }, "Get districts error");
    res.status(500).json({ success: false, message: "Internal server error", data: null });
  }
});

// Returns the latest district_code in the given province whose value matches
// `[PREFIX]-[NNN]`, sorted by the numeric suffix. Used by the New District
// dialog to prefill the next code in sequence. Also returns the parent
// province's code so the client can fall back to `[PROVINCE]-001` when no
// numbered district exists yet.
router.get("/v1/locations/districts/latest-code", requireAuth, async (req, res) => {
  if (!req.user) return;
  try {
    const provinceId = String((req.query as { provinceId?: string }).provinceId ?? "");
    if (!provinceId) {
      res.status(400).json({ success: false, message: "provinceId is required", data: null });
      return;
    }

    const user = req.user;
    if (user.scopeLevel !== "national") {
      const allowedProvinceId = await resolveUserProvinceId(user);
      if (allowedProvinceId === null || allowedProvinceId !== provinceId) {
        res.status(403).json({ success: false, message: "Access denied: outside your geographic scope", data: null });
        return;
      }
    }

    const [prov] = await db
      .select({ provinceCode: provinces.provinceCode })
      .from(provinces)
      .where(eq(provinces.id, provinceId))
      .limit(1);
    if (!prov) {
      res.status(404).json({ success: false, message: "Province not found", data: null });
      return;
    }

    const [row] = await db
      .select({ districtCode: districts.districtCode })
      .from(districts)
      .where(and(
        eq(districts.provinceId, provinceId),
        sql`${districts.districtCode} ~ '^[A-Z0-9]+-[0-9]+$'`,
      ))
      .orderBy(sql`CAST(SPLIT_PART(${districts.districtCode}, '-', 2) AS INTEGER) DESC`)
      .limit(1);

    res.json({
      success: true,
      message: "Latest district code retrieved",
      data: { latestCode: row?.districtCode ?? null, provinceCode: prov.provinceCode },
    });
  } catch (err) {
    req.log.error({ err }, "Get latest district code error");
    res.status(500).json({ success: false, message: "Internal server error", data: null });
  }
});

router.get("/v1/locations/districts/:id", requireAuth, async (req, res) => {
  try {
    const districtId = req.params.id as string;
    const [row] = await db
      .select({
        id: districts.id,
        provinceId: districts.provinceId,
        districtName: districts.districtName,
        districtCode: districts.districtCode,
        population: districts.population,
        areaKm2: districts.areaKm2,
        description: districts.description,
        active: districts.active,
        facilityCount: sql<number>`count(distinct ${facilities.id})::int`,
      })
      .from(districts)
      .leftJoin(facilities, eq(facilities.districtId, districts.id))
      .where(eq(districts.id, districtId))
      .groupBy(districts.id)
      .limit(1);
    if (!row) {
      res.status(404).json({ success: false, message: "District not found", data: null });
      return;
    }
    res.json({ success: true, message: "District retrieved", data: row });
  } catch (err) {
    req.log.error({ err }, "Get district error");
    res.status(500).json({ success: false, message: "Internal server error", data: null });
  }
});

router.post("/v1/locations/districts", requireAuth, async (req, res) => {
  try {
    const user = req.user!;
    if (!canManageLocations(user.roleName)) {
      res.status(403).json({ success: false, message: "Administrative privileges required to create districts", data: null });
      return;
    }
    const ctx = await resolveActiveTenantContext(req);
    const { provinceId, districtName, districtCode, population, areaKm2, description } = req.body as {
      provinceId: string;
      districtName: string;
      districtCode?: string | null;
      population?: number | null;
      areaKm2?: string | null;
      description?: string | null;
    };

    if (!provinceId || !districtName) {
      res.status(400).json({ success: false, message: "provinceId and districtName are required", data: null });
      return;
    }

    const [provRow] = await db
      .select()
      .from(provinces)
      .where(ctx.tenantId ? and(eq(provinces.id, provinceId), eq(provinces.tenantId, ctx.tenantId)) : eq(provinces.id, provinceId))
      .limit(1);
    if (!provRow) {
      res.status(404).json({ success: false, message: "Province not found in active country", data: null });
      return;
    }

    const [row] = await db
      .insert(districts)
      .values({
        provinceId,
        districtName,
        districtCode: districtCode || null,
        population: population ?? null,
        areaKm2: areaKm2 ?? null,
        description: description ?? null,
      })
      .returning();

    res.status(201).json({ success: true, message: "District created", data: row });
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === "23505") {
      res.status(409).json({ success: false, message: "District code already exists", data: null });
      return;
    }
    req.log.error({ err }, "Create district error");
    res.status(500).json({ success: false, message: "Internal server error", data: null });
  }
});

router.patch("/v1/locations/districts/:id", requireAuth, async (req, res) => {
  try {
    const user = req.user!;
    if (!canManageLocations(user.roleName)) {
      res.status(403).json({ success: false, message: "Administrative privileges required to update districts", data: null });
      return;
    }
    const ctx = await resolveActiveTenantContext(req);
    const districtId = String(req.params.id);
    const { districtName, districtCode, population, areaKm2, description, active } = req.body as {
      districtName?: string;
      districtCode?: string | null;
      population?: number | null;
      areaKm2?: string | null;
      description?: string | null;
      active?: boolean;
    };

    const existing = await db
      .select({ id: districts.id })
      .from(districts)
      .innerJoin(provinces, eq(districts.provinceId, provinces.id))
      .where(ctx.tenantId ? and(eq(districts.id, districtId), eq(provinces.tenantId, ctx.tenantId)) : eq(districts.id, districtId))
      .limit(1);
    if (existing.length === 0) {
      res.status(404).json({ success: false, message: "District not found in active country", data: null });
      return;
    }

    const [updated] = await db
      .update(districts)
      .set({
        ...(districtName !== undefined ? { districtName } : {}),
        ...(districtCode !== undefined ? { districtCode: districtCode ?? null } : {}),
        ...(population !== undefined ? { population: population ?? null } : {}),
        ...(areaKm2 !== undefined ? { areaKm2: areaKm2 ?? null } : {}),
        ...(description !== undefined ? { description: description ?? null } : {}),
        ...(active !== undefined ? { active } : {}),
      })
      .where(eq(districts.id, districtId))
      .returning();

    if (!updated) {
      res.status(404).json({ success: false, message: "District not found", data: null });
      return;
    }
    res.json({ success: true, message: "District updated", data: updated });
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === "23505") {
      res.status(409).json({ success: false, message: "District code already exists", data: null });
      return;
    }
    req.log.error({ err }, "Patch district error");
    res.status(500).json({ success: false, message: "Internal server error", data: null });
  }
});

router.delete("/v1/locations/districts/:id", requireAuth, async (req, res) => {
  try {
    const user = req.user!;
    if (!canManageLocations(user.roleName)) {
      res.status(403).json({ success: false, message: "Administrative privileges required to delete districts", data: null });
      return;
    }
    const ctx = await resolveActiveTenantContext(req);
    const districtId = String(req.params.id);

    const existing = await db
      .select({ id: districts.id })
      .from(districts)
      .innerJoin(provinces, eq(districts.provinceId, provinces.id))
      .where(ctx.tenantId ? and(eq(districts.id, districtId), eq(provinces.tenantId, ctx.tenantId)) : eq(districts.id, districtId))
      .limit(1);
    if (existing.length === 0) {
      res.status(404).json({ success: false, message: "District not found in active country", data: null });
      return;
    }

    const linkedAssets = await db.select({ id: assets.id }).from(assets).where(eq(assets.districtId, districtId)).limit(1);
    if (linkedAssets.length > 0) {
      res.status(409).json({ success: false, message: "Cannot delete district: it has assets linked to it. Reassign them first.", data: null });
      return;
    }

    const linkedFacilities = await db.select({ id: facilities.id }).from(facilities).where(eq(facilities.districtId, districtId)).limit(1);
    if (linkedFacilities.length > 0) {
      res.status(409).json({ success: false, message: "Cannot delete district: it has facilities. Delete them first.", data: null });
      return;
    }

    await db.update(userScope).set({ districtId: null }).where(eq(userScope.districtId, districtId));
    await db.delete(districts).where(eq(districts.id, districtId));

    res.json({ success: true, message: "District deleted", data: null });
  } catch (err) {
    req.log.error({ err }, "Delete district error");
    res.status(500).json({ success: false, message: "Internal server error", data: null });
  }
});

// ─── FACILITIES ──────────────────────────────────────────────────────────────

router.get("/v1/locations/facilities", requireAuth, async (req, res) => {
  try {
    const user = req.user!;
    const ctx = await resolveActiveTenantContext(req);
    if (!ctx.tenantId) {
      res.json({ success: true, message: "Facilities retrieved", data: [] });
      return;
    }

    const conditions = [eq(provinces.tenantId, ctx.tenantId)];
    if (user.scopeLevel !== "national") {
      const presenceNames =
        user.scopeLevel === "agency" || user.agencyId
          ? await getAgencyFacilityNameAllowlist(user.agencyId)
          : null;
      if (presenceNames !== null) {
        conditions.push(inArray(facilities.facilityName, presenceNames));
      } else if (user.facilityId) {
        conditions.push(eq(facilities.id, user.facilityId));
      } else if (user.districtId) {
        conditions.push(eq(facilities.districtId, user.districtId));
      } else if (user.scopeLevel !== "agency" && !user.agencyId) {
        const allowedProvinceId = await resolveUserProvinceId(user);
        if (allowedProvinceId) {
          conditions.push(eq(districts.provinceId, allowedProvinceId));
        }
      }
    }
    const rows = await db
      .select({
        id: facilities.id,
        facilityName: facilities.facilityName,
        facilityType: facilities.facilityType,
        address: facilities.address,
        gpsLatitude: facilities.gpsLatitude,
        gpsLongitude: facilities.gpsLongitude,
        districtId: facilities.districtId,
        districtName: districts.districtName,
        provinceId: districts.provinceId,
      })
      .from(facilities)
      .innerJoin(districts, eq(facilities.districtId, districts.id))
      .innerJoin(provinces, eq(districts.provinceId, provinces.id))
      .where(and(...conditions))
      .orderBy(facilities.facilityName);
    res.json({ success: true, message: "Facilities retrieved", data: rows });
  } catch (err) {
    req.log.error({ err }, "Get all facilities error");
    res.status(500).json({ success: false, message: "Internal server error", data: null });
  }
});

router.get("/v1/locations/districts/:id/facilities", requireAuth, async (req, res) => {
  try {
    const user = req.user!;
    const districtId = req.params.id as string;

    if (user.scopeLevel !== "national") {
      if (user.districtId && user.districtId !== districtId) {
        res.status(403).json({ success: false, message: "Access denied: outside your district scope", data: null });
        return;
      }

      const [districtRow] = await db
        .select({ provinceId: districts.provinceId })
        .from(districts)
        .where(eq(districts.id, districtId))
        .limit(1);

      if (districtRow) {
        const allowedProvinceId = await resolveUserProvinceId(user);
        if (allowedProvinceId !== null && districtRow.provinceId !== allowedProvinceId) {
          res.status(403).json({ success: false, message: "Access denied: outside your geographic scope", data: null });
          return;
        }
      }
    }

    const conditions = [eq(facilities.districtId, districtId)];
    if (user.scopeLevel !== "national") {
      const presenceNames =
        user.scopeLevel === "agency" || user.agencyId
          ? await getAgencyFacilityNameAllowlist(user.agencyId)
          : null;
      if (presenceNames !== null) {
        conditions.push(inArray(facilities.facilityName, presenceNames));
      } else if (user.facilityId) {
        conditions.push(eq(facilities.id, user.facilityId));
      }
    }

    const rows = await db
      .select({
        id: facilities.id,
        districtId: facilities.districtId,
        facilityName: facilities.facilityName,
        facilityType: facilities.facilityType,
        address: facilities.address,
        description: facilities.description,
        contactPhone: facilities.contactPhone,
        contactEmail: facilities.contactEmail,
        capacity: facilities.capacity,
        gpsLatitude: facilities.gpsLatitude,
        gpsLongitude: facilities.gpsLongitude,
        active: facilities.active,
        assetCount: sql<number>`count(distinct ${assets.id})::int`,
      })
      .from(facilities)
      .leftJoin(assets, eq(assets.facilityId, facilities.id))
      .where(and(...conditions))
      .groupBy(facilities.id)
      .orderBy(facilities.facilityName);

    res.json({ success: true, message: "Facilities retrieved", data: rows });
  } catch (err) {
    req.log.error({ err }, "Get facilities error");
    res.status(500).json({ success: false, message: "Internal server error", data: null });
  }
});

router.get("/v1/locations/facilities/:id", requireAuth, async (req, res) => {
  try {
    const user = req.user!;
    const facilityId = req.params.id as string;

    if (user.scopeLevel !== "national" && user.facilityId && user.facilityId !== facilityId) {
      res.status(403).json({ success: false, message: "Access denied: outside your facility scope", data: null });
      return;
    }

    const [row] = await db
      .select()
      .from(facilities)
      .where(eq(facilities.id, facilityId))
      .limit(1);

    if (!row) {
      res.status(404).json({ success: false, message: "Facility not found", data: null });
      return;
    }

    if (user.scopeLevel !== "national") {
      const [districtRow] = await db
        .select({ provinceId: districts.provinceId })
        .from(districts)
        .where(eq(districts.id, row.districtId))
        .limit(1);

      if (districtRow) {
        const allowedProvinceId = await resolveUserProvinceId(user);
        if (allowedProvinceId !== null && districtRow.provinceId !== allowedProvinceId) {
          res.status(403).json({ success: false, message: "Access denied: outside your geographic scope", data: null });
          return;
        }
      }

      if (user.districtId && row.districtId !== user.districtId) {
        res.status(403).json({ success: false, message: "Access denied: outside your district scope", data: null });
        return;
      }
    }

    res.json({ success: true, message: "Facility retrieved", data: row });
  } catch (err) {
    req.log.error({ err }, "Get facility error");
    res.status(500).json({ success: false, message: "Internal server error", data: null });
  }
});

router.post("/v1/locations/facilities", requireAuth, async (req, res) => {
  try {
    const user = req.user!;
    if (!canManageLocations(user.roleName)) {
      res.status(403).json({ success: false, message: "Administrative privileges required to create facilities", data: null });
      return;
    }
    const ctx = await resolveActiveTenantContext(req);
    const {
      districtId, facilityName, facilityType, address,
      description, contactPhone, contactEmail, capacity,
      gpsLatitude, gpsLongitude,
    } = req.body as {
      districtId: string;
      facilityName: string;
      facilityType?: string | null;
      address?: string | null;
      description?: string | null;
      contactPhone?: string | null;
      contactEmail?: string | null;
      capacity?: number | null;
      gpsLatitude?: string | null;
      gpsLongitude?: string | null;
    };

    if (!districtId || !facilityName) {
      res.status(400).json({ success: false, message: "districtId and facilityName are required", data: null });
      return;
    }

    const [districtRow] = await db
      .select({ id: districts.id })
      .from(districts)
      .innerJoin(provinces, eq(districts.provinceId, provinces.id))
      .where(ctx.tenantId ? and(eq(districts.id, districtId), eq(provinces.tenantId, ctx.tenantId)) : eq(districts.id, districtId))
      .limit(1);
    if (!districtRow) {
      res.status(404).json({ success: false, message: "District not found in active country", data: null });
      return;
    }

    const [row] = await db
      .insert(facilities)
      .values({
        districtId,
        facilityName,
        facilityType: facilityType ?? null,
        address: address ?? null,
        description: description ?? null,
        contactPhone: contactPhone ?? null,
        contactEmail: contactEmail ?? null,
        capacity: capacity ?? null,
        gpsLatitude: gpsLatitude ?? null,
        gpsLongitude: gpsLongitude ?? null,
      })
      .returning();

    res.status(201).json({ success: true, message: "Facility created", data: row });
  } catch (err) {
    req.log.error({ err }, "Create facility error");
    res.status(500).json({ success: false, message: "Internal server error", data: null });
  }
});

router.patch("/v1/locations/facilities/:id", requireAuth, async (req, res) => {
  try {
    const user = req.user!;
    if (!canManageLocations(user.roleName)) {
      res.status(403).json({ success: false, message: "Administrative privileges required to update facilities", data: null });
      return;
    }
    const ctx = await resolveActiveTenantContext(req);
    const facilityId = String(req.params.id);
    const {
      facilityName, facilityType, address, description,
      contactPhone, contactEmail, capacity, gpsLatitude, gpsLongitude, active,
    } = req.body as {
      facilityName?: string;
      facilityType?: string | null;
      address?: string | null;
      description?: string | null;
      contactPhone?: string | null;
      contactEmail?: string | null;
      capacity?: number | null;
      gpsLatitude?: string | null;
      gpsLongitude?: string | null;
      active?: boolean;
    };

    const existing = await db
      .select({ id: facilities.id })
      .from(facilities)
      .innerJoin(districts, eq(facilities.districtId, districts.id))
      .innerJoin(provinces, eq(districts.provinceId, provinces.id))
      .where(ctx.tenantId ? and(eq(facilities.id, facilityId), eq(provinces.tenantId, ctx.tenantId)) : eq(facilities.id, facilityId))
      .limit(1);
    if (existing.length === 0) {
      res.status(404).json({ success: false, message: "Facility not found in active country", data: null });
      return;
    }

    const [updated] = await db
      .update(facilities)
      .set({
        ...(facilityName !== undefined ? { facilityName } : {}),
        ...(facilityType !== undefined ? { facilityType: facilityType ?? null } : {}),
        ...(address !== undefined ? { address: address ?? null } : {}),
        ...(description !== undefined ? { description: description ?? null } : {}),
        ...(contactPhone !== undefined ? { contactPhone: contactPhone ?? null } : {}),
        ...(contactEmail !== undefined ? { contactEmail: contactEmail ?? null } : {}),
        ...(capacity !== undefined ? { capacity: capacity ?? null } : {}),
        ...(gpsLatitude !== undefined ? { gpsLatitude: gpsLatitude ?? null } : {}),
        ...(gpsLongitude !== undefined ? { gpsLongitude: gpsLongitude ?? null } : {}),
        ...(active !== undefined ? { active } : {}),
      })
      .where(eq(facilities.id, facilityId))
      .returning();

    if (!updated) {
      res.status(404).json({ success: false, message: "Facility not found", data: null });
      return;
    }
    res.json({ success: true, message: "Facility updated", data: updated });
  } catch (err) {
    req.log.error({ err }, "Patch facility error");
    res.status(500).json({ success: false, message: "Internal server error", data: null });
  }
});

router.delete("/v1/locations/facilities/:id", requireAuth, async (req, res) => {
  try {
    const user = req.user!;
    if (!canManageLocations(user.roleName)) {
      res.status(403).json({ success: false, message: "Administrative privileges required to delete facilities", data: null });
      return;
    }
    const ctx = await resolveActiveTenantContext(req);
    const facilityId = String(req.params.id);

    const existing = await db
      .select({ id: facilities.id })
      .from(facilities)
      .innerJoin(districts, eq(facilities.districtId, districts.id))
      .innerJoin(provinces, eq(districts.provinceId, provinces.id))
      .where(ctx.tenantId ? and(eq(facilities.id, facilityId), eq(provinces.tenantId, ctx.tenantId)) : eq(facilities.id, facilityId))
      .limit(1);
    if (existing.length === 0) {
      res.status(404).json({ success: false, message: "Facility not found in active country", data: null });
      return;
    }

    await db.update(assets).set({ facilityId: null }).where(eq(assets.facilityId, facilityId));
    await db.update(assetTransfers).set({ fromFacilityId: null }).where(eq(assetTransfers.fromFacilityId, facilityId));
    await db.update(assetTransfers).set({ toFacilityId: null }).where(eq(assetTransfers.toFacilityId, facilityId));
    await db.update(userScope).set({ facilityId: null }).where(eq(userScope.facilityId, facilityId));

    await db.delete(facilities).where(eq(facilities.id, facilityId));
    res.json({ success: true, message: "Facility deleted", data: null });
  } catch (err) {
    req.log.error({ err }, "Delete facility error");
    res.status(500).json({ success: false, message: "Internal server error", data: null });
  }
});

// ─── HELPER ──────────────────────────────────────────────────────────────────

async function resolveUserProvinceId(user: { provinceId: string | null; districtId: string | null; facilityId: string | null }): Promise<string | null> {
  if (user.provinceId) return user.provinceId;

  if (user.districtId) {
    const [district] = await db
      .select({ provinceId: districts.provinceId })
      .from(districts)
      .where(eq(districts.id, user.districtId))
      .limit(1);
    return district?.provinceId ?? null;
  }

  if (user.facilityId) {
    const [facility] = await db
      .select({ districtId: facilities.districtId })
      .from(facilities)
      .where(eq(facilities.id, user.facilityId))
      .limit(1);
    if (facility) {
      const [district] = await db
        .select({ provinceId: districts.provinceId })
        .from(districts)
        .where(eq(districts.id, facility.districtId))
        .limit(1);
      return district?.provinceId ?? null;
    }
  }

  return null;
}

router.post("/v1/locations/facilities/bulk", requireAuth, async (req, res) => {
  const user = req.user!;
  if (!canManageLocations(user.roleName)) {
    res.status(403).json({ success: false, message: "Administrative privileges required to import facilities", data: null });
    return;
  }

  const ctx = await resolveActiveTenantContext(req);
  if (!ctx.tenantId) {
    res.status(400).json({ success: false, message: "No active country/tenant configured", data: null });
    return;
  }

  const items = req.body?.items;
  if (!Array.isArray(items) || items.length === 0) {
    res.status(400).json({ success: false, message: "items must be a non-empty array", data: null });
    return;
  }

  // Strictly pre-load ONLY the active country/tenant's provinces and districts (zero cross-country leak)
  const allProvs = await db.select().from(provinces).where(eq(provinces.tenantId, ctx.tenantId));
  const provByName = new Map(allProvs.map(p => [p.provinceName.trim().toLowerCase(), p]));
  const provByCode = new Map(allProvs.map(p => [p.provinceCode.trim().toUpperCase(), p]));

  const provIds = allProvs.map((p) => p.id);
  const allDists = provIds.length > 0
    ? await db.select().from(districts).where(inArray(districts.provinceId, provIds))
    : [];
  const distByName = new Map(allDists.map(d => [d.districtName.trim().toLowerCase(), d]));

  let createdCount = 0;
  let updatedCount = 0;
  const errors: { row: number; name?: string; error: string }[] = [];

  for (let idx = 0; idx < items.length; idx++) {
    const raw = items[idx];
    const rowNum = idx + 1;
    const facName = String(raw.facility_name || raw.name || raw.facilityName || "").trim();
    if (!facName) {
      errors.push({ row: rowNum, error: "facility_name is required" });
      continue;
    }

    // Resolve province
    let provinceId: string | null = null;
    const provInput = String(raw.province_name || raw.province || raw.provinceName || raw.province_code || "").trim();
    if (provInput) {
      if (provByName.has(provInput.toLowerCase())) {
        provinceId = provByName.get(provInput.toLowerCase())!.id;
      } else if (provByCode.has(provInput.toUpperCase())) {
        provinceId = provByCode.get(provInput.toUpperCase())!.id;
      }
    }
    if (!provinceId && allProvs.length > 0) {
      provinceId = allProvs[0].id;
    }

    // Resolve district
    let districtId: string | null = null;
    const distInput = String(raw.district_name || raw.district || raw.districtName || "").trim();
    if (distInput && distByName.has(distInput.toLowerCase())) {
      districtId = distByName.get(distInput.toLowerCase())!.id;
    } else if (distInput && provinceId) {
      // Create new district if it doesn't exist
      try {
        const [newDist] = await db.insert(districts).values({
          provinceId,
          districtName: distInput,
          districtCode: distInput.slice(0, 3).toUpperCase() + "-" + Math.floor(100 + Math.random() * 899),
        }).returning();
        districtId = newDist.id;
        distByName.set(distInput.toLowerCase(), newDist);
      } catch {
        // fallback
      }
    }

    if (!districtId) {
      // Fallback to first district of province or any district
      const provDist = allDists.find(d => d.provinceId === provinceId) || allDists[0];
      if (provDist) {
        districtId = provDist.id;
      }
    }

    if (!districtId) {
      errors.push({ row: rowNum, name: facName, error: "Unable to associate facility with a district" });
      continue;
    }

    const facilityType = raw.facility_type || raw.facilityType || "Site / Office";
    const address = raw.address ? String(raw.address).trim() : null;
    const description = raw.description ? String(raw.description).trim() : null;
    const contactPhone = raw.contact_phone || raw.contactPhone || null;
    const contactEmail = raw.contact_email || raw.contactEmail || null;
    const capacity = raw.capacity != null ? Number(raw.capacity) : null;
    const gpsLat = raw.gps_latitude || raw.gpsLatitude || null;
    const gpsLng = raw.gps_longitude || raw.gpsLongitude || null;

    try {
      const [existing] = await db
        .select({ id: facilities.id })
        .from(facilities)
        .where(and(eq(facilities.districtId, districtId), eq(facilities.facilityName, facName)))
        .limit(1);

      if (existing) {
        await db.update(facilities).set({
          facilityType,
          ...(address ? { address } : {}),
          ...(description ? { description } : {}),
          ...(contactPhone ? { contactPhone } : {}),
          ...(contactEmail ? { contactEmail } : {}),
          ...(capacity != null ? { capacity } : {}),
          ...(gpsLat ? { gpsLatitude: String(gpsLat) } : {}),
          ...(gpsLng ? { gpsLongitude: String(gpsLng) } : {}),
        }).where(eq(facilities.id, existing.id));
        updatedCount++;
      } else {
        await db.insert(facilities).values({
          districtId,
          facilityName: facName,
          facilityType,
          address,
          description,
          contactPhone,
          contactEmail,
          capacity,
          gpsLatitude: gpsLat ? String(gpsLat) : null,
          gpsLongitude: gpsLng ? String(gpsLng) : null,
        });
        createdCount++;
      }
    } catch (facErr: any) {
      errors.push({ row: rowNum, name: facName, error: facErr.message || "Failed to save facility" });
    }
  }

  res.json({
    success: true,
    message: `Batch facility import completed: ${createdCount} created, ${updatedCount} updated${errors.length > 0 ? `, ${errors.length} errors` : ""}`,
    data: {
      total: items.length,
      created: createdCount,
      updated: updatedCount,
      failed: errors.length,
      errors,
    },
  });
});

// Bulk upload Regions + Provinces + Districts (+ optional Facilities) strictly scoped to active country/tenant
router.post("/v1/locations/hierarchy/bulk", requireAuth, async (req, res) => {
  if (!canManageLocations(req.user?.roleName)) {
    res.status(403).json({ success: false, message: "Administrative privileges required to import geographic hierarchy", data: null });
    return;
  }

  const ctx = await resolveActiveTenantContext(req);
  if (!ctx.tenantId) {
    res.status(400).json({ success: false, message: "No active country/tenant configured", data: null });
    return;
  }

  const items = req.body?.items;
  if (!Array.isArray(items) || items.length === 0) {
    res.status(400).json({ success: false, message: "items must be a non-empty array", data: null });
    return;
  }

  const existingProvs = await db.select().from(provinces).where(eq(provinces.tenantId, ctx.tenantId));
  const provByName = new Map(existingProvs.map((p) => [p.provinceName.trim().toLowerCase(), p]));
  const provByCode = new Map(existingProvs.map((p) => [p.provinceCode.trim().toUpperCase(), p]));

  const provIds = existingProvs.map((p) => p.id);
  const existingDists = provIds.length > 0
    ? await db.select().from(districts).where(inArray(districts.provinceId, provIds))
    : [];
  const distByKey = new Map(existingDists.map((d) => [`${d.provinceId}:${d.districtName.trim().toLowerCase()}`, d]));

  let provincesCreated = 0;
  let districtsCreated = 0;
  let facilitiesCreated = 0;
  const errors: { row: number; error: string }[] = [];
  const prefix = ctx.countryCode ? `${ctx.countryCode}-` : "";

  for (let i = 0; i < items.length; i++) {
    const raw = items[i] ?? {};
    const rowNum = i + 1;
    const region = String(raw.region || raw.region_name || "").trim() || null;
    const provName = String(raw.province_name || raw.province || raw.level1 || raw.state || raw.county || "").trim();
    const provCodeInput = String(raw.province_code || raw.code || "").trim();
    const capitalCity = String(raw.capital_city || raw.capital || "").trim() || null;
    const distName = String(raw.district_name || raw.district || raw.level2 || raw.sub_county || "").trim();
    const distCodeInput = String(raw.district_code || "").trim();
    const facName = String(raw.facility_name || raw.facility || raw.level3 || "").trim();
    const facType = String(raw.facility_type || "").trim() || "Office / Facility";

    if (!provName) {
      errors.push({ row: rowNum, error: "province_name (Level 1) is required" });
      continue;
    }

    try {
      let prov = provByName.get(provName.toLowerCase());
      if (!prov && provCodeInput) {
        prov = provByCode.get(provCodeInput.toUpperCase()) || provByCode.get(`${prefix}${provCodeInput.toUpperCase()}`);
      }

      if (!prov) {
        const cleanCodeBase = (provCodeInput || provName.slice(0, 6)).toUpperCase().replace(/[^A-Z0-9-]/g, "");
        let candidateCode = cleanCodeBase.startsWith(prefix) ? cleanCodeBase : `${prefix}${cleanCodeBase}`;
        const [clash] = await db.select({ id: provinces.id }).from(provinces).where(eq(provinces.provinceCode, candidateCode)).limit(1);
        if (clash) candidateCode = `${candidateCode}-${Math.floor(100 + Math.random() * 899)}`;

        const [createdProv] = await db
          .insert(provinces)
          .values({
            tenantId: ctx.tenantId,
            provinceName: provName,
            provinceCode: candidateCode,
            region,
            capitalCity,
            active: true,
          })
          .returning();
        prov = createdProv;
        provincesCreated++;
        provByName.set(provName.toLowerCase(), createdProv);
        provByCode.set(createdProv.provinceCode.toUpperCase(), createdProv);
      }

      let dist = distName ? distByKey.get(`${prov.id}:${distName.toLowerCase()}`) : undefined;
      if (distName && !dist) {
        const cleanDistBase = (distCodeInput || distName.slice(0, 5)).toUpperCase().replace(/[^A-Z0-9-]/g, "");
        let candidateDistCode = `${prov.provinceCode}-${cleanDistBase}`;
        const [dClash] = await db.select({ id: districts.id }).from(districts).where(eq(districts.districtCode, candidateDistCode)).limit(1);
        if (dClash) candidateDistCode = `${candidateDistCode}-${Math.floor(100 + Math.random() * 899)}`;

        const [createdDist] = await db
          .insert(districts)
          .values({
            provinceId: prov.id,
            districtName: distName,
            districtCode: candidateDistCode,
            active: true,
          })
          .returning();
        dist = createdDist;
        districtsCreated++;
        distByKey.set(`${prov.id}:${distName.toLowerCase()}`, createdDist);
      }

      if (facName && dist) {
        const [existingFac] = await db
          .select({ id: facilities.id })
          .from(facilities)
          .where(and(eq(facilities.districtId, dist.id), eq(facilities.facilityName, facName)))
          .limit(1);
        if (!existingFac) {
          await db.insert(facilities).values({
            districtId: dist.id,
            facilityName: facName,
            facilityType: facType,
            active: true,
          });
          facilitiesCreated++;
        }
      }
    } catch (rowErr: unknown) {
      errors.push({ row: rowNum, error: rowErr instanceof Error ? rowErr.message : "Failed to import row" });
    }
  }

  res.json({
    success: true,
    message: `Hierarchy import complete: ${provincesCreated} province(s), ${districtsCreated} district(s), ${facilitiesCreated} facility/facilities added${errors.length ? ` (${errors.length} error(s))` : ""}.`,
    data: {
      total: items.length,
      provincesCreated,
      districtsCreated,
      facilitiesCreated,
      failed: errors.length,
      errors,
    },
  });
});

export default router;
