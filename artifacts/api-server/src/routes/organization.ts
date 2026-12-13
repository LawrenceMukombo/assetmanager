import { Router } from "express";
import { eq, desc, sql, ilike, or, and } from "drizzle-orm";
import {
  db,
  organizationSettings,
  DEFAULT_ENABLED_MODULES,
  agencies,
  tenants,
  assets,
  userScope,
  stockItems,
} from "@workspace/db";
import { requireAuth } from "../lib/auth";
import { checkLicenseQuota } from "../lib/licensing";

const router = Router();

const DEFAULT_SETTINGS = {
  id: "default",
  agencyId: null as string | null,
  organizationName: "Asset Manager",
  shortCode: "AM",
  organizationType: "enterprise",
  tagline: "Enterprise Asset & Inventory Management",
  systemTitle: "Asset Management System",
  logoUrl: null as string | null,
  faviconUrl: null as string | null,
  primaryColor: "#0F4C81",
  accentColor: "#3B82F6",
  currencyCode: "USD",
  currencySymbol: "$",
  hierarchyPreset: "corporate",
  level1Label: "Division",
  level1Plural: "Divisions",
  level2Label: "Department",
  level2Plural: "Departments",
  level3Label: "Site / Room",
  level3Plural: "Sites / Rooms",
  countryCode: "GLOBAL",
  countryName: "International",
  defaultLatitude: null as string | null,
  defaultLongitude: null as string | null,
  defaultZoom: "6",
  contactEmail: null as string | null,
  supportEmail: null as string | null,
  contactPhone: null as string | null,
  websiteUrl: null as string | null,
  address: null as string | null,
  registrationNumber: null as string | null,
  footerText: null as string | null,
  timezone: "UTC",
  dateFormat: "YYYY-MM-DD",
  fiscalYearStartMonth: "1",
  assetTagPrefix: "AST",
  defaultDepreciationMethod: "straight_line",
  warrantyAlertDays: "30",
  publicQrEnabled: true,
  enabledModules: DEFAULT_ENABLED_MODULES,
  active: true,
};

let hasEnsuredTable = false;
async function ensureOrganizationSettingsTable() {
  if (hasEnsuredTable) return;
  try {
    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS organization_settings (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id uuid REFERENCES tenants(id),
        agency_id uuid REFERENCES agencies(id),
        organization_name varchar(255) NOT NULL DEFAULT 'Asset Manager',
        short_code varchar(50) NOT NULL DEFAULT 'AM',
        organization_type varchar(100) NOT NULL DEFAULT 'enterprise',
        tagline text DEFAULT 'Enterprise Asset & Inventory Management',
        system_title varchar(255) DEFAULT 'Asset Management System',
        logo_url text,
        favicon_url text,
        primary_color varchar(30) DEFAULT '#0F4C81',
        accent_color varchar(30) DEFAULT '#3B82F6',
        currency_code varchar(10) DEFAULT 'USD',
        currency_symbol varchar(10) DEFAULT '$',
        hierarchy_preset varchar(50) DEFAULT 'corporate',
        level1_label varchar(100) DEFAULT 'Division',
        level1_plural varchar(100) DEFAULT 'Divisions',
        level2_label varchar(100) DEFAULT 'Department',
        level2_plural varchar(100) DEFAULT 'Departments',
        level3_label varchar(100) DEFAULT 'Site / Room',
        level3_plural varchar(100) DEFAULT 'Sites / Rooms',
        country_code varchar(50) DEFAULT 'GLOBAL',
        country_name varchar(255) DEFAULT 'International',
        default_latitude varchar(50),
        default_longitude varchar(50),
        default_zoom varchar(10) DEFAULT '6',
        active boolean NOT NULL DEFAULT true,
        created_at timestamp NOT NULL DEFAULT now(),
        updated_at timestamp NOT NULL DEFAULT now()
      );
    `);
    // Additive, non-destructive column migrations for existing databases
    await db.execute(sql`ALTER TABLE organization_settings ADD COLUMN IF NOT EXISTS country_code varchar(50) DEFAULT 'GLOBAL';`);
    await db.execute(sql`ALTER TABLE organization_settings ADD COLUMN IF NOT EXISTS country_name varchar(255) DEFAULT 'International';`);
    await db.execute(sql`ALTER TABLE organization_settings ADD COLUMN IF NOT EXISTS default_latitude varchar(50);`);
    await db.execute(sql`ALTER TABLE organization_settings ADD COLUMN IF NOT EXISTS default_longitude varchar(50);`);
    await db.execute(sql`ALTER TABLE organization_settings ADD COLUMN IF NOT EXISTS default_zoom varchar(10) DEFAULT '6';`);
    await db.execute(sql`ALTER TABLE organization_settings ADD COLUMN IF NOT EXISTS contact_email varchar(255);`);
    await db.execute(sql`ALTER TABLE organization_settings ADD COLUMN IF NOT EXISTS support_email varchar(255);`);
    await db.execute(sql`ALTER TABLE organization_settings ADD COLUMN IF NOT EXISTS contact_phone varchar(100);`);
    await db.execute(sql`ALTER TABLE organization_settings ADD COLUMN IF NOT EXISTS website_url varchar(255);`);
    await db.execute(sql`ALTER TABLE organization_settings ADD COLUMN IF NOT EXISTS address text;`);
    await db.execute(sql`ALTER TABLE organization_settings ADD COLUMN IF NOT EXISTS registration_number varchar(120);`);
    await db.execute(sql`ALTER TABLE organization_settings ADD COLUMN IF NOT EXISTS footer_text varchar(255);`);
    await db.execute(sql`ALTER TABLE organization_settings ADD COLUMN IF NOT EXISTS timezone varchar(100) DEFAULT 'UTC';`);
    await db.execute(sql`ALTER TABLE organization_settings ADD COLUMN IF NOT EXISTS date_format varchar(30) DEFAULT 'YYYY-MM-DD';`);
    await db.execute(sql`ALTER TABLE organization_settings ADD COLUMN IF NOT EXISTS fiscal_year_start_month varchar(10) DEFAULT '1';`);
    await db.execute(sql`ALTER TABLE organization_settings ADD COLUMN IF NOT EXISTS asset_tag_prefix varchar(30) DEFAULT 'AST';`);
    await db.execute(sql`ALTER TABLE organization_settings ADD COLUMN IF NOT EXISTS default_depreciation_method varchar(50) DEFAULT 'straight_line';`);
    await db.execute(sql`ALTER TABLE organization_settings ADD COLUMN IF NOT EXISTS warranty_alert_days varchar(10) DEFAULT '30';`);
    await db.execute(sql`ALTER TABLE organization_settings ADD COLUMN IF NOT EXISTS public_qr_enabled boolean NOT NULL DEFAULT true;`);
    await db.execute(sql`ALTER TABLE organization_settings ADD COLUMN IF NOT EXISTS enabled_modules jsonb DEFAULT '{"assets":true,"stock":true,"maintenance":true,"audit":true,"purchaseRequests":true,"gis":true,"reports":true,"publicQr":true}'::jsonb;`);
    hasEnsuredTable = true;
  } catch {
    // Non-fatal if table already exists
  }
}

async function getOrInitSettings(agencyId?: string | null) {
  await ensureOrganizationSettingsTable();
  if (agencyId) {
    const [agencyRow] = await db
      .select()
      .from(organizationSettings)
      .where(eq(organizationSettings.agencyId, agencyId))
      .orderBy(desc(organizationSettings.updatedAt))
      .limit(1);

    if (agencyRow) {
      return agencyRow;
    }

    // Check if the agency exists to initialize its settings
    const [ag] = await db
      .select()
      .from(agencies)
      .where(eq(agencies.id, agencyId))
      .limit(1);

    if (ag) {
      const [createdForAgency] = await db
        .insert(organizationSettings)
        .values({
          agencyId: ag.id,
          tenantId: ag.tenantId,
          organizationName: ag.agencyName,
          shortCode: ag.agencyCode,
          organizationType: ag.agencyType || "enterprise",
          tagline: ag.description || DEFAULT_SETTINGS.tagline,
          systemTitle: `${ag.agencyName} Asset Management`,
          logoUrl: ag.logoUrl,
          primaryColor: ag.themeAccentColor || DEFAULT_SETTINGS.primaryColor,
          accentColor: DEFAULT_SETTINGS.accentColor,
          currencyCode: DEFAULT_SETTINGS.currencyCode,
          currencySymbol: DEFAULT_SETTINGS.currencySymbol,
          hierarchyPreset: DEFAULT_SETTINGS.hierarchyPreset,
          level1Label: DEFAULT_SETTINGS.level1Label,
          level1Plural: DEFAULT_SETTINGS.level1Plural,
          level2Label: DEFAULT_SETTINGS.level2Label,
          level2Plural: DEFAULT_SETTINGS.level2Plural,
          level3Label: DEFAULT_SETTINGS.level3Label,
          level3Plural: DEFAULT_SETTINGS.level3Plural,
          active: ag.active,
        })
        .returning();

      if (createdForAgency) return createdForAgency;
    }
  }

  // Fallback to global/default settings
  const [existing] = await db
    .select()
    .from(organizationSettings)
    .where(sql`${organizationSettings.agencyId} IS NULL`)
    .orderBy(desc(organizationSettings.updatedAt))
    .limit(1);

  if (existing) {
    // If the legacy single-tenant row was hardcoded to ICSA, safely associate it
    // with the PNGICA agency so ICSA retains its custom identity, while the
    // global root level cleanly represents Enterprise HQ / Multi-Organization.
    if (existing.organizationName === "ICSA" || existing.shortCode === "ICSA") {
      const [icaAg] = await db
        .select()
        .from(agencies)
        .where(eq(agencies.agencyCode, "PNGICA"))
        .limit(1);

      if (icaAg) {
        await db
          .update(organizationSettings)
          .set({ agencyId: icaAg.id, updatedAt: new Date() })
          .where(eq(organizationSettings.id, existing.id));

        return {
          ...DEFAULT_SETTINGS,
          organizationName: "Enterprise HQ",
          shortCode: "E-HQ",
          systemTitle: "Asset Management System",
        };
      }
    }
    return existing;
  }

  // Any latest existing row if no null agency row
  const [anyExisting] = await db
    .select()
    .from(organizationSettings)
    .orderBy(desc(organizationSettings.updatedAt))
    .limit(1);

  if (anyExisting) {
    return anyExisting;
  }

  // Insert default initial global row
  const [created] = await db
    .insert(organizationSettings)
    .values({
      organizationName: DEFAULT_SETTINGS.organizationName,
      shortCode: DEFAULT_SETTINGS.shortCode,
      organizationType: DEFAULT_SETTINGS.organizationType,
      tagline: DEFAULT_SETTINGS.tagline,
      systemTitle: DEFAULT_SETTINGS.systemTitle,
      logoUrl: DEFAULT_SETTINGS.logoUrl,
      faviconUrl: DEFAULT_SETTINGS.faviconUrl,
      primaryColor: DEFAULT_SETTINGS.primaryColor,
      accentColor: DEFAULT_SETTINGS.accentColor,
      currencyCode: DEFAULT_SETTINGS.currencyCode,
      currencySymbol: DEFAULT_SETTINGS.currencySymbol,
      hierarchyPreset: DEFAULT_SETTINGS.hierarchyPreset,
      level1Label: DEFAULT_SETTINGS.level1Label,
      level1Plural: DEFAULT_SETTINGS.level1Plural,
      level2Label: DEFAULT_SETTINGS.level2Label,
      level2Plural: DEFAULT_SETTINGS.level2Plural,
      level3Label: DEFAULT_SETTINGS.level3Label,
      level3Plural: DEFAULT_SETTINGS.level3Plural,
      active: true,
    })
    .returning();

  return created ?? DEFAULT_SETTINGS;
}

// Public endpoint for unauthenticated visitors (login page, favicon, theme, branding)
router.get("/v1/public/organization", async (req, res) => {
  try {
    let agencyId = typeof req.query.agencyId === "string" ? req.query.agencyId : null;
    const code = typeof req.query.code === "string" ? req.query.code.trim().toUpperCase() : null;

    if (!agencyId && code) {
      const [foundAgency] = await db
        .select({ id: agencies.id })
        .from(agencies)
        .where(eq(agencies.agencyCode, code))
        .limit(1);
      if (foundAgency) agencyId = foundAgency.id;
    }

    const settings = await getOrInitSettings(agencyId);
    res.json({
      success: true,
      message: "Public organization settings retrieved",
      data: {
        agencyId: settings.agencyId ?? null,
        organizationName: settings.organizationName,
        shortCode: settings.shortCode,
        organizationType: settings.organizationType,
        tagline: settings.tagline,
        systemTitle: settings.systemTitle,
        logoUrl: settings.logoUrl,
        faviconUrl: settings.faviconUrl,
        primaryColor: settings.primaryColor,
        accentColor: settings.accentColor,
        currencyCode: settings.currencyCode,
        currencySymbol: settings.currencySymbol,
        hierarchyPreset: settings.hierarchyPreset,
        level1Label: settings.level1Label,
        level1Plural: settings.level1Plural,
        level2Label: settings.level2Label,
        level2Plural: settings.level2Plural,
        level3Label: settings.level3Label,
        level3Plural: settings.level3Plural,
        countryCode: settings.countryCode ?? DEFAULT_SETTINGS.countryCode,
        countryName: settings.countryName ?? DEFAULT_SETTINGS.countryName,
        defaultLatitude: settings.defaultLatitude ?? null,
        defaultLongitude: settings.defaultLongitude ?? null,
        defaultZoom: settings.defaultZoom ?? DEFAULT_SETTINGS.defaultZoom,
        contactEmail: settings.contactEmail ?? null,
        supportEmail: settings.supportEmail ?? null,
        contactPhone: settings.contactPhone ?? null,
        websiteUrl: settings.websiteUrl ?? null,
        address: settings.address ?? null,
        registrationNumber: settings.registrationNumber ?? null,
        footerText: settings.footerText ?? null,
        timezone: settings.timezone ?? DEFAULT_SETTINGS.timezone,
        dateFormat: settings.dateFormat ?? DEFAULT_SETTINGS.dateFormat,
        fiscalYearStartMonth: settings.fiscalYearStartMonth ?? DEFAULT_SETTINGS.fiscalYearStartMonth,
        assetTagPrefix: settings.assetTagPrefix ?? DEFAULT_SETTINGS.assetTagPrefix,
        defaultDepreciationMethod: settings.defaultDepreciationMethod ?? DEFAULT_SETTINGS.defaultDepreciationMethod,
        warrantyAlertDays: settings.warrantyAlertDays ?? DEFAULT_SETTINGS.warrantyAlertDays,
        publicQrEnabled: settings.publicQrEnabled ?? true,
        enabledModules: settings.enabledModules ?? DEFAULT_ENABLED_MODULES,
      },
    });
  } catch (err) {
    req.log.error({ err }, "Get public organization settings error");
    res.status(500).json({ success: false, message: "Internal server error", data: DEFAULT_SETTINGS });
  }
});

// Authenticated endpoint for full organization profile
router.get("/v1/organization", requireAuth, async (req, res) => {
  try {
    const requestedAgencyId =
      typeof req.query.agencyId === "string"
        ? req.query.agencyId
        : (req.headers["x-active-agency-id"] as string | undefined) ||
          req.user?.agencyId ||
          null;

    const settings = await getOrInitSettings(requestedAgencyId);
    res.json({
      success: true,
      message: "Organization settings retrieved",
      data: settings,
    });
  } catch (err) {
    req.log.error({ err }, "Get organization settings error");
    res.status(500).json({ success: false, message: "Internal server error", data: null });
  }
});

// Update organization profile & hierarchy configuration
router.patch("/v1/organization", requireAuth, async (req, res) => {
  if (!req.user) return;
  const isSuperAdmin = req.user.roleName === "Super Admin";
  const isAgencyAdmin = req.user.roleName === "Agency Admin";
  if (!isSuperAdmin && !isAgencyAdmin) {
    res.status(403).json({ success: false, message: "Super Admin or Agency Admin role required to modify organization settings", data: null });
    return;
  }

  const {
    agencyId: targetAgencyId,
    organizationName,
    shortCode,
    organizationType,
    tagline,
    systemTitle,
    logoUrl,
    faviconUrl,
    primaryColor,
    accentColor,
    currencyCode,
    currencySymbol,
    hierarchyPreset,
    level1Label,
    level1Plural,
    level2Label,
    level2Plural,
    level3Label,
    level3Plural,
    countryCode,
    countryName,
    defaultLatitude,
    defaultLongitude,
    defaultZoom,
    contactEmail,
    supportEmail,
    contactPhone,
    websiteUrl,
    address,
    registrationNumber,
    footerText,
    timezone,
    dateFormat,
    fiscalYearStartMonth,
    assetTagPrefix,
    defaultDepreciationMethod,
    warrantyAlertDays,
    publicQrEnabled,
    enabledModules,
  } = req.body ?? {};

  // Restrict Agency Admin to their own agency
  if (!isSuperAdmin && !req.user.agencyId) {
    res.status(403).json({ success: false, message: "No agency assigned to your account", data: null });
    return;
  }
  const effectiveAgencyId = isSuperAdmin
    ? (targetAgencyId || req.user.agencyId || null)
    : req.user.agencyId;

  const current = await getOrInitSettings(effectiveAgencyId);
  const updates: Record<string, unknown> = {
    updatedAt: new Date(),
  };

  if (typeof organizationName === "string" && organizationName.trim()) {
    updates.organizationName = organizationName.trim();
  }
  if (typeof shortCode === "string" && shortCode.trim()) {
    updates.shortCode = shortCode.trim().toUpperCase();
  }
  if (typeof organizationType === "string" && organizationType.trim()) {
    updates.organizationType = organizationType.trim();
  }
  if (tagline !== undefined) updates.tagline = tagline ? String(tagline).trim() : null;
  if (systemTitle !== undefined) updates.systemTitle = systemTitle ? String(systemTitle).trim() : "Asset Management System";
  if (logoUrl !== undefined) {
    const cleanLogo = logoUrl ? String(logoUrl).trim() : null;
    updates.logoUrl = cleanLogo;
    if (faviconUrl === undefined) {
      updates.faviconUrl = cleanLogo;
    }
  }
  if (faviconUrl !== undefined) updates.faviconUrl = faviconUrl ? String(faviconUrl).trim() : null;
  if (primaryColor !== undefined) updates.primaryColor = primaryColor ? String(primaryColor).trim() : "#0F4C81";
  if (accentColor !== undefined) updates.accentColor = accentColor ? String(accentColor).trim() : "#3B82F6";
  if (currencyCode !== undefined) updates.currencyCode = currencyCode ? String(currencyCode).trim().toUpperCase() : "USD";
  if (currencySymbol !== undefined) updates.currencySymbol = currencySymbol ? String(currencySymbol).trim() : "$";
  if (hierarchyPreset !== undefined) updates.hierarchyPreset = hierarchyPreset ? String(hierarchyPreset).trim() : "corporate";

  if (typeof level1Label === "string" && level1Label.trim()) updates.level1Label = level1Label.trim();
  if (typeof level1Plural === "string" && level1Plural.trim()) updates.level1Plural = level1Plural.trim();
  if (typeof level2Label === "string" && level2Label.trim()) updates.level2Label = level2Label.trim();
  if (typeof level2Plural === "string" && level2Plural.trim()) updates.level2Plural = level2Plural.trim();
  if (typeof level3Label === "string" && level3Label.trim()) updates.level3Label = level3Label.trim();
  if (typeof level3Plural === "string" && level3Plural.trim()) updates.level3Plural = level3Plural.trim();

  if (countryCode !== undefined) updates.countryCode = countryCode ? String(countryCode).trim().toUpperCase() : "GLOBAL";
  if (countryName !== undefined) updates.countryName = countryName ? String(countryName).trim() : "International";
  if (defaultLatitude !== undefined) updates.defaultLatitude = defaultLatitude ? String(defaultLatitude).trim() : null;
  if (defaultLongitude !== undefined) updates.defaultLongitude = defaultLongitude ? String(defaultLongitude).trim() : null;
  if (defaultZoom !== undefined) updates.defaultZoom = defaultZoom ? String(defaultZoom).trim() : "6";

  if (contactEmail !== undefined) updates.contactEmail = contactEmail ? String(contactEmail).trim() : null;
  if (supportEmail !== undefined) updates.supportEmail = supportEmail ? String(supportEmail).trim() : null;
  if (contactPhone !== undefined) updates.contactPhone = contactPhone ? String(contactPhone).trim() : null;
  if (websiteUrl !== undefined) updates.websiteUrl = websiteUrl ? String(websiteUrl).trim() : null;
  if (address !== undefined) updates.address = address ? String(address).trim() : null;
  if (registrationNumber !== undefined) updates.registrationNumber = registrationNumber ? String(registrationNumber).trim() : null;
  if (footerText !== undefined) updates.footerText = footerText ? String(footerText).trim() : null;

  if (timezone !== undefined) updates.timezone = timezone ? String(timezone).trim() : "UTC";
  if (dateFormat !== undefined) updates.dateFormat = dateFormat ? String(dateFormat).trim() : "YYYY-MM-DD";
  if (fiscalYearStartMonth !== undefined) updates.fiscalYearStartMonth = fiscalYearStartMonth ? String(fiscalYearStartMonth).trim() : "1";
  if (assetTagPrefix !== undefined) updates.assetTagPrefix = assetTagPrefix ? String(assetTagPrefix).trim().toUpperCase() : "AST";
  if (defaultDepreciationMethod !== undefined) updates.defaultDepreciationMethod = defaultDepreciationMethod ? String(defaultDepreciationMethod).trim() : "straight_line";
  if (warrantyAlertDays !== undefined) updates.warrantyAlertDays = warrantyAlertDays ? String(warrantyAlertDays).trim() : "30";
  if (typeof publicQrEnabled === "boolean") updates.publicQrEnabled = publicQrEnabled;
  if (enabledModules && typeof enabledModules === "object" && !Array.isArray(enabledModules)) {
    updates.enabledModules = {
      ...DEFAULT_ENABLED_MODULES,
      ...(current.enabledModules ?? {}),
      ...enabledModules,
    };
  }

  try {
    const [updated] = await db
      .update(organizationSettings)
      .set(updates)
      .where(eq(organizationSettings.id, current.id))
      .returning();

    // If updating an agency, synchronize the agency record too
    if (effectiveAgencyId) {
      const agencySync: Record<string, unknown> = { updatedAt: new Date() };
      if (updates.organizationName) agencySync.agencyName = updates.organizationName;
      if (updates.shortCode) agencySync.agencyCode = updates.shortCode;
      if (updates.organizationType) agencySync.agencyType = updates.organizationType;
      if (updates.logoUrl !== undefined) agencySync.logoUrl = updates.logoUrl;
      if (updates.primaryColor !== undefined) agencySync.themeAccentColor = updates.primaryColor;
      await db.update(agencies).set(agencySync).where(eq(agencies.id, effectiveAgencyId));
    }

    res.json({
      success: true,
      message: "Organization settings updated successfully",
      data: updated,
    });
  } catch (err) {
    req.log.error({ err }, "Update organization settings error");
    res.status(500).json({ success: false, message: "Internal server error", data: null });
  }
});

// ─── MULTI-TENANT ORGANIZATIONS DIRECTORY & MANAGEMENT ───────────────────────────

// GET /v1/organizations - List organizations / agencies (scoped to user's own agency unless national/Super Admin)
router.get("/v1/organizations", requireAuth, async (req, res) => {
  try {
    const search = typeof req.query.search === "string" ? req.query.search.trim() : null;
    const activeFilter = req.query.active !== undefined ? req.query.active === "true" : null;
    const canViewAll = req.user?.roleName === "Super Admin" || req.user?.scopeLevel === "national";

    const conditions = [];
    if (!canViewAll) {
      if (!req.user?.agencyId) {
        res.json({ success: true, message: "Organizations retrieved", data: [] });
        return;
      }
      conditions.push(eq(agencies.id, req.user.agencyId));
    }
    if (search) {
      conditions.push(
        or(
          ilike(agencies.agencyName, `%${search}%`),
          ilike(agencies.agencyCode, `%${search}%`),
          ilike(agencies.agencyType, `%${search}%`)
        )
      );
    }
    if (activeFilter !== null) {
      conditions.push(eq(agencies.active, activeFilter));
    }

    // Retrieve all agencies
    const allAgencies = await db
      .select({
        id: agencies.id,
        tenantId: agencies.tenantId,
        agencyCode: agencies.agencyCode,
        agencyName: agencies.agencyName,
        agencyType: agencies.agencyType,
        logoUrl: agencies.logoUrl,
        themeAccentColor: agencies.themeAccentColor,
        description: agencies.description,
        active: agencies.active,
        createdAt: agencies.createdAt,
        updatedAt: agencies.updatedAt,
      })
      .from(agencies)
      .where(conditions.length > 0 ? and(...conditions) : undefined)
      .orderBy(agencies.agencyName);

    // Get asset counts per agency
    const assetCounts = await db
      .select({
        agencyId: assets.agencyId,
        count: sql<number>`count(${assets.id})::int`,
      })
      .from(assets)
      .where(sql`${assets.agencyId} IS NOT NULL`)
      .groupBy(assets.agencyId);

    const assetCountMap = new Map(assetCounts.map((r) => [r.agencyId!, Number(r.count)]));

    // Get stock counts per agency
    const stockCounts = await db
      .select({
        agencyId: stockItems.agencyId,
        count: sql<number>`count(${stockItems.id})::int`,
      })
      .from(stockItems)
      .where(sql`${stockItems.agencyId} IS NOT NULL`)
      .groupBy(stockItems.agencyId);

    const stockCountMap = new Map(stockCounts.map((r) => [r.agencyId!, Number(r.count)]));

    // Get user counts per agency
    const userCounts = await db
      .select({
        agencyId: userScope.agencyId,
        count: sql<number>`count(${userScope.userId})::int`,
      })
      .from(userScope)
      .where(sql`${userScope.agencyId} IS NOT NULL`)
      .groupBy(userScope.agencyId);

    const userCountMap = new Map(userCounts.map((r) => [r.agencyId!, Number(r.count)]));

    const enriched = allAgencies.map((a) => ({
      ...a,
      assetCount: assetCountMap.get(a.id) ?? 0,
      stockCount: stockCountMap.get(a.id) ?? 0,
      userCount: userCountMap.get(a.id) ?? 0,
    }));

    res.json({
      success: true,
      message: "Organizations retrieved",
      data: enriched,
    });
  } catch (err) {
    req.log.error({ err }, "Get organizations error");
    res.status(500).json({ success: false, message: "Internal server error", data: [] });
  }
});

// POST /v1/organizations - Create a new organization/agency (Super Admin only)
router.post("/v1/organizations", requireAuth, async (req, res) => {
  if (!req.user || req.user.roleName !== "Super Admin") {
    res.status(403).json({ success: false, message: "Super Admin role required to create organizations", data: null });
    return;
  }

  const quota = await checkLicenseQuota("organizations");
  if (!quota.allowed) {
    res.status(402).json({ success: false, code: "LICENSE_QUOTA_EXCEEDED", message: quota.message, data: null });
    return;
  }

  const {
    agencyCode,
    agencyName,
    agencyType,
    description,
    logoUrl,
    themeAccentColor,
    currencyCode = "USD",
    currencySymbol = "$",
    hierarchyPreset = "corporate",
    systemTitle,
  } = req.body ?? {};

  if (!agencyCode || typeof agencyCode !== "string" || !agencyCode.trim()) {
    res.status(400).json({ success: false, message: "Organization Code is required", data: null });
    return;
  }

  if (!agencyName || typeof agencyName !== "string" || !agencyName.trim()) {
    res.status(400).json({ success: false, message: "Organization Name is required", data: null });
    return;
  }

  const cleanCode = agencyCode.trim().toUpperCase();
  const cleanName = agencyName.trim();

  try {
    // Check for duplicate code
    const [existing] = await db
      .select({ id: agencies.id })
      .from(agencies)
      .where(eq(agencies.agencyCode, cleanCode))
      .limit(1);

    if (existing) {
      res.status(409).json({ success: false, message: `Organization code '${cleanCode}' is already registered`, data: null });
      return;
    }

    // Find default tenant or first tenant
    const [defaultTenant] = await db.select({ id: tenants.id }).from(tenants).limit(1);
    let tenantId = defaultTenant?.id;

    if (!tenantId) {
      const [newTenant] = await db
        .insert(tenants)
        .values({ name: "Default Enterprise Group", code: "DEFAULT" })
        .returning();
      tenantId = newTenant.id;
    }

    const [createdAgency] = await db
      .insert(agencies)
      .values({
        tenantId,
        agencyCode: cleanCode,
        agencyName: cleanName,
        agencyType: agencyType ? String(agencyType).trim() : "Enterprise",
        description: description ? String(description).trim() : null,
        logoUrl: logoUrl ? String(logoUrl).trim() : null,
        themeAccentColor: themeAccentColor ? String(themeAccentColor).trim() : "#0F4C81",
        active: true,
      })
      .returning();

    // Initialize individual organizationSettings for this organization
    try {
      await ensureOrganizationSettingsTable();
      await db.insert(organizationSettings).values({
        agencyId: createdAgency.id,
        tenantId,
        organizationName: cleanName,
        shortCode: cleanCode,
        organizationType: createdAgency.agencyType || "enterprise",
        tagline: createdAgency.description || "Enterprise Asset & Inventory Management",
        systemTitle: systemTitle ? String(systemTitle).trim() : `${cleanName} Asset Management`,
        logoUrl: createdAgency.logoUrl,
        faviconUrl: createdAgency.logoUrl,
        primaryColor: createdAgency.themeAccentColor || "#0F4C81",
        accentColor: "#3B82F6",
        currencyCode: String(currencyCode).toUpperCase(),
        currencySymbol: String(currencySymbol),
        hierarchyPreset: String(hierarchyPreset),
        level1Label: "Division",
        level1Plural: "Divisions",
        level2Label: "Department",
        level2Plural: "Departments",
        level3Label: "Site / Room",
        level3Plural: "Sites / Rooms",
        active: true,
      });
    } catch (settingsErr) {
      req.log.warn({ settingsErr }, "Non-fatal: organizationSettings initial record could not be written");
    }

    res.status(201).json({
      success: true,
      message: "Organization created successfully",
      data: createdAgency,
    });
  } catch (err) {
    req.log.error({ err }, "Create organization error");
    res.status(500).json({ success: false, message: "Failed to create organization", data: null });
  }
});

// GET /v1/organizations/:id - Get single organization details
router.get("/v1/organizations/:id", requireAuth, async (req, res) => {
  try {
    const id = req.params.id as string;
    const canViewAll = req.user?.roleName === "Super Admin" || req.user?.scopeLevel === "national";
    if (!canViewAll && req.user?.agencyId !== id) {
      res.status(403).json({ success: false, message: "Access denied: outside your organization scope", data: null });
      return;
    }
    const [ag] = await db.select().from(agencies).where(eq(agencies.id, id)).limit(1);

    if (!ag) {
      res.status(404).json({ success: false, message: "Organization not found", data: null });
      return;
    }

    const settings = await getOrInitSettings(ag.id);

    const [assetCount] = await db
      .select({ count: sql<number>`count(${assets.id})::int` })
      .from(assets)
      .where(eq(assets.agencyId, ag.id));

    const [userCount] = await db
      .select({ count: sql<number>`count(${userScope.userId})::int` })
      .from(userScope)
      .where(eq(userScope.agencyId, ag.id));

    res.json({
      success: true,
      message: "Organization details retrieved",
      data: {
        ...ag,
        settings,
        assetCount: Number(assetCount?.count ?? 0),
        userCount: Number(userCount?.count ?? 0),
      },
    });
  } catch (err) {
    req.log.error({ err }, "Get organization detail error");
    res.status(500).json({ success: false, message: "Internal server error", data: null });
  }
});

// PATCH /v1/organizations/:id - Update organization details
router.patch("/v1/organizations/:id", requireAuth, async (req, res) => {
  if (!req.user) return;
  const isSuperAdmin = req.user.roleName === "Super Admin";
  const isMyAgency = req.user.agencyId === req.params.id;

  if (!isSuperAdmin && (!isMyAgency || req.user.roleName !== "Agency Admin")) {
    res.status(403).json({ success: false, message: "Permission denied", data: null });
    return;
  }

  const id = req.params.id as string;
  const { agencyName, agencyType, description, logoUrl, themeAccentColor, active } = req.body ?? {};

  const updates: Record<string, unknown> = { updatedAt: new Date() };
  if (typeof agencyName === "string" && agencyName.trim()) updates.agencyName = agencyName.trim();
  if (typeof agencyType === "string" && agencyType.trim()) updates.agencyType = agencyType.trim();
  if (description !== undefined) updates.description = description ? String(description).trim() : null;
  if (logoUrl !== undefined) updates.logoUrl = logoUrl ? String(logoUrl).trim() : null;
  if (themeAccentColor !== undefined) updates.themeAccentColor = themeAccentColor ? String(themeAccentColor).trim() : null;
  if (typeof active === "boolean" && isSuperAdmin) updates.active = active;

  try {
    const [updated] = await db
      .update(agencies)
      .set(updates)
      .where(eq(agencies.id, id))
      .returning();

    if (!updated) {
      res.status(404).json({ success: false, message: "Organization not found", data: null });
      return;
    }

    // Keep linked organizationSettings in sync
    const settingsSync: Record<string, unknown> = { updatedAt: new Date() };
    if (updates.agencyName) settingsSync.organizationName = updates.agencyName;
    if (updates.agencyType) settingsSync.organizationType = updates.agencyType;
    if (updates.logoUrl !== undefined) {
      settingsSync.logoUrl = updates.logoUrl;
      settingsSync.faviconUrl = updates.logoUrl;
    }
    if (updates.themeAccentColor !== undefined) settingsSync.primaryColor = updates.themeAccentColor;
    if (typeof active === "boolean") settingsSync.active = active;

    await db.update(organizationSettings).set(settingsSync).where(eq(organizationSettings.agencyId, id));

    res.json({
      success: true,
      message: "Organization updated successfully",
      data: updated,
    });
  } catch (err) {
    req.log.error({ err }, "Update organization error");
    res.status(500).json({ success: false, message: "Internal server error", data: null });
  }
});

// PATCH /v1/organizations/:id/status - Toggle organization active state (Super Admin only)
router.patch("/v1/organizations/:id/status", requireAuth, async (req, res) => {
  if (!req.user || req.user.roleName !== "Super Admin") {
    res.status(403).json({ success: false, message: "Super Admin role required", data: null });
    return;
  }

  const id = req.params.id as string;
  const { active } = req.body ?? {};

  if (typeof active !== "boolean") {
    res.status(400).json({ success: false, message: "'active' boolean is required", data: null });
    return;
  }

  try {
    const [updated] = await db
      .update(agencies)
      .set({ active, updatedAt: new Date() })
      .where(eq(agencies.id, id))
      .returning();

    if (!updated) {
      res.status(404).json({ success: false, message: "Organization not found", data: null });
      return;
    }

    await db
      .update(organizationSettings)
      .set({ active, updatedAt: new Date() })
      .where(eq(organizationSettings.agencyId, id));

    res.json({
      success: true,
      message: `Organization ${active ? "activated" : "deactivated"} successfully`,
      data: updated,
    });
  } catch (err) {
    req.log.error({ err }, "Toggle organization status error");
    res.status(500).json({ success: false, message: "Internal server error", data: null });
  }
});

export default router;
