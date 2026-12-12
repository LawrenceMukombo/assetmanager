import bcrypt from "bcryptjs";
import { eq, and, or, isNull, inArray, notInArray, sql } from "drizzle-orm";
import {
  db,
  tenants,
  provinces,
  agencies,
  districts,
  facilities,
  roles,
  users,
  userRoles,
  userScope,
  assetCategories,
  assets,
  assetTransfers,
  activityLogs,
  maintenanceSchedules,
  auditItems,
  auditAssignments,
  auditSessions,
  notifications,
  stockItems,
  stockBalances,
  stockMovements,
  purchaseRequests,
} from "@workspace/db";
import { logger } from "./logger";
import { ICA_PRESENCE_SITES, ICA_PRESENCE_NAMES } from "./icaPresence";

const HASH_ROUNDS = 10;
const DEFAULT_PASSWORD = "Admin1234!";

function facilityPrefix(districtName: string): string {
  // Strip trailing " District" and derive the short prefix used for hospital/school names
  const base = districtName.replace(/ District$/, "");
  // Handle "Mt X" – keep two tokens
  if (base.startsWith("Mt ")) return base.split(" ").slice(0, 2).join(" ");
  // Split on first space or hyphen and take the first segment
  return base.split(/[\s-]/)[0]!;
}

export async function autoSeedIfEmpty(): Promise<void> {
  const seedMode = (process.env.SEED_MODE || "demo").trim().toLowerCase();

  // Ensure additive columns exist non-destructively across all modes
  try {
    await db.execute(sql`ALTER TABLE asset_categories ADD COLUMN IF NOT EXISTS industry varchar(100);`);
    await db.execute(sql`ALTER TABLE audit_sessions ADD COLUMN IF NOT EXISTS agency_id uuid REFERENCES agencies(id);`);
    await db.execute(sql`ALTER TABLE organization_settings ADD COLUMN IF NOT EXISTS agency_id uuid REFERENCES agencies(id);`);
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
  } catch (err) {
    logger.warn({ err }, "Auto-seed: could not ensure additive columns on tables");
  }

  if (seedMode === "none") {
    logger.info("Auto-seed: SEED_MODE=none — skipping automatic seeding");
    return;
  }

  if (seedMode === "minimal") {
    await seedMinimalStarter();
    return;
  }

  const usersExist = (await db.select().from(users).limit(1)).length > 0;
  const agenciesExist = (await db.select().from(agencies).limit(1)).length > 0;

  if (!usersExist) {
    logger.info("Auto-seed: empty database detected — seeding all reference data...");
    await seedInitialData();
  }

  if (!agenciesExist) {
    logger.info("Auto-seed: agencies missing — seeding agencies and agency users...");
    await seedAgencies();
  }

  try {
    // Backfill legacy audit sessions to PNGICA agency if agency_id is null
    await db.execute(sql`
      UPDATE audit_sessions 
      SET agency_id = (SELECT id FROM agencies WHERE agency_code = 'PNGICA' LIMIT 1)
      WHERE agency_id IS NULL;
    `);
  } catch (err) {
    logger.warn({ err }, "Auto-seed: could not backfill legacy audit sessions");
  }

  // Idempotent — these check for existing rows themselves
  await seedIcaPresenceFacilities();
  await pruneNonImmigrationFacilities();
  await topUpIcsaAssetCategories();
  await seedAgencyAssets();
  await linkIcaAssetsToFacilities();
  await seedAdditionalIcaAssets();
  await seedAdditionalIcaUsers();
  await recategorizeIcaAssetsForIcsaCatalog();
  await seedAgencyStock();
  await seedIcaPerLocationStockBalances();
  await seedAssetHistory();
  await seedMultiIndustryCategories();
  await seedExampleWorkflowData();

  if (usersExist && agenciesExist) {
    logger.info("Auto-seed: idempotent top-up complete");
  } else {
    logger.info("Auto-seed: complete. Default password: Admin1234!");
  }
}

async function seedMinimalStarter(): Promise<void> {
  // 1. Seed standard RBAC roles idempotently
  const roleData = [
    { roleName: "Super Admin",               description: "Full platform access",              scopeLevel: "national"   as const },
    { roleName: "National Asset Controller", description: "Read/write across all units",       scopeLevel: "national"   as const },
    { roleName: "National Auditor",          description: "Read-only across all data",         scopeLevel: "national"   as const },
    { roleName: "Agency Admin",              description: "Full access within organization",   scopeLevel: "agency"     as const },
    { roleName: "Agency Asset Officer",      description: "Create/edit assets in organization",scopeLevel: "agency"     as const },
    { roleName: "Agency Viewer",             description: "Read-only within organization",     scopeLevel: "agency"     as const },
    { roleName: "Provincial Admin",          description: "Full access within top-level unit", scopeLevel: "provincial" as const },
    { roleName: "Provincial Asset Officer",  description: "Create/edit assets in unit",        scopeLevel: "provincial" as const },
    { roleName: "Provincial Viewer",         description: "Read-only within unit",             scopeLevel: "provincial" as const },
  ];
  let superAdminRoleId: string | null = null;
  for (const r of roleData) {
    const [row] = await db.insert(roles).values(r)
      .onConflictDoUpdate({ target: roles.roleName, set: { description: r.description } })
      .returning();
    if (r.roleName === "Super Admin") superAdminRoleId = row.id;
  }

  // 2. Ensure at least one default tenant exists
  const existingTenants = await db.select().from(tenants).limit(1);
  if (existingTenants.length === 0) {
    await db.insert(tenants).values({ name: "Primary Organization", code: "ORG" }).onConflictDoNothing();
  }

  // 3. Ensure an initial Super Admin account exists if the users table is empty
  const existingUsers = await db.select({ id: users.id }).from(users).limit(1);
  if (existingUsers.length === 0 && superAdminRoleId) {
    const adminEmail = (process.env.INITIAL_ADMIN_EMAIL || "admin@organization.local").trim().toLowerCase();
    const adminPassword = process.env.INITIAL_ADMIN_PASSWORD || DEFAULT_PASSWORD;
    const adminName = process.env.INITIAL_ADMIN_NAME || "System Administrator";
    const passwordHash = await bcrypt.hash(adminPassword, HASH_ROUNDS);
    const [admin] = await db.insert(users).values({
      email: adminEmail,
      passwordHash,
      fullName: adminName,
      jobTitle: "System Administrator",
      department: "Administration",
      active: true,
    }).onConflictDoNothing().returning({ id: users.id });

    if (admin) {
      await db.insert(userRoles).values({ userId: admin.id, roleId: superAdminRoleId }).onConflictDoNothing();
      await db.insert(userScope).values({ userId: admin.id }).onConflictDoNothing();
      logger.info({ email: adminEmail }, "Auto-seed (minimal): initial Super Admin created");
    }
  }

  // 4. Seed multi-industry standard asset categories (idempotent)
  await seedMultiIndustryCategories();
  logger.info("Auto-seed (minimal): starter roles, admin, and categories ready");
}

async function seedAgencyAssets(): Promise<void> {
  const [ica] = await db.select({ id: agencies.id }).from(agencies).where(eq(agencies.agencyCode, "PNGICA")).limit(1);
  if (!ica) return;

  const existing = await db.select({ id: assets.id }).from(assets).where(eq(assets.agencyId, ica.id)).limit(1);
  if (existing.length > 0) return;

  const cats = await db.select({ id: assetCategories.id, categoryName: assetCategories.categoryName }).from(assetCategories);
  const catMap: Record<string, string> = {};
  for (const c of cats) catMap[c.categoryName] = c.id;

  type SeedAsset = {
    assetTag: string; assetName: string; categoryName: string;
    serialNumber?: string; brand?: string; model?: string;
    purchaseDate: string; purchaseCost: string; supplier: string;
    usefulLifeYears: number; status: "active" | "missing" | "under_maintenance" | "disposed";
    condition: "excellent" | "good" | "fair" | "poor"; salvageValue: string; notes: string;
  };
  const icaAssets: SeedAsset[] = [
    // Buildings & Infrastructure
    { assetTag: "PNGICA-BLD-001", assetName: "Konedobu Head Office Building",       categoryName: "Buildings & Infrastructure", serialNumber: "PNGICA-HQ-2018",  purchaseDate: "2018-03-01", purchaseCost: "8500000", supplier: "Hebou Constructions Ltd", usefulLifeYears: 50, status: "active", condition: "good", salvageValue: "850000", notes: "PNGICA HQ — 4 storey office building, Konedobu, Port Moresby" },
    { assetTag: "PNGICA-BLD-002", assetName: "Jacksons Airport Border Post",         categoryName: "Buildings & Infrastructure", serialNumber: "PNGICA-JBP-2019", purchaseDate: "2019-06-15", purchaseCost: "2200000", supplier: "Curtain Bros",            usefulLifeYears: 40, status: "active", condition: "good", salvageValue: "220000", notes: "Border control facility at Jacksons Intl Airport" },
    { assetTag: "PNGICA-BLD-003", assetName: "Vanimo Border Post",                   categoryName: "Buildings & Infrastructure", serialNumber: "PNGICA-VBP-2017", purchaseDate: "2017-09-20", purchaseCost: "1800000", supplier: "Hornibrook NGI",          usefulLifeYears: 40, status: "active", condition: "fair", salvageValue: "180000", notes: "Indonesia border post, West Sepik" },
    { assetTag: "PNGICA-BLD-004", assetName: "Wutung Border Crossing Office",        categoryName: "Buildings & Infrastructure", serialNumber: "PNGICA-WUT-2020", purchaseDate: "2020-11-10", purchaseCost: "1500000", supplier: "Curtain Bros",            usefulLifeYears: 40, status: "active", condition: "good", salvageValue: "150000", notes: "Land border crossing, Sandaun Province" },
    { assetTag: "PNGICA-BLD-005", assetName: "Lae Regional Office",                  categoryName: "Buildings & Infrastructure", serialNumber: "PNGICA-LAE-2016", purchaseDate: "2016-04-12", purchaseCost: "1200000", supplier: "Hebou Constructions Ltd", usefulLifeYears: 40, status: "active", condition: "fair", salvageValue: "120000", notes: "Regional immigration office, Morobe Province" },
    // Vehicles & Transport
    { assetTag: "PNGICA-VEH-001", assetName: "Toyota Land Cruiser 200",              categoryName: "Vehicles & Transport", serialNumber: "JTMHV09J504123456", brand: "Toyota", model: "Land Cruiser VX",   purchaseDate: "2022-01-15", purchaseCost: "285000", supplier: "Ela Motors PNG",  usefulLifeYears: 10, status: "active", condition: "good", salvageValue: "28500", notes: "Director General official vehicle" },
    { assetTag: "PNGICA-VEH-002", assetName: "Toyota Hilux 4x4 Dual Cab",            categoryName: "Vehicles & Transport", serialNumber: "MR0FZ29G801234567", brand: "Toyota", model: "Hilux SR5",         purchaseDate: "2021-07-20", purchaseCost: "135000", supplier: "Ela Motors PNG",  usefulLifeYears: 8,  status: "active", condition: "good", salvageValue: "13500", notes: "Field operations — Vanimo border post" },
    { assetTag: "PNGICA-VEH-003", assetName: "Toyota Hilux 4x4 Dual Cab",            categoryName: "Vehicles & Transport", serialNumber: "MR0FZ29G801234568", brand: "Toyota", model: "Hilux SR5",         purchaseDate: "2021-07-20", purchaseCost: "135000", supplier: "Ela Motors PNG",  usefulLifeYears: 8,  status: "active", condition: "fair", salvageValue: "13500", notes: "Field operations — Wutung crossing" },
    { assetTag: "PNGICA-VEH-004", assetName: "Nissan Patrol Y62",                    categoryName: "Vehicles & Transport", serialNumber: "JN1TANY62U0123456", brand: "Nissan", model: "Patrol Ti",         purchaseDate: "2020-09-05", purchaseCost: "265000", supplier: "Boroko Motors",   usefulLifeYears: 10, status: "active", condition: "good", salvageValue: "26500", notes: "Deputy DG vehicle" },
    { assetTag: "PNGICA-VEH-005", assetName: "Toyota HiAce Commuter Bus",            categoryName: "Vehicles & Transport", serialNumber: "JTFSS22P607123456", brand: "Toyota", model: "HiAce GL",          purchaseDate: "2019-03-22", purchaseCost: "95000",  supplier: "Ela Motors PNG",  usefulLifeYears: 8,  status: "under_maintenance", condition: "fair", salvageValue: "9500", notes: "Staff transport — engine service overdue" },
    { assetTag: "PNGICA-VEH-006", assetName: "Toyota Hilux Single Cab",              categoryName: "Vehicles & Transport", serialNumber: "MR0CZ29G601234569", brand: "Toyota", model: "Hilux Workmate",    purchaseDate: "2018-11-30", purchaseCost: "78000",  supplier: "Ela Motors PNG",  usefulLifeYears: 8,  status: "active", condition: "poor", salvageValue: "7800",  notes: "Logistics vehicle — Lae regional office" },
    { assetTag: "PNGICA-VEH-007", assetName: "Honda CRF 250 Motorcycle",             categoryName: "Vehicles & Transport", serialNumber: "MLHME10A0L1234567", brand: "Honda",  model: "CRF 250L",          purchaseDate: "2023-02-14", purchaseCost: "32000",  supplier: "Ela Motors PNG",  usefulLifeYears: 6,  status: "active", condition: "excellent", salvageValue: "3200", notes: "Border patrol motorcycle, Sandaun" },
    // Office Furniture
    { assetTag: "PNGICA-OFF-001", assetName: "Executive Office Desk Set",            categoryName: "Office Furniture", brand: "SteelCase",    model: "Series 7",   purchaseDate: "2022-04-10", purchaseCost: "8500",  supplier: "Office National PNG", usefulLifeYears: 15, status: "active", condition: "good", salvageValue: "850",  notes: "DG office furniture set — desk, credenza, return" },
    { assetTag: "PNGICA-OFF-002", assetName: "Boardroom Conference Table 12-seat",   categoryName: "Office Furniture", brand: "Herman Miller",model: "Eames",      purchaseDate: "2021-11-20", purchaseCost: "24000", supplier: "Office National PNG", usefulLifeYears: 20, status: "active", condition: "good", salvageValue: "2400", notes: "Executive boardroom, Konedobu HQ" },
    { assetTag: "PNGICA-OFF-003", assetName: "Filing Cabinet Bank (10 units)",       categoryName: "Office Furniture", brand: "Sentinel",     model: "4-drawer",   purchaseDate: "2020-08-15", purchaseCost: "18000", supplier: "Office National PNG", usefulLifeYears: 15, status: "active", condition: "fair", salvageValue: "1800", notes: "Records section — citizen files" },
    { assetTag: "PNGICA-OFF-004", assetName: "Workstation Cubicles (set of 20)",     categoryName: "Office Furniture", brand: "Haworth",      model: "Compose",    purchaseDate: "2022-06-01", purchaseCost: "95000", supplier: "Office National PNG", usefulLifeYears: 12, status: "active", condition: "good", salvageValue: "9500", notes: "Open-plan office, Level 2 HQ" },
    { assetTag: "PNGICA-OFF-005", assetName: "Reception Counter",                    categoryName: "Office Furniture", model: "Custom",       purchaseDate: "2019-05-25", purchaseCost: "12000", supplier: "PNG Joinery Works",  usefulLifeYears: 15, status: "active", condition: "fair", salvageValue: "1200", notes: "Public reception, ground floor HQ" },
    // ICT Equipment
    { assetTag: "PNGICA-ICT-001", assetName: "Border Management System Server",            categoryName: "ICT Equipment", serialNumber: "DELL-PE-R750-001",   brand: "Dell",          model: "PowerEdge R750", purchaseDate: "2022-03-15", purchaseCost: "85000",  supplier: "Datec PNG Ltd",     usefulLifeYears: 7,  status: "active", condition: "good", salvageValue: "8500",  notes: "Primary BMS server — biometric & passport database" },
    { assetTag: "PNGICA-ICT-002", assetName: "Border Management System Server (Failover)", categoryName: "ICT Equipment", serialNumber: "DELL-PE-R750-002",   brand: "Dell",          model: "PowerEdge R750", purchaseDate: "2022-03-15", purchaseCost: "85000",  supplier: "Datec PNG Ltd",     usefulLifeYears: 7,  status: "active", condition: "good", salvageValue: "8500",  notes: "Failover BMS server" },
    { assetTag: "PNGICA-ICT-003", assetName: "Passport Printing System",                   categoryName: "Passport & Document Production", serialNumber: "MORPHO-PP-2021-001", brand: "IDEMIA",        model: "MorphoPass PP",  purchaseDate: "2021-10-10", purchaseCost: "180000", supplier: "IDEMIA Australia",  usefulLifeYears: 10, status: "active", condition: "good", salvageValue: "18000", notes: "ePassport printing & personalisation, Konedobu HQ" },
    { assetTag: "PNGICA-ICT-004", assetName: "Biometric Capture Station",                  categoryName: "Biometric & Identity Capture",   serialNumber: "MORPHO-BIO-2022-001",brand: "IDEMIA",        model: "MorphoWave",     purchaseDate: "2022-08-05", purchaseCost: "45000",  supplier: "IDEMIA Australia",  usefulLifeYears: 8,  status: "active", condition: "good", salvageValue: "4500",  notes: "Fingerprint & facial capture — passport applications" },
    { assetTag: "PNGICA-ICT-005", assetName: "Biometric Capture Station",                  categoryName: "Biometric & Identity Capture",   serialNumber: "MORPHO-BIO-2022-002",brand: "IDEMIA",        model: "MorphoWave",     purchaseDate: "2022-08-05", purchaseCost: "45000",  supplier: "IDEMIA Australia",  usefulLifeYears: 8,  status: "active", condition: "good", salvageValue: "4500",  notes: "Biometric station — Jacksons Airport" },
    { assetTag: "PNGICA-ICT-006", assetName: "ePassport Reader",                           categoryName: "Border Control Equipment",       serialNumber: "3M-CR100-001",       brand: "3M",            model: "CR100M",         purchaseDate: "2020-12-01", purchaseCost: "8500",   supplier: "Datec PNG Ltd",     usefulLifeYears: 7,  status: "active",  condition: "fair", salvageValue: "850", notes: "Passport scanner — Jacksons immigration desk 1" },
    { assetTag: "PNGICA-ICT-007", assetName: "ePassport Reader",                           categoryName: "Border Control Equipment",       serialNumber: "3M-CR100-002",       brand: "3M",            model: "CR100M",         purchaseDate: "2020-12-01", purchaseCost: "8500",   supplier: "Datec PNG Ltd",     usefulLifeYears: 7,  status: "active",  condition: "fair", salvageValue: "850", notes: "Passport scanner — Jacksons immigration desk 2" },
    { assetTag: "PNGICA-ICT-008", assetName: "ePassport Reader",                           categoryName: "Border Control Equipment",       serialNumber: "3M-CR100-003",       brand: "3M",            model: "CR100M",         purchaseDate: "2020-12-01", purchaseCost: "8500",   supplier: "Datec PNG Ltd",     usefulLifeYears: 7,  status: "missing", condition: "poor", salvageValue: "850", notes: "Passport scanner — reported missing Vanimo, Mar 2024" },
    { assetTag: "PNGICA-ICT-009", assetName: "Cisco Catalyst 9300 Switch",                 categoryName: "ICT Equipment", serialNumber: "FCW2440L0A1",        brand: "Cisco",         model: "Catalyst 9300",  purchaseDate: "2021-05-20", purchaseCost: "22000",  supplier: "Daltron PNG",       usefulLifeYears: 8,  status: "active", condition: "good", salvageValue: "2200",  notes: "Core network switch, HQ data centre" },
    { assetTag: "PNGICA-ICT-010", assetName: "HP EliteBook 850 G9 Laptop",                 categoryName: "ICT Equipment", serialNumber: "5CG2123ABC",         brand: "HP",            model: "EliteBook 850",  purchaseDate: "2023-04-10", purchaseCost: "5800",   supplier: "Datec PNG Ltd",     usefulLifeYears: 5,  status: "active", condition: "excellent", salvageValue: "580", notes: "Director laptop — Operations Division" },
    { assetTag: "PNGICA-ICT-011", assetName: "HP EliteBook 850 G9 Laptop",                 categoryName: "ICT Equipment", serialNumber: "5CG2123ABD",         brand: "HP",            model: "EliteBook 850",  purchaseDate: "2023-04-10", purchaseCost: "5800",   supplier: "Datec PNG Ltd",     usefulLifeYears: 5,  status: "active", condition: "excellent", salvageValue: "580", notes: "Director laptop — Citizenship Division" },
    { assetTag: "PNGICA-ICT-012", assetName: "Dell OptiPlex Desktop (x25)",                categoryName: "ICT Equipment", serialNumber: "DELL-OPT-2022-BULK", brand: "Dell",          model: "OptiPlex 7090",  purchaseDate: "2022-11-15", purchaseCost: "125000", supplier: "Datec PNG Ltd",     usefulLifeYears: 6,  status: "active", condition: "good", salvageValue: "12500", notes: "Officer workstations — Konedobu HQ (25 units)" },
    { assetTag: "PNGICA-ICT-013", assetName: "Konica Bizhub C658 Multifunction",           categoryName: "ICT Equipment", serialNumber: "A6F1011001234",      brand: "Konica Minolta",model: "Bizhub C658",    purchaseDate: "2021-06-30", purchaseCost: "28000",  supplier: "Konica Minolta PNG",usefulLifeYears: 7,  status: "under_maintenance", condition: "fair", salvageValue: "2800", notes: "Records section MFP — drum replacement scheduled" },
    { assetTag: "PNGICA-ICT-014", assetName: "VSAT Satellite Terminal",                    categoryName: "ICT Equipment", serialNumber: "HUGHES-HX260-001",   brand: "Hughes",        model: "HX260",          purchaseDate: "2020-02-12", purchaseCost: "45000",  supplier: "Daltron PNG",       usefulLifeYears: 10, status: "active", condition: "good", salvageValue: "4500",  notes: "Vanimo border post — primary internet uplink" },
    // Communication Equipment
    { assetTag: "PNGICA-COM-001", assetName: "Motorola APX 4500 Two-Way Radio (set of 30)", categoryName: "Communication Equipment", serialNumber: "MOTO-APX-BULK-2022", brand: "Motorola", model: "APX 4500",      purchaseDate: "2022-07-18", purchaseCost: "75000", supplier: "Datec PNG Ltd", usefulLifeYears: 8, status: "active", condition: "good", salvageValue: "7500", notes: "Border officer comms — bulk procurement (30 units)" },
    { assetTag: "PNGICA-COM-002", assetName: "Iridium Satellite Phone",                     categoryName: "Communication Equipment", serialNumber: "IRID-9555-001",      brand: "Iridium",  model: "Extreme 9575",  purchaseDate: "2021-09-22", purchaseCost: "3500",  supplier: "Daltron PNG",   usefulLifeYears: 7, status: "active", condition: "good", salvageValue: "350", notes: "Vanimo border post emergency comms" },
    { assetTag: "PNGICA-COM-003", assetName: "Iridium Satellite Phone",                     categoryName: "Communication Equipment", serialNumber: "IRID-9555-002",      brand: "Iridium",  model: "Extreme 9575",  purchaseDate: "2021-09-22", purchaseCost: "3500",  supplier: "Daltron PNG",   usefulLifeYears: 7, status: "active", condition: "good", salvageValue: "350", notes: "Wutung crossing emergency comms" },
  ];

  let inserted = 0;
  for (const a of icaAssets) {
    const categoryId = catMap[a.categoryName];
    if (!categoryId) continue;
    await db.insert(assets).values({
      assetTag: a.assetTag,
      assetName: a.assetName,
      categoryId,
      serialNumber: a.serialNumber ?? null,
      brand: a.brand ?? null,
      model: a.model ?? null,
      purchaseDate: a.purchaseDate,
      purchaseCost: a.purchaseCost,
      supplier: a.supplier,
      usefulLifeYears: a.usefulLifeYears,
      status: a.status,
      condition: a.condition,
      agencyId: ica.id,
      depreciationMethod: "straight_line",
      salvageValue: a.salvageValue,
      notes: a.notes,
    }).onConflictDoNothing();
    inserted++;
  }
  logger.info({ count: inserted, agency: "PNGICA" }, "Auto-seed: agency assets");
}

async function seedAgencyStock(): Promise<void> {
  const [ica] = await db.select({ id: agencies.id }).from(agencies).where(eq(agencies.agencyCode, "PNGICA")).limit(1);
  if (!ica) return;

  // Resolve a couple of real facility IDs to demonstrate per-location stock.
  // Falls back to null (agency reserve) if a facility isn't present yet.
  const [hq] = await db.select({ id: facilities.id }).from(facilities).where(eq(facilities.facilityName, "ICSA Konedobu Headquarters")).limit(1);
  const [lae] = await db.select({ id: facilities.id }).from(facilities).where(eq(facilities.facilityName, "ICSA Lae Regional Office")).limit(1);
  const [mth] = await db.select({ id: facilities.id }).from(facilities).where(eq(facilities.facilityName, "ICSA Mt Hagen Regional Office")).limit(1);
  const hqId = hq?.id ?? null;
  const laeId = lae?.id ?? null;
  const mthId = mth?.id ?? null;

  type Seed = {
    itemCode: string; itemName: string; category: string;
    unitOfMeasure: string; onHandQuantity: number; reorderLevel: number;
    unitCost: string; supplier: string; notes: string;
  };
  const items: Seed[] = [
    { itemCode: "PNGICA-STK-001", itemName: "Blank ePassport Booklet (32-page)",          category: "Passport Stationery",   unitOfMeasure: "booklet", onHandQuantity: 4500, reorderLevel: 1000, unitCost: "85.00",  supplier: "IDEMIA Australia",         notes: "Secure storage — passport vault, Konedobu HQ" },
    { itemCode: "PNGICA-STK-002", itemName: "Blank ePassport Booklet (64-page)",          category: "Passport Stationery",   unitOfMeasure: "booklet", onHandQuantity: 850,  reorderLevel: 500,  unitCost: "120.00", supplier: "IDEMIA Australia",         notes: "Frequent traveller passports" },
    { itemCode: "PNGICA-STK-003", itemName: "Visa Sticker (Type A)",                       category: "Visa Stationery",       unitOfMeasure: "sticker", onHandQuantity: 12000,reorderLevel: 3000, unitCost: "4.50",   supplier: "IDEMIA Australia",         notes: "Standard visa sticker — bonded stock" },
    { itemCode: "PNGICA-STK-004", itemName: "Citizenship Certificate (Security Paper)",    category: "Citizenship Stationery",unitOfMeasure: "sheet",   onHandQuantity: 1500, reorderLevel: 300,  unitCost: "12.00",  supplier: "Note Printing Australia",  notes: "Watermarked certificate paper" },
    { itemCode: "PNGICA-STK-005", itemName: "Border Stamp Ink Cartridge",                  category: "Office Consumables",    unitOfMeasure: "cartridge",onHandQuantity: 60,  reorderLevel: 20,   unitCost: "35.00",  supplier: "Office National PNG",      notes: "Self-inking border stamps — entry/exit" },
    { itemCode: "PNGICA-STK-006", itemName: "A4 Bond Paper (80gsm, ream)",                 category: "Office Consumables",    unitOfMeasure: "ream",    onHandQuantity: 320,  reorderLevel: 100,  unitCost: "18.00",  supplier: "Office National PNG",      notes: "General office printing" },
    { itemCode: "PNGICA-STK-007", itemName: "HP 305A Black Toner Cartridge",               category: "Office Consumables",    unitOfMeasure: "cartridge",onHandQuantity: 24,  reorderLevel: 10,   unitCost: "280.00", supplier: "Datec PNG Ltd",            notes: "Officer workstation printers" },
    { itemCode: "PNGICA-STK-008", itemName: "Konica Bizhub C658 Toner (Cyan)",             category: "Office Consumables",    unitOfMeasure: "cartridge",onHandQuantity: 6,   reorderLevel: 4,    unitCost: "420.00", supplier: "Konica Minolta PNG",       notes: "Records section MFP" },
    { itemCode: "PNGICA-STK-009", itemName: "Officer Uniform Shirt (white, embroidered)",  category: "Uniform & PPE",         unitOfMeasure: "each",    onHandQuantity: 180,  reorderLevel: 50,   unitCost: "65.00",  supplier: "PNG Garment Manufacturers",notes: "Border officer issue" },
    { itemCode: "PNGICA-STK-010", itemName: "Officer Cap (with ICA badge)",                category: "Uniform & PPE",         unitOfMeasure: "each",    onHandQuantity: 95,   reorderLevel: 30,   unitCost: "45.00",  supplier: "PNG Garment Manufacturers",notes: "Standard issue uniform cap" },
    { itemCode: "PNGICA-STK-011", itemName: "High-Visibility Safety Vest",                 category: "Uniform & PPE",         unitOfMeasure: "each",    onHandQuantity: 40,   reorderLevel: 25,   unitCost: "28.00",  supplier: "Brian Bell Hardware",      notes: "Apron/Tarmac duty — Jacksons" },
    { itemCode: "PNGICA-STK-012", itemName: "Toyota Hilux Engine Oil 10W-40 (4L)",         category: "Vehicle Spares",        unitOfMeasure: "bottle",  onHandQuantity: 22,   reorderLevel: 10,   unitCost: "85.00",  supplier: "Ela Motors PNG",           notes: "Fleet servicing supplies" },
    { itemCode: "PNGICA-STK-013", itemName: "Vehicle Air Filter — Hilux/Land Cruiser",     category: "Vehicle Spares",        unitOfMeasure: "each",    onHandQuantity: 8,    reorderLevel: 6,    unitCost: "55.00",  supplier: "Ela Motors PNG",           notes: "Routine maintenance stock" },
    // Biometric & border-control consumables (task #86) — day-to-day burn at
    // immigration desks and border posts. Sensible reorder levels keep the
    // low-stock dashboard meaningful without being alarmist.
    { itemCode: "PNGICA-STK-014", itemName: "MorphoWave Scanner Cleaning Kit",             category: "Biometric Consumables",     unitOfMeasure: "kit",      onHandQuantity: 45,  reorderLevel: 15, unitCost: "65.00",  supplier: "IDEMIA Australia",   notes: "Wipes + solution for biometric capture stations — issued monthly per site" },
    { itemCode: "PNGICA-STK-015", itemName: "Fingerprint Sensor Replacement Pad",          category: "Biometric Consumables",     unitOfMeasure: "pad",      onHandQuantity: 120, reorderLevel: 40, unitCost: "12.00",  supplier: "IDEMIA Australia",   notes: "Silicone platen pad for MorphoSmart 1300 readers" },
    { itemCode: "PNGICA-STK-016", itemName: "Biometric Card Printer Ribbon (YMCKO)",       category: "Biometric Consumables",     unitOfMeasure: "ribbon",   onHandQuantity: 18,  reorderLevel: 8,  unitCost: "240.00", supplier: "Datec PNG Ltd",      notes: "ID card / temporary permit printer — colour ribbon" },
    { itemCode: "PNGICA-STK-017", itemName: "ePassport Reader Rubber Roller",              category: "Border Control Consumables",unitOfMeasure: "roller",   onHandQuantity: 24,  reorderLevel: 10, unitCost: "38.00",  supplier: "Datec PNG Ltd",      notes: "Replacement feed roller for 3M CR100M ePassport readers" },
    { itemCode: "PNGICA-STK-018", itemName: "Border Stamp Die — Entry (replacement head)", category: "Border Control Consumables",unitOfMeasure: "die",      onHandQuantity: 14,  reorderLevel: 6,  unitCost: "85.00",  supplier: "Office National PNG",notes: "Dated rubber die for entry-stamp handles — per port" },
    { itemCode: "PNGICA-STK-019", itemName: "Border Stamp Die — Exit (replacement head)",  category: "Border Control Consumables",unitOfMeasure: "die",      onHandQuantity: 14,  reorderLevel: 6,  unitCost: "85.00",  supplier: "Office National PNG",notes: "Dated rubber die for exit-stamp handles — per port" },
  ];

  let inserted = 0;
  for (const it of items) {
    const [row] = await db.insert(stockItems).values({
      itemCode: it.itemCode,
      itemName: it.itemName,
      category: it.category,
      unitOfMeasure: it.unitOfMeasure,
      onHandQuantity: it.onHandQuantity,
      reorderLevel: it.reorderLevel,
      unitCost: it.unitCost,
      supplier: it.supplier,
      notes: it.notes,
      agencyId: ica.id,
    }).onConflictDoNothing().returning({ id: stockItems.id });
    if (row) {
      // Distribute the seeded total across HQ vault (agency reserve), Waigani
      // HQ, Lae regional, and Mt Hagen so the per-location view is meaningful
      // out of the box. Roughly: 50% reserve, 30% HQ, 12% Lae, 8% Mt Hagen.
      const total = it.onHandQuantity;
      const reserveQty = Math.floor(total * 0.5);
      const hqQty = Math.floor(total * 0.3);
      const laeQty = Math.floor(total * 0.12);
      const mthQty = total - reserveQty - hqQty - laeQty;

      const distributed: Array<{ facilityId: string | null; quantity: number; reorderLevel: number }> = [
        { facilityId: null, quantity: reserveQty, reorderLevel: Math.floor(it.reorderLevel * 0.5) },
      ];
      if (hqId && hqQty > 0)   distributed.push({ facilityId: hqId,  quantity: hqQty,  reorderLevel: Math.floor(it.reorderLevel * 0.3) });
      if (laeId && laeQty > 0) distributed.push({ facilityId: laeId, quantity: laeQty, reorderLevel: Math.floor(it.reorderLevel * 0.15) });
      if (mthId && mthQty > 0) distributed.push({ facilityId: mthId, quantity: mthQty, reorderLevel: Math.floor(it.reorderLevel * 0.10) });

      for (const b of distributed) {
        await db.insert(stockBalances).values({
          stockItemId: row.id,
          facilityId: b.facilityId,
          quantity: b.quantity,
          reorderLevel: b.reorderLevel,
        }).onConflictDoNothing();
      }
    }
    inserted++;
  }
  logger.info({ count: inserted, agency: "PNGICA" }, "Auto-seed: agency stock items");
}

async function seedInitialData(): Promise<void> {

  // ── TENANT ──────────────────────────────────────────────────────────────────
  const [tenant] = await db
    .insert(tenants)
    .values({ name: "Papua New Guinea Government", code: "PNG" })
    .onConflictDoUpdate({ target: tenants.code, set: { name: "Papua New Guinea Government" } })
    .returning();

  // ── ROLES ────────────────────────────────────────────────────────────────────
  const roleData = [
    { roleName: "Super Admin",              description: "Full platform access",              scopeLevel: "national"   as const },
    { roleName: "National Asset Controller",description: "Read/write all provinces",          scopeLevel: "national"   as const },
    { roleName: "National Auditor",         description: "Read-only across all data",         scopeLevel: "national"   as const },
    { roleName: "Provincial Admin",         description: "Full access within province",       scopeLevel: "provincial" as const },
    { roleName: "Provincial Asset Officer", description: "Create/edit assets in province",    scopeLevel: "provincial" as const },
    { roleName: "Provincial Viewer",        description: "Read-only within province",         scopeLevel: "provincial" as const },
  ];
  const roleMap: Record<string, string> = {};
  for (const r of roleData) {
    const [row] = await db.insert(roles).values(r)
      .onConflictDoUpdate({ target: roles.roleName, set: { description: r.description } })
      .returning();
    roleMap[r.roleName] = row.id;
  }
  logger.info({ count: Object.keys(roleMap).length }, "Auto-seed: roles");

  // ── PROVINCES (all 22) ───────────────────────────────────────────────────────
  const provinceData = [
    { provinceCode: "CP",  provinceName: "Central Province",                    flagUrl: "/flags/central.svg",              themeAccentColor: "#1E40AF", region: "Southern"   },
    { provinceCode: "CH",  provinceName: "Chimbu (Simbu) Province",             flagUrl: "/flags/chimbu.svg",               themeAccentColor: "#B91C1C", region: "Highlands"  },
    { provinceCode: "EH",  provinceName: "Eastern Highlands Province",          flagUrl: "/flags/eastern_highlands.svg",    themeAccentColor: "#065F46", region: "Highlands"  },
    { provinceCode: "ENB", provinceName: "East New Britain Province",           flagUrl: "/flags/east_new_britain.svg",     themeAccentColor: "#7C3AED", region: "Islands"    },
    { provinceCode: "ES",  provinceName: "East Sepik Province",                 flagUrl: "/flags/east_sepik.png",           themeAccentColor: "#0369A1", region: "Momase"     },
    { provinceCode: "EN",  provinceName: "Enga Province",                       flagUrl: "/flags/enga.png",                 themeAccentColor: "#CA8A04", region: "Highlands"  },
    { provinceCode: "GU",  provinceName: "Gulf Province",                       flagUrl: "/flags/gulf.png",                 themeAccentColor: "#0F766E", region: "Southern"   },
    { provinceCode: "HE",  provinceName: "Hela Province",                       flagUrl: "/flags/hela.svg",                 themeAccentColor: "#92400E", region: "Highlands"  },
    { provinceCode: "JI",  provinceName: "Jiwaka Province",                     flagUrl: "/flags/jiwaka.svg",               themeAccentColor: "#1D4ED8", region: "Highlands"  },
    { provinceCode: "MA",  provinceName: "Manus Province",                      flagUrl: "/flags/manus.svg",                themeAccentColor: "#0284C7", region: "Islands"    },
    { provinceCode: "MB",  provinceName: "Milne Bay Province",                  flagUrl: "/flags/milne_bay.svg",            themeAccentColor: "#047857", region: "Southern"   },
    { provinceCode: "MO",  provinceName: "Morobe Province",                     flagUrl: "/flags/morobe.png",               themeAccentColor: "#1E3A8A", region: "Momase"     },
    { provinceCode: "NCD", provinceName: "National Capital District",           flagUrl: "/flags/ncd.svg",                  themeAccentColor: "#DC2626", region: "Southern"   },
    { provinceCode: "NI",  provinceName: "New Ireland Province",                flagUrl: "/flags/new_ireland.svg",          themeAccentColor: "#9D174D", region: "Islands"    },
    { provinceCode: "NO",  provinceName: "Northern (Oro) Province",             flagUrl: "/flags/northern.png",             themeAccentColor: "#166534", region: "Southern"   },
    { provinceCode: "AB",  provinceName: "Autonomous Region of Bougainville",   flagUrl: "/flags/bougainville.svg",         themeAccentColor: "#1E3A5F", region: "Islands"    },
    { provinceCode: "SA",  provinceName: "Sandaun (West Sepik) Province",       flagUrl: "/flags/sandaun.svg",              themeAccentColor: "#6D28D9", region: "Momase"     },
    { provinceCode: "SH",  provinceName: "Southern Highlands Province",         flagUrl: "/flags/southern_highlands.svg",   themeAccentColor: "#B45309", region: "Highlands"  },
    { provinceCode: "WS",  provinceName: "Western Province",                    flagUrl: "/flags/western.svg",              themeAccentColor: "#047857", region: "Southern"   },
    { provinceCode: "WHP", provinceName: "Western Highlands Province",          flagUrl: "/flags/western_highlands.svg",    themeAccentColor: "#7C2D12", region: "Highlands"  },
    { provinceCode: "WNB", provinceName: "West New Britain Province",           flagUrl: "/flags/west_new_britain.svg",     themeAccentColor: "#064E3B", region: "Islands"    },
    { provinceCode: "MD",  provinceName: "Madang Province",                     flagUrl: "/flags/madang.svg",               themeAccentColor: "#312E81", region: "Momase"     },
  ];
  const provinceMap: Record<string, string> = {};
  for (const p of provinceData) {
    const [row] = await db.insert(provinces)
      .values({ ...p, tenantId: tenant.id })
      .onConflictDoUpdate({ target: provinces.provinceCode, set: { provinceName: p.provinceName, flagUrl: p.flagUrl, themeAccentColor: p.themeAccentColor, region: p.region } })
      .returning();
    provinceMap[p.provinceCode] = row.id;
  }
  logger.info({ count: Object.keys(provinceMap).length }, "Auto-seed: provinces");

  // ── DISTRICTS (all 95) ───────────────────────────────────────────────────────
  const districtData = [
    // Bougainville (AB)
    { provinceCode: "AB",  districtCode: "ARB-CB",  districtName: "Central Bougainville District" },
    { provinceCode: "AB",  districtCode: "ARB-NB",  districtName: "North Bougainville District"   },
    { provinceCode: "AB",  districtCode: "ARB-SB",  districtName: "South Bougainville District"   },
    // Chimbu / Simbu (CH)
    { provinceCode: "CH",  districtCode: "SIM-CH",  districtName: "Chuave District"               },
    { provinceCode: "CH",  districtCode: "SIM-GU",  districtName: "Gumine District"               },
    { provinceCode: "CH",  districtCode: "SIM-KN",  districtName: "Karimui-Nomane District"       },
    { provinceCode: "CH",  districtCode: "SIM-KE",  districtName: "Kerowagi District"             },
    { provinceCode: "CH",  districtCode: "SIM-KG",  districtName: "Kundiawa-Gembogl District"     },
    { provinceCode: "CH",  districtCode: "SIM-SN",  districtName: "Salt-Nomane District"          },
    // Central Province (CP)
    { provinceCode: "CP",  districtCode: "CP-AB",   districtName: "Abau District"                 },
    { provinceCode: "CP",  districtCode: "CP-GO",   districtName: "Goilala District"              },
    { provinceCode: "CP",  districtCode: "CP-HI",   districtName: "Hiri District"                 },
    { provinceCode: "CP",  districtCode: "CP-KA",   districtName: "Kairuku District"              },
    { provinceCode: "CP",  districtCode: "CP-RI",   districtName: "Rigo District"                 },
    // Eastern Highlands (EH)
    { provinceCode: "EH",  districtCode: "EH-DA",   districtName: "Daulo District"                },
    { provinceCode: "EH",  districtCode: "EH-GO",   districtName: "Goroka District"               },
    { provinceCode: "EH",  districtCode: "EH-HE",   districtName: "Henganofi District"            },
    { provinceCode: "EH",  districtCode: "EH-KA",   districtName: "Kainantu District"             },
    { provinceCode: "EH",  districtCode: "EH-LU",   districtName: "Lufa District"                 },
    { provinceCode: "EH",  districtCode: "EH-OW",   districtName: "Obura-Wonenara District"       },
    { provinceCode: "EH",  districtCode: "EH-OK",   districtName: "Okapa District"                },
    { provinceCode: "EH",  districtCode: "EH-UB",   districtName: "Unggai-Bena District"          },
    // Enga (EN)
    { provinceCode: "EN",  districtCode: "EN-KA",   districtName: "Kandep District"               },
    { provinceCode: "EN",  districtCode: "EN-KO",   districtName: "Kompiam-Ambum District"        },
    { provinceCode: "EN",  districtCode: "EN-LP",   districtName: "Lagaip-Porgera District"       },
    { provinceCode: "EN",  districtCode: "EN-WA",   districtName: "Wabag District"                },
    { provinceCode: "EN",  districtCode: "EN-WP",   districtName: "Wapenamanda District"          },
    // East New Britain (ENB)
    { provinceCode: "ENB", districtCode: "ENB-GA",  districtName: "Gazelle District"              },
    { provinceCode: "ENB", districtCode: "ENB-KO",  districtName: "Kokopo District"               },
    { provinceCode: "ENB", districtCode: "ENB-PO",  districtName: "Pomio District"                },
    { provinceCode: "ENB", districtCode: "ENB-RA",  districtName: "Rabaul District"               },
    // East Sepik (ES)
    { provinceCode: "ES",  districtCode: "ES-AD",   districtName: "Ambunti-Dreikikir District"    },
    { provinceCode: "ES",  districtCode: "ES-AN",   districtName: "Angoram District"              },
    { provinceCode: "ES",  districtCode: "ES-MA",   districtName: "Maprik District"               },
    { provinceCode: "ES",  districtCode: "ES-WE",   districtName: "Wewak District"                },
    { provinceCode: "ES",  districtCode: "ES-WG",   districtName: "Wosera-Gawi District"          },
    { provinceCode: "ES",  districtCode: "ES-YS",   districtName: "Yangoru-Saussia District"      },
    // Gulf (GU)
    { provinceCode: "GU",  districtCode: "GU-KE",   districtName: "Kerema District"               },
    { provinceCode: "GU",  districtCode: "GU-KI",   districtName: "Kikori District"               },
    { provinceCode: "GU",  districtCode: "GU-KO",   districtName: "Kotidanga District"            },
    // Hela (HE)
    { provinceCode: "HE",  districtCode: "HL-KM",   districtName: "Komo-Margarima District"       },
    { provinceCode: "HE",  districtCode: "HL-KL",   districtName: "Koroba-Lake Kopiago District"  },
    { provinceCode: "HE",  districtCode: "HL-TP",   districtName: "Tari-Pori District"            },
    // Jiwaka (JI)
    { provinceCode: "JI",  districtCode: "JI-AS",   districtName: "Anglimp-South Waghi District"  },
    { provinceCode: "JI",  districtCode: "JI-JI",   districtName: "Jimi District"                 },
    { provinceCode: "JI",  districtCode: "JI-NW",   districtName: "North Waghi District"          },
    // Manus (MA)
    { provinceCode: "MA",  districtCode: "MN-LP",   districtName: "Lou-Pam District"              },
    { provinceCode: "MA",  districtCode: "MN-MA",   districtName: "Manus District"                },
    // Milne Bay (MB)
    { provinceCode: "MB",  districtCode: "MB-AL",   districtName: "Alotau District"               },
    { provinceCode: "MB",  districtCode: "MB-ES",   districtName: "Esaala District"               },
    { provinceCode: "MB",  districtCode: "MB-KG",   districtName: "Kiriwina-Goodenough District"  },
    { provinceCode: "MB",  districtCode: "MB-SM",   districtName: "Samarai-Murua District"        },
    // Madang (MD)
    { provinceCode: "MD",  districtCode: "MA-BO",   districtName: "Bogia District"                },
    { provinceCode: "MD",  districtCode: "MA-MA",   districtName: "Madang District"               },
    { provinceCode: "MD",  districtCode: "MA-MR",   districtName: "Middle Ramu District"          },
    { provinceCode: "MD",  districtCode: "MA-RC",   districtName: "Rai Coast District"            },
    { provinceCode: "MD",  districtCode: "MA-SU",   districtName: "Sumkar District"               },
    { provinceCode: "MD",  districtCode: "MA-UB",   districtName: "Usino-Bundi District"          },
    // Morobe (MO)
    { provinceCode: "MO",  districtCode: "MO-BU",   districtName: "Bulolo District"               },
    { provinceCode: "MO",  districtCode: "MO-FI",   districtName: "Finschhafen District"          },
    { provinceCode: "MO",  districtCode: "MO-HG",   districtName: "Huon Gulf District"            },
    { provinceCode: "MO",  districtCode: "MO-KA",   districtName: "Kabwum District"               },
    { provinceCode: "MO",  districtCode: "MO-LAE",  districtName: "Lae District"                  },
    { provinceCode: "MO",  districtCode: "MO-MK",   districtName: "Markham District"              },
    { provinceCode: "MO",  districtCode: "MO-ME",   districtName: "Menyamya District"             },
    { provinceCode: "MO",  districtCode: "MO-NA",   districtName: "Nawae District"                },
    { provinceCode: "MO",  districtCode: "MO-TS",   districtName: "Tewai-Siassi District"         },
    // NCD
    { provinceCode: "NCD", districtCode: "NCD-NE",  districtName: "Moresby North-East District"   },
    { provinceCode: "NCD", districtCode: "NCD-NW",  districtName: "Moresby North-West District"   },
    { provinceCode: "NCD", districtCode: "NCD-SO",  districtName: "Moresby South District"        },
    // New Ireland (NI)
    { provinceCode: "NI",  districtCode: "NI-KA",   districtName: "Kavieng District"              },
    { provinceCode: "NI",  districtCode: "NI-NA",   districtName: "Namatanai District"            },
    { provinceCode: "NI",  districtCode: "NI-NH",   districtName: "New Hanover District"          },
    // Northern/Oro (NO)
    { provinceCode: "NO",  districtCode: "OR-IJ",   districtName: "Ijivitari District"            },
    { provinceCode: "NO",  districtCode: "OR-PO",   districtName: "Popondetta District"           },
    { provinceCode: "NO",  districtCode: "OR-SO",   districtName: "Sohe District"                 },
    // Sandaun/West Sepik (SA)
    { provinceCode: "SA",  districtCode: "SA-AL",   districtName: "Aitape-Lumi District"          },
    { provinceCode: "SA",  districtCode: "SA-AM",   districtName: "Amanab District"               },
    { provinceCode: "SA",  districtCode: "SA-NU",   districtName: "Nuku District"                 },
    { provinceCode: "SA",  districtCode: "SA-TE",   districtName: "Telefomin District"            },
    { provinceCode: "SA",  districtCode: "SA-VG",   districtName: "Vanimo-Green District"         },
    // Southern Highlands (SH)
    { provinceCode: "SH",  districtCode: "SH-IM",   districtName: "Imbonggu District"             },
    { provinceCode: "SH",  districtCode: "SH-IP",   districtName: "Ialibu-Pangia District"        },
    { provinceCode: "SH",  districtCode: "SH-KE",   districtName: "Kagua-Erave District"          },
    { provinceCode: "SH",  districtCode: "SH-MM",   districtName: "Mendi-Munihu District"         },
    { provinceCode: "SH",  districtCode: "SH-NK",   districtName: "Nipa-Kutubu District"          },
    // Western Province (WS)
    { provinceCode: "WS",  districtCode: "WP-MF",   districtName: "Middle Fly District"           },
    { provinceCode: "WS",  districtCode: "WP-NF",   districtName: "North Fly District"            },
    { provinceCode: "WS",  districtCode: "WP-SF",   districtName: "South Fly District"            },
    // Western Highlands (WHP)
    { provinceCode: "WHP", districtCode: "WHP-DEI", districtName: "Dei District"                  },
    { provinceCode: "WHP", districtCode: "WHP-MTH", districtName: "Mt Hagen District"             },
    { provinceCode: "WHP", districtCode: "WHP-MUL", districtName: "Mul-Baiyer District"           },
    // West New Britain (WNB)
    { provinceCode: "WNB", districtCode: "WNB-KG",  districtName: "Kandrian-Gloucester District"  },
    { provinceCode: "WNB", districtCode: "WNB-NA",  districtName: "Nakanai District"              },
    { provinceCode: "WNB", districtCode: "WNB-TA",  districtName: "Talasea District"              },
  ];

  const districtMap: Record<string, string> = {};
  for (const d of districtData) {
    const [row] = await db.insert(districts)
      .values({ provinceId: provinceMap[d.provinceCode]!, districtName: d.districtName, districtCode: d.districtCode })
      .onConflictDoNothing()
      .returning();
    if (row) districtMap[d.districtCode] = row.id;
  }
  // Re-fetch to catch any that already existed
  const allDistricts = await db.select().from(districts);
  for (const d of allDistricts) if (d.districtCode) districtMap[d.districtCode] = d.id;
  logger.info({ count: Object.keys(districtMap).length }, "Auto-seed: districts");

  // ── FACILITIES ───────────────────────────────────────────────────────────────
  // Generate 4 standard facilities per district, then add special named ones.
  const facilityMap: Record<string, string> = {};

  for (const d of districtData) {
    const dId = districtMap[d.districtCode];
    if (!dId) continue;
    // Generic district office only — legacy demo data (hospitals, health
    // centres, schools) is no longer auto-generated. NPAMS for ICSA is an
    // immigration asset register; non-immigration facility types do not
    // belong in the location pickers. See task #76.
    const [row] = await db.insert(facilities)
      .values({ districtId: dId, facilityName: `${d.districtName} Office`, facilityType: "Government Office" })
      .onConflictDoNothing()
      .returning();
    if (row) facilityMap[`${d.districtName} Office`] = row.id;
  }

  // Seed the curated ICSA presence sites inline (so legacy demo asset rows
  // below can resolve their facilityId). The dedicated seedIcaPresenceFacilities
  // pass later will idempotently backfill GPS / type / address.
  for (const site of ICA_PRESENCE_SITES) {
    const dId = districtMap[site.districtCode];
    if (!dId) continue;
    const [row] = await db.insert(facilities)
      .values({
        districtId: dId,
        facilityName: site.facilityName,
        facilityType: site.facilityType,
        address: site.address,
        gpsLatitude: site.lat,
        gpsLongitude: site.lng,
      })
      .onConflictDoNothing()
      .returning();
    if (row) facilityMap[site.facilityName] = row.id;
  }
  // Re-fetch all facilities to ensure the map is populated
  const allFacilities = await db.select().from(facilities);
  for (const f of allFacilities) facilityMap[f.facilityName] = f.id;
  logger.info({ count: allFacilities.length }, "Auto-seed: facilities");

  // ── ASSET CATEGORIES ────────────────────────────────────────────────────────
  // ICSA-focused catalog. Generic public-sector categories such as Medical
  // Equipment and Heavy Machinery were removed in task #80 and are pruned
  // by `pruneLegacyCategories()` below for any DB that pre-dates the change.
  const categorySeeds: { name: string; code: string }[] = [
    { name: "ICT Equipment",                  code: "ICT" },
    { name: "Vehicles & Transport",           code: "VEH" },
    { name: "Office Furniture",               code: "OFF" },
    { name: "Buildings & Infrastructure",     code: "BLD" },
    { name: "Communication Equipment",        code: "COM" },
    { name: "Passport & Document Production", code: "PDP" },
    { name: "Biometric & Identity Capture",   code: "BIO" },
    { name: "Border Control Equipment",       code: "BRD" },
    { name: "Uniforms & Accoutrements",       code: "UNI" },
  ];
  const categoryMap: Record<string, string> = {};
  for (const { name, code } of categorySeeds) {
    const [row] = await db.insert(assetCategories)
      .values({ categoryName: name, categoryCode: code })
      .onConflictDoUpdate({
        target: assetCategories.categoryName,
        set: { categoryName: name, categoryCode: code },
      })
      .returning();
    categoryMap[name] = row.id;
  }
  logger.info({ count: categorySeeds.length }, "Auto-seed: categories");

  // ── USERS ────────────────────────────────────────────────────────────────────
  const hash = await bcrypt.hash(DEFAULT_PASSWORD, HASH_ROUNDS);
  const userDataList = [
    { fullName: "Super Administrator",           email: "superadmin@npams.gov.pg",               roleName: "Super Admin",              provinceCode: null  },
    { fullName: "National Controller",           email: "national@npams.gov.pg",                 roleName: "National Asset Controller", provinceCode: null  },
    { fullName: "National Auditor",              email: "auditor@npams.gov.pg",                  roleName: "National Auditor",          provinceCode: null  },
    { fullName: "Morobe Admin",                  email: "morobe.admin@npams.gov.pg",             roleName: "Provincial Admin",          provinceCode: "MO"  },
    { fullName: "Morobe Asset Officer",          email: "morobe.officer@npams.gov.pg",           roleName: "Provincial Asset Officer",  provinceCode: "MO"  },
    { fullName: "Morobe Viewer",                 email: "morobe.viewer@npams.gov.pg",            roleName: "Provincial Viewer",         provinceCode: "MO"  },
    { fullName: "WHP Admin",                     email: "whp.admin@npams.gov.pg",                roleName: "Provincial Admin",          provinceCode: "WHP" },
    { fullName: "NCD Admin",                     email: "ncd.admin@npams.gov.pg",                roleName: "Provincial Admin",          provinceCode: "NCD" },
    { fullName: "Bougainville Provincial Admin", email: "bougainville.admin@npams.gov.pg",       roleName: "Provincial Admin",          provinceCode: "AB"  },
    { fullName: "Central Province Admin",        email: "central.admin@npams.gov.pg",            roleName: "Provincial Admin",          provinceCode: "CP"  },
    { fullName: "Chimbu Simbu Admin",            email: "chimbu.admin@npams.gov.pg",             roleName: "Provincial Admin",          provinceCode: "CH"  },
    { fullName: "East New Britain Admin",        email: "east-new-britain.admin@npams.gov.pg",   roleName: "Provincial Admin",          provinceCode: "ENB" },
    { fullName: "East Sepik Admin",              email: "east-sepik.admin@npams.gov.pg",         roleName: "Provincial Admin",          provinceCode: "ES"  },
    { fullName: "Eastern Highlands Admin",       email: "eastern-highlands.admin@npams.gov.pg",  roleName: "Provincial Admin",          provinceCode: "EH"  },
    { fullName: "Enga Province Admin",           email: "enga.admin@npams.gov.pg",               roleName: "Provincial Admin",          provinceCode: "EN"  },
    { fullName: "Gulf Province Admin",           email: "gulf.admin@npams.gov.pg",               roleName: "Provincial Admin",          provinceCode: "GU"  },
    { fullName: "Hela Province Admin",           email: "hela.admin@npams.gov.pg",               roleName: "Provincial Admin",          provinceCode: "HE"  },
    { fullName: "Jiwaka Province Admin",         email: "jiwaka.admin@npams.gov.pg",             roleName: "Provincial Admin",          provinceCode: "JI"  },
    { fullName: "Madang Province Admin",         email: "madang.admin@npams.gov.pg",             roleName: "Provincial Admin",          provinceCode: "MD"  },
    { fullName: "Manus Province Admin",          email: "manus.admin@npams.gov.pg",              roleName: "Provincial Admin",          provinceCode: "MA"  },
    { fullName: "Milne Bay Admin",               email: "milne-bay.admin@npams.gov.pg",          roleName: "Provincial Admin",          provinceCode: "MB"  },
    { fullName: "New Ireland Admin",             email: "new-ireland.admin@npams.gov.pg",        roleName: "Provincial Admin",          provinceCode: "NI"  },
    { fullName: "Northern Oro Admin",            email: "northern.admin@npams.gov.pg",           roleName: "Provincial Admin",          provinceCode: "NO"  },
    { fullName: "Sandaun West Sepik Admin",      email: "sandaun.admin@npams.gov.pg",            roleName: "Provincial Admin",          provinceCode: "SA"  },
    { fullName: "Southern Highlands Admin",      email: "southern-highlands.admin@npams.gov.pg", roleName: "Provincial Admin",          provinceCode: "SH"  },
    { fullName: "West New Britain Admin",        email: "west-new-britain.admin@npams.gov.pg",   roleName: "Provincial Admin",          provinceCode: "WNB" },
    { fullName: "Western Province Admin",        email: "western.admin@npams.gov.pg",            roleName: "Provincial Admin",          provinceCode: "WS"  },
  ];

  const userMap: Record<string, string> = {};
  for (const u of userDataList) {
    const existing = await db.select().from(users).where(eq(users.email, u.email)).limit(1);
    let userId: string;
    if (existing.length > 0) {
      userId = existing[0].id;
    } else {
      const [row] = await db.insert(users)
        .values({ fullName: u.fullName, email: u.email, passwordHash: hash })
        .returning();
      userId = row.id;
    }
    userMap[u.email] = userId;
    await db.insert(userRoles).values({ userId, roleId: roleMap[u.roleName]! }).onConflictDoNothing();
    await db.insert(userScope)
      .values({ userId, provinceId: u.provinceCode ? (provinceMap[u.provinceCode] ?? null) : null })
      .onConflictDoUpdate({ target: userScope.userId, set: { provinceId: u.provinceCode ? (provinceMap[u.provinceCode] ?? null) : null } });
  }
  logger.info({ count: Object.keys(userMap).length }, "Auto-seed: users");

  // ── ASSETS ───────────────────────────────────────────────────────────────────
  const morobeAdminId = userMap["morobe.admin@npams.gov.pg"];
  // Legacy demo assets are now anchored to ICSA presence facilities (the
  // hospital / provincial-HQ stand-ins were removed in task #76).
  const lahq      = facilityMap["ICSA Lae Regional Office"];
  const mthq      = facilityMap["ICSA Mt Hagen Regional Office"];
  const waigani   = facilityMap["ICSA Jacksons Airport Immigration"];
  const angau     = facilityMap["ICSA Lae Regional Office"];
  const pmgh      = facilityMap["ICSA Jacksons Airport Immigration"];
  const mthHosp   = facilityMap["ICSA Mt Hagen Regional Office"];
  const laeDistId = districtMap["MO-LAE"];
  const mthDistId = districtMap["WHP-MTH"];
  const ncdNEId   = districtMap["NCD-NE"];

  const assetRows = [
    { assetTag: "MO-ICT-001", assetName: "Dell Latitude 5430 Laptop",            categoryId: categoryMap["ICT Equipment"]!,         status: "active" as const,            condition: "excellent" as const, provinceId: provinceMap["MO"]!,  districtId: laeDistId, facilityId: lahq,    brand: "Dell",        model: "Latitude 5430",         purchaseCost: "3500",    supplier: "Pacific ICT Solutions",  purchaseDate: "2024-01-15" },
    { assetTag: "MO-ICT-002", assetName: "HP LaserJet Pro Printer",               categoryId: categoryMap["ICT Equipment"]!,         status: "active" as const,            condition: "good" as const,      provinceId: provinceMap["MO"]!,  districtId: laeDistId, facilityId: lahq,    brand: "HP",          model: "LaserJet Pro M404n",    purchaseCost: "1200",    supplier: "Pacific ICT Solutions"   },
    { assetTag: "MO-ICT-003", assetName: "Cisco Network Switch 24-Port",          categoryId: categoryMap["ICT Equipment"]!,         status: "active" as const,            condition: "good" as const,      provinceId: provinceMap["MO"]!,  districtId: laeDistId, facilityId: lahq,    brand: "Cisco",                       purchaseCost: "3200"                                        },
    { assetTag: "MO-VEH-001", assetName: "Toyota Land Cruiser 79",                categoryId: categoryMap["Vehicles & Transport"]!,  status: "active" as const,            condition: "good" as const,      provinceId: provinceMap["MO"]!,  districtId: laeDistId, facilityId: lahq,    brand: "Toyota",      model: "Land Cruiser LC79",     purchaseCost: "85000",   supplier: "Ela Motors PNG",         purchaseDate: "2023-06-10" },
    { assetTag: "MO-VEH-002", assetName: "Mitsubishi Pajero Sport",               categoryId: categoryMap["Vehicles & Transport"]!,  status: "active" as const,            condition: "fair" as const,      provinceId: provinceMap["MO"]!,  districtId: laeDistId, facilityId: lahq,    brand: "Mitsubishi",  model: "Pajero Sport",          purchaseCost: "65000",   supplier: "Ela Motors PNG"          },
    { assetTag: "MO-VEH-003", assetName: "Isuzu NPR Truck",                       categoryId: categoryMap["Vehicles & Transport"]!,  status: "under_maintenance" as const, condition: "fair" as const,      provinceId: provinceMap["MO"]!,  districtId: laeDistId, facilityId: lahq,    brand: "Isuzu",       model: "NPR 70",                purchaseCost: "95000",   supplier: "ASCO Motors"             },
    { assetTag: "MO-FUR-001", assetName: "Executive Office Desk Set",             categoryId: categoryMap["Office Furniture"]!,      status: "active" as const,            condition: "good" as const,      provinceId: provinceMap["MO"]!,  districtId: laeDistId, facilityId: lahq,                                            purchaseCost: "2800",    supplier: "Pacific Office Supplies" },
    { assetTag: "MO-FUR-002", assetName: "Conference Table (12-seater)",          categoryId: categoryMap["Office Furniture"]!,      status: "active" as const,            condition: "excellent" as const, provinceId: provinceMap["MO"]!,  districtId: laeDistId, facilityId: lahq,                                            purchaseCost: "4500"                                        },
    { assetTag: "MO-MED-001", assetName: "Passport Document Scanner (Lae)",       categoryId: categoryMap["Passport & Document Production"]!, status: "active" as const,            condition: "good" as const,      provinceId: provinceMap["MO"]!,  districtId: laeDistId, facilityId: angau,   brand: "3M",          model: "AT9000 Mk2",            purchaseCost: "18000",   supplier: "Datec PNG Ltd"           },
    { assetTag: "MO-MED-002", assetName: "Biometric Fingerprint Reader (Lae)",    categoryId: categoryMap["Biometric & Identity Capture"]!,   status: "active" as const,            condition: "excellent" as const, provinceId: provinceMap["MO"]!,  districtId: laeDistId, facilityId: angau,   brand: "IDEMIA",      model: "MorphoSmart 1300",      purchaseCost: "12000",   supplier: "IDEMIA Australia"        },
    { assetTag: "MO-MED-003", assetName: "Border Stamp Set — Entry/Exit (Lae)",   categoryId: categoryMap["Border Control Equipment"]!,        status: "missing" as const,           condition: "fair" as const,      provinceId: provinceMap["MO"]!,  districtId: laeDistId, facilityId: angau,                                           purchaseCost: "4500"                                        },
    { assetTag: "WHP-VEH-001",assetName: "Toyota Hilux Double Cab",               categoryId: categoryMap["Vehicles & Transport"]!,  status: "active" as const,            condition: "excellent" as const, provinceId: provinceMap["WHP"]!, districtId: mthDistId, facilityId: mthq,    brand: "Toyota",      model: "Hilux DC",              purchaseCost: "72000",   supplier: "Ela Motors PNG",         purchaseDate: "2024-03-01" },
    { assetTag: "WHP-VEH-002",assetName: "Ford Ranger 4WD",                       categoryId: categoryMap["Vehicles & Transport"]!,  status: "active" as const,            condition: "good" as const,      provinceId: provinceMap["WHP"]!, districtId: mthDistId, facilityId: mthq,    brand: "Ford",        model: "Ranger XLT",            purchaseCost: "68000"                                       },
    { assetTag: "WHP-ICT-001",assetName: "HP Desktop Computer Set",               categoryId: categoryMap["ICT Equipment"]!,         status: "active" as const,            condition: "good" as const,      provinceId: provinceMap["WHP"]!, districtId: mthDistId, facilityId: mthq,    brand: "HP",                          purchaseCost: "2800"                                        },
    { assetTag: "WHP-ICT-002",assetName: "Projector Epson EB-X51",                categoryId: categoryMap["ICT Equipment"]!,         status: "active" as const,            condition: "fair" as const,      provinceId: provinceMap["WHP"]!, districtId: mthDistId, facilityId: mthq,    brand: "Epson",       model: "EB-X51",                purchaseCost: "1500"                                        },
    { assetTag: "WHP-MED-001",assetName: "Passport Document Scanner (Mt Hagen)",  categoryId: categoryMap["Passport & Document Production"]!, status: "active" as const,            condition: "good" as const,      provinceId: provinceMap["WHP"]!, districtId: mthDistId, facilityId: mthHosp, brand: "3M",          model: "AT9000 Mk2",            purchaseCost: "18000"                                       },
    { assetTag: "WHP-MED-002",assetName: "Biometric Capture Workstation (Mt Hagen)",categoryId: categoryMap["Biometric & Identity Capture"]!, status: "active" as const,            condition: "excellent" as const, provinceId: provinceMap["WHP"]!, districtId: mthDistId, facilityId: mthHosp, brand: "IDEMIA",      model: "MorphoWave",            purchaseCost: "45000"                                       },
    { assetTag: "WHP-FUR-001",assetName: "Reception Desk Set",                    categoryId: categoryMap["Office Furniture"]!,      status: "active" as const,            condition: "good" as const,      provinceId: provinceMap["WHP"]!, districtId: mthDistId, facilityId: mthq,                                            purchaseCost: "3200"                                        },
    { assetTag: "WHP-HM-001", assetName: "Backup Diesel Generator (Mt Hagen)",    categoryId: categoryMap["Buildings & Infrastructure"]!, status: "active" as const,           condition: "fair" as const,      provinceId: provinceMap["WHP"]!, districtId: mthDistId, facilityId: mthq,    brand: "Caterpillar", model: "DE110E0",               purchaseCost: "65000"                                       },
    { assetTag: "NCD-VEH-001",assetName: "Toyota Prado TX",                       categoryId: categoryMap["Vehicles & Transport"]!,  status: "active" as const,            condition: "excellent" as const, provinceId: provinceMap["NCD"]!, districtId: ncdNEId,   facilityId: waigani, brand: "Toyota",      model: "Land Cruiser Prado TX", purchaseCost: "92000",                                       purchaseDate: "2024-07-15" },
    { assetTag: "NCD-VEH-002",assetName: "Mazda BT-50 Pick-up",                   categoryId: categoryMap["Vehicles & Transport"]!,  status: "active" as const,            condition: "good" as const,      provinceId: provinceMap["NCD"]!, districtId: ncdNEId,   facilityId: waigani, brand: "Mazda",       model: "BT-50",                 purchaseCost: "62000"                                       },
    { assetTag: "NCD-ICT-001",assetName: "Apple MacBook Pro 14-inch",             categoryId: categoryMap["ICT Equipment"]!,         status: "active" as const,            condition: "excellent" as const, provinceId: provinceMap["NCD"]!, districtId: ncdNEId,   facilityId: waigani, brand: "Apple",       model: "MacBook Pro M3",        purchaseCost: "5500"                                        },
    { assetTag: "NCD-ICT-002",assetName: "Samsung 27-inch Monitor x5",            categoryId: categoryMap["ICT Equipment"]!,         status: "active" as const,            condition: "good" as const,      provinceId: provinceMap["NCD"]!, districtId: ncdNEId,   facilityId: waigani, brand: "Samsung",                     purchaseCost: "3500"                                        },
    { assetTag: "NCD-COM-001",assetName: "Motorola Walkie-Talkie Set (10 units)", categoryId: categoryMap["Communication Equipment"]!,status: "active" as const,            condition: "good" as const,      provinceId: provinceMap["NCD"]!, districtId: ncdNEId,   facilityId: waigani, brand: "Motorola",                    purchaseCost: "8500"                                        },
    { assetTag: "NCD-MED-001",assetName: "Passport Personalisation Press (NCD)",  categoryId: categoryMap["Passport & Document Production"]!, status: "active" as const,            condition: "good" as const,      provinceId: provinceMap["NCD"]!, districtId: ncdNEId,   facilityId: pmgh,    brand: "IDEMIA",      model: "MorphoPass PP",         purchaseCost: "180000",                                      purchaseDate: "2023-01-01" },
    { assetTag: "NCD-MED-002",assetName: "Biometric Capture Workstation (NCD)",   categoryId: categoryMap["Biometric & Identity Capture"]!,   status: "active" as const,            condition: "excellent" as const, provinceId: provinceMap["NCD"]!, districtId: ncdNEId,   facilityId: pmgh,    brand: "IDEMIA",      model: "MorphoWave",            purchaseCost: "45000"                                       },
    { assetTag: "NCD-MED-003",assetName: "Border Stamp Set — Entry/Exit (NCD)",   categoryId: categoryMap["Border Control Equipment"]!,        status: "missing" as const,           condition: "good" as const,      provinceId: provinceMap["NCD"]!, districtId: ncdNEId,   facilityId: pmgh,                                            purchaseCost: "4500"                                        },
    { assetTag: "NCD-FUR-001",assetName: "Boardroom Furniture Set",               categoryId: categoryMap["Office Furniture"]!,      status: "active" as const,            condition: "excellent" as const, provinceId: provinceMap["NCD"]!, districtId: ncdNEId,   facilityId: waigani,                                         purchaseCost: "18000"                                       },
    { assetTag: "NCD-HM-001", assetName: "Caterpillar Generator 250KVA",          categoryId: categoryMap["Buildings & Infrastructure"]!, status: "active" as const,           condition: "good" as const,      provinceId: provinceMap["NCD"]!, districtId: ncdNEId,   facilityId: waigani, brand: "Caterpillar", model: "C9.3B",                 purchaseCost: "285000"                                      },
    { assetTag: "NCD-COM-002",assetName: "Satellite Communication System",        categoryId: categoryMap["Communication Equipment"]!,status: "active" as const,            condition: "good" as const,      provinceId: provinceMap["NCD"]!, districtId: ncdNEId,   facilityId: waigani,                                         purchaseCost: "45000"                                       },
    { assetTag: "NCD-BLD-001",assetName: "Waigani Secretariat Building",          categoryId: categoryMap["Buildings & Infrastructure"]!, status: "active" as const,       condition: "good" as const,      provinceId: provinceMap["NCD"]!, districtId: ncdNEId,   facilityId: waigani,                                         purchaseCost: "12000000",                                    purchaseDate: "2010-01-01" },
  ];

  for (const a of assetRows) {
    await db.insert(assets)
      .values({ ...a, createdBy: morobeAdminId })
      .onConflictDoUpdate({ target: assets.assetTag, set: { assetName: a.assetName, status: a.status } });
  }
  logger.info({ count: assetRows.length }, "Auto-seed: assets");

  // ── NOTIFICATIONS ────────────────────────────────────────────────────────────
  await db.insert(notifications).values([
    { userId: morobeAdminId,                    title: "Welcome to NPAMS",                message: "Your Morobe Provincial Asset Registry is now active. Start registering assets today.", readStatus: false },
    { userId: morobeAdminId,                    title: "Asset MO-MED-003 Reported Missing",message: "Border Stamp Set — Entry/Exit assigned to ICSA Lae Regional Office has been flagged as missing. Please investigate.", readStatus: false },
    { userId: userMap["whp.admin@npams.gov.pg"],title: "Welcome to NPAMS",                message: "Your Western Highlands Provincial Asset Registry is now active.", readStatus: false },
    { userId: userMap["ncd.admin@npams.gov.pg"],title: "Welcome to NPAMS",                message: "Your National Capital District Asset Registry is now active.", readStatus: false },
  ]).onConflictDoNothing();

  logger.info("Auto-seed: initial data complete — base demo users, all PNG districts, one office per district, and demo assets seeded; non-immigration facilities (hospitals/schools/health centres) are no longer generated and are pruned on startup if present.");
}

async function seedAgencies(): Promise<void> {
  const [tenant] = await db
    .insert(tenants)
    .values({ name: "Papua New Guinea Government", code: "PNG" })
    .onConflictDoUpdate({ target: tenants.code, set: { name: "Papua New Guinea Government" } })
    .returning();

  // Ensure the Agency Admin role exists (with new "agency" scope level)
  const [agencyRole] = await db
    .insert(roles)
    .values({
      roleName: "Agency Admin",
      description: "Full access within agency / parastatal",
      scopeLevel: "agency" as const,
    })
    .onConflictDoUpdate({
      target: roles.roleName,
      set: { description: "Full access within agency / parastatal", scopeLevel: "agency" as const },
    })
    .returning();

  // ── AGENCIES ────────────────────────────────────────────────────────────────
  // Logos live at /agencies/{code}.svg (placeholder emblems — replace with real logos when ready)
  const agencyData = [
    { agencyCode: "PNGICA",    agencyName: "PNG Immigration & Citizenship Authority", agencyType: "Authority",      logoUrl: "/agencies/pngica.png",    themeAccentColor: "#0F4C81", flagColors: ["#0F4C81", "#FFFFFF"] },
    { agencyCode: "OMBUDSMAN", agencyName: "Ombudsman Commission",                    agencyType: "Commission",     logoUrl: "/agencies/ombudsman.jpg", themeAccentColor: "#5B2C6F", flagColors: ["#5B2C6F", "#FFD700"] },
    { agencyCode: "RPNGC",     agencyName: "Royal Papua New Guinea Constabulary",     agencyType: "Police",         logoUrl: "/agencies/rpngc.svg",     themeAccentColor: "#003366", flagColors: ["#003366", "#FFD700"] },
    { agencyCode: "PNGDF",     agencyName: "Papua New Guinea Defence Force",          agencyType: "Defence",        logoUrl: "/agencies/pngdf.svg",     themeAccentColor: "#1B4332", flagColors: ["#1B4332", "#FFD700"] },
    { agencyCode: "PNGCS",     agencyName: "Papua New Guinea Customs Service",        agencyType: "Service",        logoUrl: "/agencies/customs.svg",   themeAccentColor: "#7B1F1F", flagColors: ["#7B1F1F", "#FFD700"] },
    { agencyCode: "IRC",       agencyName: "Internal Revenue Commission",             agencyType: "Commission",     logoUrl: "/agencies/irc.svg",       themeAccentColor: "#0E5C2F", flagColors: ["#0E5C2F", "#FFFFFF"] },
    { agencyCode: "TREASURY",  agencyName: "Department of Treasury",                  agencyType: "Department",     logoUrl: "/agencies/treasury.svg",  themeAccentColor: "#1A3A5C", flagColors: ["#1A3A5C", "#D4AF37"] },
  ];

  const agencyMap: Record<string, string> = {};
  for (const a of agencyData) {
    const [row] = await db
      .insert(agencies)
      .values({ ...a, tenantId: tenant.id })
      .onConflictDoUpdate({
        target: agencies.agencyCode,
        set: {
          agencyName: a.agencyName,
          agencyType: a.agencyType,
          logoUrl: a.logoUrl,
          themeAccentColor: a.themeAccentColor,
          flagColors: a.flagColors,
        },
      })
      .returning();
    agencyMap[a.agencyCode] = row.id;
  }
  logger.info({ count: Object.keys(agencyMap).length }, "Auto-seed: agencies");

  // ── AGENCY ADMIN USERS ─────────────────────────────────────────────────────
  const hash = await bcrypt.hash(DEFAULT_PASSWORD, HASH_ROUNDS);
  const agencyUsers = [
    { fullName: "Immigration Admin",  email: "immigration.admin@npams.gov.pg", agencyCode: "PNGICA"    },
    { fullName: "Ombudsman Admin",    email: "ombudsman.admin@npams.gov.pg",   agencyCode: "OMBUDSMAN" },
    { fullName: "Police Admin",       email: "police.admin@npams.gov.pg",      agencyCode: "RPNGC"     },
    { fullName: "Defence Admin",      email: "defence.admin@npams.gov.pg",     agencyCode: "PNGDF"     },
    { fullName: "Customs Admin",      email: "customs.admin@npams.gov.pg",     agencyCode: "PNGCS"     },
    { fullName: "IRC Admin",          email: "irc.admin@npams.gov.pg",         agencyCode: "IRC"       },
    { fullName: "Treasury Admin",     email: "treasury.admin@npams.gov.pg",    agencyCode: "TREASURY"  },
  ];

  for (const u of agencyUsers) {
    const existing = await db.select().from(users).where(eq(users.email, u.email)).limit(1);
    let userId: string;
    if (existing.length > 0) {
      userId = existing[0].id;
    } else {
      const [row] = await db
        .insert(users)
        .values({ fullName: u.fullName, email: u.email, passwordHash: hash })
        .returning();
      userId = row.id;
    }
    await db.insert(userRoles).values({ userId, roleId: agencyRole.id }).onConflictDoNothing();
    await db
      .insert(userScope)
      .values({ userId, agencyId: agencyMap[u.agencyCode]! })
      .onConflictDoUpdate({ target: userScope.userId, set: { agencyId: agencyMap[u.agencyCode]!, provinceId: null } });
  }
  logger.info({ count: agencyUsers.length }, "Auto-seed: agency users");
}

// ── ICSA presence sites ────────────────────────────────────────────────────
// Idempotent: inserts the curated ICSA presence facility list (with GPS) into
// the right districts. Updates GPS / facility_type if the row already exists.
async function seedIcaPresenceFacilities(): Promise<void> {
  const allDistricts = await db.select({ id: districts.id, code: districts.districtCode }).from(districts);
  const districtMap: Record<string, string> = {};
  for (const d of allDistricts) if (d.code) districtMap[d.code] = d.id;

  let upserted = 0;
  for (const site of ICA_PRESENCE_SITES) {
    const districtId = districtMap[site.districtCode];
    if (!districtId) {
      logger.warn({ site }, "Auto-seed: ICSA site district missing — skipping");
      continue;
    }
    const [row] = await db
      .insert(facilities)
      .values({
        districtId,
        facilityName: site.facilityName,
        facilityType: site.facilityType,
        address: site.address,
        gpsLatitude: site.lat,
        gpsLongitude: site.lng,
      })
      .onConflictDoNothing()
      .returning({ id: facilities.id });
    if (row) {
      upserted++;
    } else {
      // Already exists — backfill GPS + type + address if any are missing/empty
      await db
        .update(facilities)
        .set({
          facilityType: site.facilityType,
          address: site.address,
          gpsLatitude: site.lat,
          gpsLongitude: site.lng,
        })
        .where(and(eq(facilities.districtId, districtId), eq(facilities.facilityName, site.facilityName)));
    }
  }
  logger.info({ inserted: upserted, total: ICA_PRESENCE_SITES.length }, "Auto-seed: ICSA presence facilities");
}

// ── Prune non-immigration facilities ───────────────────────────────────────
// NPAMS for ICSA is an immigration asset register. Sweep out hospitals,
// health centres, schools and other non-immigration legacy demo facilities
// that may have been seeded by older builds. If a stray facility still has
// records attached (assets, users, stock, purchase requests, audit
// assignments) reassign them to the nearest ICSA presence facility in the
// same district, then same province, then ICSA Konedobu HQ — and only then
// delete the empty facility. Idempotent: a fully-clean DB is a no-op.
const NON_IMMIGRATION_FACILITY_TYPES = [
  "Hospital",
  "Health Centre",
  "School",
  "University",
  "Police Station",
  "Court House",
  "Jail / Correctional",
  "Power Station",
  "Water Treatment",
];
// Legacy demo facilities (Government Office type) that pre-date the ICSA
// pivot and should also be removed if they linger in dev databases.
const DEPRECATED_LEGACY_FACILITY_NAMES = [
  "Lae Provincial Headquarters",
  "Mt Hagen Provincial Headquarters",
  "Waigani Government Precinct",
  "Lae City Authority Office",
  // NOTE: do NOT add "Huon Gulf District Office" here — it now collides
  // with the generic `${districtName} Office` fallback rows we still seed
  // per district. Removing it would wipe a legitimate district fallback.
  "Dei District Administration",
  "NCD City Hall",
];
const NON_IMMIGRATION_NAME_REGEX = /(General Hospital|Health Centre|Secondary School)$/;

async function pruneNonImmigrationFacilities(): Promise<void> {
  // Facility pruning disabled to preserve custom facilities and support generic business/agency organizations.
  return;
}

// Maps existing PNGICA-* asset_tag → preferred ICSA presence facility name.
// Backfills facilityId where it is currently null so map pins resolve.
const ICA_ASSET_TAG_TO_SITE: Record<string, string> = {
  "PNGICA-BLD-001": "ICSA Konedobu Headquarters",
  "PNGICA-BLD-002": "ICSA Jacksons Airport Immigration",
  "PNGICA-BLD-003": "ICSA Vanimo Border Post",
  "PNGICA-BLD-004": "ICSA Wutung Border Crossing",
  "PNGICA-BLD-005": "ICSA Lae Regional Office",
  "PNGICA-VEH-001": "ICSA Konedobu Headquarters",
  "PNGICA-VEH-002": "ICSA Vanimo Border Post",
  "PNGICA-VEH-003": "ICSA Wutung Border Crossing",
  "PNGICA-VEH-004": "ICSA Konedobu Headquarters",
  "PNGICA-VEH-005": "ICSA Konedobu Headquarters",
  "PNGICA-VEH-006": "ICSA Lae Regional Office",
  "PNGICA-VEH-007": "ICSA Vanimo Border Post",
  "PNGICA-OFF-001": "ICSA Konedobu Headquarters",
  "PNGICA-OFF-002": "ICSA Konedobu Headquarters",
  "PNGICA-OFF-003": "ICSA Konedobu Headquarters",
  "PNGICA-OFF-004": "ICSA Konedobu Headquarters",
  "PNGICA-OFF-005": "ICSA Konedobu Headquarters",
  "PNGICA-ICT-001": "ICSA Konedobu Headquarters",
  "PNGICA-ICT-002": "ICSA Konedobu Headquarters",
  "PNGICA-ICT-003": "ICSA Konedobu Headquarters",
  "PNGICA-ICT-004": "ICSA Konedobu Headquarters",
  "PNGICA-ICT-005": "ICSA Jacksons Airport Immigration",
  "PNGICA-ICT-006": "ICSA Jacksons Airport Immigration",
  "PNGICA-ICT-007": "ICSA Jacksons Airport Immigration",
  "PNGICA-ICT-008": "ICSA Vanimo Border Post",
  "PNGICA-ICT-009": "ICSA Konedobu Headquarters",
  "PNGICA-ICT-010": "ICSA Konedobu Headquarters",
  "PNGICA-ICT-011": "ICSA Konedobu Headquarters",
  "PNGICA-ICT-012": "ICSA Konedobu Headquarters",
  "PNGICA-ICT-013": "ICSA Konedobu Headquarters",
  "PNGICA-ICT-014": "ICSA Vanimo Border Post",
  "PNGICA-COM-001": "ICSA Konedobu Headquarters",
  "PNGICA-COM-002": "ICSA Vanimo Border Post",
  "PNGICA-COM-003": "ICSA Wutung Border Crossing",
};

async function linkIcaAssetsToFacilities(): Promise<void> {
  const [ica] = await db.select({ id: agencies.id }).from(agencies).where(eq(agencies.agencyCode, "PNGICA")).limit(1);
  if (!ica) return;

  const siteRows = await db
    .select({ id: facilities.id, name: facilities.facilityName })
    .from(facilities)
    .where(inArray(facilities.facilityName, Object.values(ICA_ASSET_TAG_TO_SITE)));
  const siteIdByName: Record<string, string> = {};
  for (const r of siteRows) siteIdByName[r.name] = r.id;

  let updated = 0;
  for (const [assetTag, siteName] of Object.entries(ICA_ASSET_TAG_TO_SITE)) {
    const facilityId = siteIdByName[siteName];
    if (!facilityId) continue;
    const result = await db
      .update(assets)
      .set({ facilityId })
      .where(and(eq(assets.assetTag, assetTag), eq(assets.agencyId, ica.id), isNull(assets.facilityId)))
      .returning({ id: assets.id });
    if (result.length > 0) updated++;
  }
  if (updated > 0) logger.info({ updated }, "Auto-seed: linked ICSA assets → presence facilities");
}

// Idempotently inserts the four ICSA-specific asset categories on every boot.
// `seedInitialData()` only runs on an empty database, so DBs that pre-date
// task #80 (when these categories were added) never get them. This top-up
// fills that gap so the additional asset rows below can resolve their
// `categoryId` and actually insert.
async function topUpIcsaAssetCategories(): Promise<void> {
  const icsaCats: { name: string; code: string }[] = [
    { name: "Passport & Document Production", code: "PDP" },
    { name: "Biometric & Identity Capture",   code: "BIO" },
    { name: "Border Control Equipment",       code: "BRD" },
    { name: "Uniforms & Accoutrements",       code: "UNI" },
  ];
  let inserted = 0;
  for (const c of icsaCats) {
    const [row] = await db
      .insert(assetCategories)
      .values({ categoryName: c.name, categoryCode: c.code })
      .onConflictDoNothing()
      .returning({ id: assetCategories.id });
    if (row) inserted++;
  }
  if (inserted > 0) logger.info({ inserted }, "Auto-seed: ICSA asset categories topped up");
}

// Adds new ICSA assets distributed across regional offices, sea ports and
// border posts so map pins appear at multiple locations beyond HQ.
async function seedAdditionalIcaAssets(): Promise<void> {
  const [ica] = await db.select({ id: agencies.id }).from(agencies).where(eq(agencies.agencyCode, "PNGICA")).limit(1);
  if (!ica) return;

  const cats = await db.select({ id: assetCategories.id, categoryName: assetCategories.categoryName }).from(assetCategories);
  const catMap: Record<string, string> = {};
  for (const c of cats) catMap[c.categoryName] = c.id;

  const siteRows = await db
    .select({ id: facilities.id, name: facilities.facilityName })
    .from(facilities)
    .where(inArray(facilities.facilityName, ICA_PRESENCE_SITES.map((s) => s.facilityName)));
  const siteIdByName: Record<string, string> = {};
  for (const r of siteRows) siteIdByName[r.name] = r.id;

  type ExtraAsset = {
    assetTag: string; assetName: string; categoryName: string;
    serialNumber?: string; brand?: string; model?: string;
    purchaseDate: string; purchaseCost: string; supplier: string;
    usefulLifeYears: number;
    status: "active" | "missing" | "under_maintenance" | "disposed";
    condition: "excellent" | "good" | "fair" | "poor";
    salvageValue: string; notes: string;
    siteName: string;
  };
  const extras: ExtraAsset[] = [
    // Mt Hagen Regional Office
    { assetTag: "PNGICA-BLD-006", assetName: "Mt Hagen Regional Office Building", categoryName: "Buildings & Infrastructure", serialNumber: "PNGICA-MTH-2017", purchaseDate: "2017-04-18", purchaseCost: "1400000", supplier: "Hebou Constructions Ltd", usefulLifeYears: 40, status: "active", condition: "good", salvageValue: "140000", notes: "Mt Hagen regional immigration office", siteName: "ICSA Mt Hagen Regional Office" },
    { assetTag: "PNGICA-VEH-008", assetName: "Toyota Hilux Dual Cab",             categoryName: "Vehicles & Transport",       serialNumber: "MR0FZ29G801234570", brand: "Toyota", model: "Hilux SR5", purchaseDate: "2022-05-12", purchaseCost: "138000", supplier: "Ela Motors PNG",  usefulLifeYears: 8, status: "active", condition: "good", salvageValue: "13800", notes: "Mt Hagen field operations vehicle", siteName: "ICSA Mt Hagen Regional Office" },
    { assetTag: "PNGICA-ICT-015", assetName: "ePassport Reader",                  categoryName: "Border Control Equipment",   serialNumber: "3M-CR100-MTH-001", brand: "3M",     model: "CR100M",   purchaseDate: "2022-09-01", purchaseCost: "8500",   supplier: "Datec PNG Ltd",   usefulLifeYears: 7, status: "active", condition: "good", salvageValue: "850", notes: "Mt Hagen enrolment desk", siteName: "ICSA Mt Hagen Regional Office" },
    // Kokopo Regional Office
    { assetTag: "PNGICA-BLD-007", assetName: "Kokopo Regional Office",            categoryName: "Buildings & Infrastructure", serialNumber: "PNGICA-KOK-2019", purchaseDate: "2019-08-05", purchaseCost: "1300000", supplier: "Curtain Bros",          usefulLifeYears: 40, status: "active", condition: "good", salvageValue: "130000", notes: "Kokopo regional immigration office, ENB", siteName: "ICSA Kokopo Regional Office" },
    { assetTag: "PNGICA-ICT-016", assetName: "Biometric Capture Station",         categoryName: "Biometric & Identity Capture", serialNumber: "MORPHO-BIO-KOK-001", brand: "IDEMIA", model: "MorphoWave", purchaseDate: "2023-01-20", purchaseCost: "45000", supplier: "IDEMIA Australia", usefulLifeYears: 8, status: "active", condition: "excellent", salvageValue: "4500", notes: "Kokopo passport biometric station", siteName: "ICSA Kokopo Regional Office" },
    { assetTag: "PNGICA-VEH-009", assetName: "Toyota Hilux Single Cab",           categoryName: "Vehicles & Transport",       serialNumber: "MR0CZ29G601234571", brand: "Toyota", model: "Hilux Workmate", purchaseDate: "2021-03-15", purchaseCost: "82000", supplier: "Ela Motors PNG", usefulLifeYears: 8, status: "active", condition: "good", salvageValue: "8200", notes: "Kokopo logistics vehicle", siteName: "ICSA Kokopo Regional Office" },
    // Madang Regional Office
    { assetTag: "PNGICA-BLD-008", assetName: "Madang Regional Office",            categoryName: "Buildings & Infrastructure", serialNumber: "PNGICA-MAD-2020", purchaseDate: "2020-02-10", purchaseCost: "1250000", supplier: "Hornibrook NGI",        usefulLifeYears: 40, status: "active", condition: "good", salvageValue: "125000", notes: "Madang regional immigration office", siteName: "ICSA Madang Regional Office" },
    { assetTag: "PNGICA-ICT-017", assetName: "ePassport Reader",                  categoryName: "Border Control Equipment",   serialNumber: "3M-CR100-MAD-001", brand: "3M",     model: "CR100M",   purchaseDate: "2021-12-05", purchaseCost: "8500",  supplier: "Datec PNG Ltd",   usefulLifeYears: 7, status: "active", condition: "fair", salvageValue: "850", notes: "Madang enrolment desk", siteName: "ICSA Madang Regional Office" },
    // Kiunga Border Office
    { assetTag: "PNGICA-BLD-009", assetName: "Kiunga Border Office",              categoryName: "Buildings & Infrastructure", serialNumber: "PNGICA-KIU-2018", purchaseDate: "2018-11-30", purchaseCost: "950000",  supplier: "Curtain Bros",          usefulLifeYears: 40, status: "active", condition: "fair", salvageValue: "95000",  notes: "Kiunga land border office (PNG–Indonesia)", siteName: "ICSA Kiunga Border Office" },
    { assetTag: "PNGICA-COM-004", assetName: "Iridium Satellite Phone",           categoryName: "Communication Equipment",    serialNumber: "IRID-9555-003",   brand: "Iridium", model: "Extreme 9575", purchaseDate: "2022-04-10", purchaseCost: "3500", supplier: "Daltron PNG",     usefulLifeYears: 7, status: "active", condition: "good", salvageValue: "350", notes: "Kiunga emergency comms", siteName: "ICSA Kiunga Border Office" },
    // Daru Sea Port
    { assetTag: "PNGICA-BLD-010", assetName: "Daru Sea Port Office",              categoryName: "Buildings & Infrastructure", serialNumber: "PNGICA-DAR-2019", purchaseDate: "2019-05-22", purchaseCost: "850000",  supplier: "Hornibrook NGI",        usefulLifeYears: 40, status: "active", condition: "good", salvageValue: "85000",  notes: "Daru sea port office", siteName: "ICSA Daru Sea Port Office" },
    { assetTag: "PNGICA-ICT-018", assetName: "ePassport Reader",                  categoryName: "Border Control Equipment",   serialNumber: "3M-CR100-DAR-001", brand: "3M",     model: "CR100M",   purchaseDate: "2022-06-18", purchaseCost: "8500",  supplier: "Datec PNG Ltd",   usefulLifeYears: 7, status: "active", condition: "good", salvageValue: "850", notes: "Daru sea port immigration desk", siteName: "ICSA Daru Sea Port Office" },
    // Lae Sea Port
    { assetTag: "PNGICA-BLD-011", assetName: "Lae Sea Port Office",               categoryName: "Buildings & Infrastructure", serialNumber: "PNGICA-LAS-2018", purchaseDate: "2018-07-15", purchaseCost: "1100000", supplier: "Hebou Constructions Ltd",usefulLifeYears: 40, status: "active", condition: "good", salvageValue: "110000", notes: "Lae main wharf immigration office", siteName: "ICSA Lae Sea Port Office" },
    { assetTag: "PNGICA-ICT-019", assetName: "Biometric Capture Station",         categoryName: "Biometric & Identity Capture", serialNumber: "MORPHO-BIO-LAS-001", brand: "IDEMIA", model: "MorphoWave", purchaseDate: "2023-03-08", purchaseCost: "45000", supplier: "IDEMIA Australia", usefulLifeYears: 8, status: "active", condition: "excellent", salvageValue: "4500", notes: "Lae sea port crew documentation station", siteName: "ICSA Lae Sea Port Office" },
    // Rabaul Sea Port
    { assetTag: "PNGICA-BLD-012", assetName: "Rabaul Sea Port Office",            categoryName: "Buildings & Infrastructure", serialNumber: "PNGICA-RAB-2020", purchaseDate: "2020-10-12", purchaseCost: "950000",  supplier: "Curtain Bros",          usefulLifeYears: 40, status: "active", condition: "good", salvageValue: "95000",  notes: "Rabaul sea port immigration office", siteName: "ICSA Rabaul Sea Port Office" },
    // Alotau Sea Port
    { assetTag: "PNGICA-BLD-013", assetName: "Alotau Sea Port Office",            categoryName: "Buildings & Infrastructure", serialNumber: "PNGICA-ALO-2021", purchaseDate: "2021-02-25", purchaseCost: "880000",  supplier: "Hornibrook NGI",        usefulLifeYears: 40, status: "active", condition: "good", salvageValue: "88000",  notes: "Alotau sea port immigration office", siteName: "ICSA Alotau Sea Port Office" },
    // Kavieng Sea Port
    { assetTag: "PNGICA-BLD-014", assetName: "Kavieng Sea Port Office",           categoryName: "Buildings & Infrastructure", serialNumber: "PNGICA-KAV-2019", purchaseDate: "2019-12-01", purchaseCost: "830000",  supplier: "Hornibrook NGI",        usefulLifeYears: 40, status: "active", condition: "fair", salvageValue: "83000", notes: "Kavieng sea port immigration office", siteName: "ICSA Kavieng Sea Port Office" },
    { assetTag: "PNGICA-COM-005", assetName: "Motorola APX 4500 Two-Way Radio Set (10 units)", categoryName: "Communication Equipment", serialNumber: "MOTO-APX-KAV-2023", brand: "Motorola", model: "APX 4500", purchaseDate: "2023-07-12", purchaseCost: "26000", supplier: "Datec PNG Ltd", usefulLifeYears: 8, status: "active", condition: "excellent", salvageValue: "2600", notes: "Kavieng port comms set (10 units)", siteName: "ICSA Kavieng Sea Port Office" },

    // ── Passport & Document Production (PDP) — distributed nationally ──
    { assetTag: "PNGICA-PDP-001", assetName: "Passport Personalisation Printer", categoryName: "Passport & Document Production", serialNumber: "MAT-QUANTUM-HQ-001", brand: "Matica",   model: "Quantum 3", purchaseDate: "2022-02-14", purchaseCost: "185000", supplier: "Matica Technologies", usefulLifeYears: 8, status: "active",            condition: "excellent", salvageValue: "18500", notes: "HQ central passport personalisation line",        siteName: "ICSA Konedobu Headquarters" },
    { assetTag: "PNGICA-PDP-002", assetName: "Passport Lamination Module",       categoryName: "Passport & Document Production", serialNumber: "MAT-LAM-HQ-001",     brand: "Matica",   model: "LM4000",    purchaseDate: "2022-02-14", purchaseCost: "62000",  supplier: "Matica Technologies", usefulLifeYears: 8, status: "active",            condition: "good",      salvageValue: "6200",  notes: "HQ passport secure lamination module",            siteName: "ICSA Konedobu Headquarters" },
    { assetTag: "PNGICA-PDP-003", assetName: "Document Quality Inspection Booth",categoryName: "Passport & Document Production", serialNumber: "PDP-QC-HQ-001",      brand: "Custom",   model: "QC-Booth",  purchaseDate: "2022-03-01", purchaseCost: "28000",  supplier: "Datec PNG Ltd",       usefulLifeYears: 10, status: "active",          condition: "good",      salvageValue: "2800",  notes: "HQ QC booth — UV/IR document checking",           siteName: "ICSA Konedobu Headquarters" },
    { assetTag: "PNGICA-PDP-004", assetName: "Passport Personalisation Printer", categoryName: "Passport & Document Production", serialNumber: "MAT-QUANTUM-LAE-001",brand: "Matica",   model: "Quantum 2", purchaseDate: "2021-07-20", purchaseCost: "165000", supplier: "Matica Technologies", usefulLifeYears: 8, status: "active",            condition: "good",      salvageValue: "16500", notes: "Lae regional passport printing",                  siteName: "ICSA Lae Regional Office" },
    { assetTag: "PNGICA-PDP-005", assetName: "Passport Personalisation Printer", categoryName: "Passport & Document Production", serialNumber: "MAT-QUANTUM-MTH-001",brand: "Matica",   model: "Quantum 2", purchaseDate: "2021-09-12", purchaseCost: "165000", supplier: "Matica Technologies", usefulLifeYears: 8, status: "under_maintenance", condition: "fair",      salvageValue: "16500", notes: "Mt Hagen printer — feed assembly intermittent",   siteName: "ICSA Mt Hagen Regional Office" },
    { assetTag: "PNGICA-PDP-006", assetName: "Document Shredder (Heavy Duty)",   categoryName: "Passport & Document Production", serialNumber: "HSM-P36-HQ-001",     brand: "HSM",      model: "Pure 740", purchaseDate: "2020-05-10", purchaseCost: "12500",  supplier: "Brian Bell PNG",      usefulLifeYears: 10, status: "active",          condition: "good",      salvageValue: "1250",  notes: "HQ secure shredder for spoiled documents",        siteName: "ICSA Konedobu Headquarters" },

    // ── Biometric & Identity Capture (BIO) — additional stations ──
    { assetTag: "PNGICA-BIO-001", assetName: "Iris & Facial Capture Workstation",categoryName: "Biometric & Identity Capture", serialNumber: "IDEMIA-IRS-HQ-001", brand: "IDEMIA",   model: "MorphoIris", purchaseDate: "2023-04-18", purchaseCost: "62000",  supplier: "IDEMIA Australia",    usefulLifeYears: 8, status: "active",            condition: "excellent", salvageValue: "6200",  notes: "HQ visa biometric enrolment",                     siteName: "ICSA Konedobu Headquarters" },
    { assetTag: "PNGICA-BIO-002", assetName: "Biometric Capture Station",        categoryName: "Biometric & Identity Capture", serialNumber: "MORPHO-BIO-MAD-001",brand: "IDEMIA",   model: "MorphoWave", purchaseDate: "2023-02-20", purchaseCost: "45000",  supplier: "IDEMIA Australia",    usefulLifeYears: 8, status: "active",            condition: "good",      salvageValue: "4500",  notes: "Madang regional biometric station",               siteName: "ICSA Madang Regional Office" },
    { assetTag: "PNGICA-BIO-003", assetName: "Biometric Capture Station",        categoryName: "Biometric & Identity Capture", serialNumber: "MORPHO-BIO-MTH-001",brand: "IDEMIA",   model: "MorphoWave", purchaseDate: "2022-11-08", purchaseCost: "45000",  supplier: "IDEMIA Australia",    usefulLifeYears: 8, status: "active",            condition: "good",      salvageValue: "4500",  notes: "Mt Hagen regional biometric station",             siteName: "ICSA Mt Hagen Regional Office" },
    { assetTag: "PNGICA-BIO-004", assetName: "Biometric Capture Station",        categoryName: "Biometric & Identity Capture", serialNumber: "MORPHO-BIO-VAN-001",brand: "IDEMIA",   model: "MorphoWave", purchaseDate: "2022-09-15", purchaseCost: "45000",  supplier: "IDEMIA Australia",    usefulLifeYears: 8, status: "active",            condition: "fair",      salvageValue: "4500",  notes: "Vanimo border post biometric station",            siteName: "ICSA Vanimo Border Post" },
    { assetTag: "PNGICA-BIO-005", assetName: "Mobile Biometric Kit",             categoryName: "Biometric & Identity Capture", serialNumber: "IDEMIA-MOB-HQ-001", brand: "IDEMIA",   model: "MorphoTablet 2", purchaseDate: "2023-06-05", purchaseCost: "18500",  supplier: "IDEMIA Australia", usefulLifeYears: 6, status: "active",          condition: "excellent", salvageValue: "1850",  notes: "HQ field enrolment kit (laptop + reader)",        siteName: "ICSA Konedobu Headquarters" },
    { assetTag: "PNGICA-BIO-006", assetName: "Mobile Biometric Kit",             categoryName: "Biometric & Identity Capture", serialNumber: "IDEMIA-MOB-LAE-001",brand: "IDEMIA",   model: "MorphoTablet 2", purchaseDate: "2023-06-05", purchaseCost: "18500",  supplier: "IDEMIA Australia", usefulLifeYears: 6, status: "missing",        condition: "good",      salvageValue: "1850",  notes: "Lae mobile kit — flagged missing during outreach",siteName: "ICSA Lae Regional Office" },

    // ── Border Control Equipment (BRD) — readers, gates, scanners ──
    { assetTag: "PNGICA-BRD-001", assetName: "ePassport Reader",                  categoryName: "Border Control Equipment",   serialNumber: "3M-CR100-JAX-001", brand: "3M",       model: "CR100M",         purchaseDate: "2022-01-10", purchaseCost: "8500",   supplier: "Datec PNG Ltd",       usefulLifeYears: 7, status: "active", condition: "good",      salvageValue: "850",  notes: "Jacksons Airport arrivals desk #1",               siteName: "ICSA Jacksons Airport Immigration" },
    { assetTag: "PNGICA-BRD-002", assetName: "ePassport Reader",                  categoryName: "Border Control Equipment",   serialNumber: "3M-CR100-JAX-002", brand: "3M",       model: "CR100M",         purchaseDate: "2022-01-10", purchaseCost: "8500",   supplier: "Datec PNG Ltd",       usefulLifeYears: 7, status: "active", condition: "good",      salvageValue: "850",  notes: "Jacksons Airport arrivals desk #2",               siteName: "ICSA Jacksons Airport Immigration" },
    { assetTag: "PNGICA-BRD-003", assetName: "ePassport Reader",                  categoryName: "Border Control Equipment",   serialNumber: "3M-CR100-JAX-003", brand: "3M",       model: "CR100M",         purchaseDate: "2022-01-10", purchaseCost: "8500",   supplier: "Datec PNG Ltd",       usefulLifeYears: 7, status: "active", condition: "good",      salvageValue: "850",  notes: "Jacksons Airport departures desk #1",             siteName: "ICSA Jacksons Airport Immigration" },
    { assetTag: "PNGICA-BRD-004", assetName: "Automated Border Control eGate",    categoryName: "Border Control Equipment",   serialNumber: "VISIO-EG-JAX-001", brand: "Vision-Box", model: "vb i-match",   purchaseDate: "2023-08-22", purchaseCost: "320000", supplier: "Vision-Box",          usefulLifeYears: 10, status: "active", condition: "excellent", salvageValue: "32000",notes: "Jacksons Airport eGate — pilot lane",             siteName: "ICSA Jacksons Airport Immigration" },
    { assetTag: "PNGICA-BRD-005", assetName: "Document Authentication Scanner",    categoryName: "Border Control Equipment",   serialNumber: "REGULA-7024-JAX",  brand: "Regula",   model: "7024.111",       purchaseDate: "2022-03-14", purchaseCost: "18500",  supplier: "Datec PNG Ltd",       usefulLifeYears: 7, status: "active", condition: "good",      salvageValue: "1850", notes: "Jacksons forensic document scanner",              siteName: "ICSA Jacksons Airport Immigration" },
    { assetTag: "PNGICA-BRD-006", assetName: "Document Authentication Scanner",    categoryName: "Border Control Equipment",   serialNumber: "REGULA-7024-VAN",  brand: "Regula",   model: "7024.111",       purchaseDate: "2022-03-14", purchaseCost: "18500",  supplier: "Datec PNG Ltd",       usefulLifeYears: 7, status: "active", condition: "fair",      salvageValue: "1850", notes: "Vanimo border post forensic scanner",             siteName: "ICSA Vanimo Border Post" },
    { assetTag: "PNGICA-BRD-007", assetName: "Entry/Exit Stamp Set (24 stamps)", categoryName: "Border Control Equipment",   serialNumber: "STAMP-SET-WUT-001",                          purchaseDate: "2024-02-01", purchaseCost: "4200",   supplier: "Stamps & Seals PNG",  usefulLifeYears: 5, status: "active", condition: "good",      salvageValue: "0",    notes: "Wutung crossing stamp inventory",                 siteName: "ICSA Wutung Border Crossing" },
    { assetTag: "PNGICA-BRD-008", assetName: "Entry/Exit Stamp Set (24 stamps)", categoryName: "Border Control Equipment",   serialNumber: "STAMP-SET-KIU-001",                          purchaseDate: "2024-02-01", purchaseCost: "4200",   supplier: "Stamps & Seals PNG",  usefulLifeYears: 5, status: "active", condition: "good",      salvageValue: "0",    notes: "Kiunga border office stamp inventory",            siteName: "ICSA Kiunga Border Office" },
    { assetTag: "PNGICA-BRD-009", assetName: "Handheld Metal Detector",            categoryName: "Border Control Equipment",   serialNumber: "GAR-SHTH-JAX-001", brand: "Garrett",  model: "Super Scanner",  purchaseDate: "2021-06-12", purchaseCost: "650",    supplier: "Brian Bell PNG",      usefulLifeYears: 8, status: "active", condition: "good",      salvageValue: "65",   notes: "Jacksons secondary screening wand",               siteName: "ICSA Jacksons Airport Immigration" },
    { assetTag: "PNGICA-BRD-010", assetName: "Border CCTV Camera (PTZ)",          categoryName: "Border Control Equipment",   serialNumber: "HIK-PTZ-WUT-001",  brand: "Hikvision",model: "DS-2DE5425IW",   purchaseDate: "2022-08-30", purchaseCost: "3800",   supplier: "Daltron PNG",         usefulLifeYears: 7, status: "active", condition: "good",      salvageValue: "380",  notes: "Wutung crossing perimeter PTZ camera",            siteName: "ICSA Wutung Border Crossing" },

    // ── Uniforms & Accoutrements (UNI) — issued kit by site ──
    { assetTag: "PNGICA-UNI-001", assetName: "Officer Service Uniform Set (50 sets)", categoryName: "Uniforms & Accoutrements", serialNumber: "UNI-HQ-BATCH-2024-Q1",                  purchaseDate: "2024-01-25", purchaseCost: "22500",  supplier: "Pacific Industries Ltd", usefulLifeYears: 4, status: "active", condition: "good",      salvageValue: "0",    notes: "HQ Q1-2024 uniform issue (50 sets)",              siteName: "ICSA Konedobu Headquarters" },
    { assetTag: "PNGICA-UNI-002", assetName: "Officer Service Uniform Set (30 sets)", categoryName: "Uniforms & Accoutrements", serialNumber: "UNI-LAE-BATCH-2024-Q1",                 purchaseDate: "2024-01-25", purchaseCost: "13500",  supplier: "Pacific Industries Ltd", usefulLifeYears: 4, status: "active", condition: "good",      salvageValue: "0",    notes: "Lae regional Q1-2024 uniform issue (30 sets)",    siteName: "ICSA Lae Regional Office" },
    { assetTag: "PNGICA-UNI-003", assetName: "Officer Service Uniform Set (25 sets)", categoryName: "Uniforms & Accoutrements", serialNumber: "UNI-MTH-BATCH-2024-Q1",                 purchaseDate: "2024-01-25", purchaseCost: "11250",  supplier: "Pacific Industries Ltd", usefulLifeYears: 4, status: "active", condition: "good",      salvageValue: "0",    notes: "Mt Hagen Q1-2024 uniform issue (25 sets)",        siteName: "ICSA Mt Hagen Regional Office" },
    { assetTag: "PNGICA-UNI-004", assetName: "Officer Service Uniform Set (20 sets)", categoryName: "Uniforms & Accoutrements", serialNumber: "UNI-KOK-BATCH-2024-Q1",                 purchaseDate: "2024-01-25", purchaseCost: "9000",   supplier: "Pacific Industries Ltd", usefulLifeYears: 4, status: "active", condition: "good",      salvageValue: "0",    notes: "Kokopo Q1-2024 uniform issue (20 sets)",          siteName: "ICSA Kokopo Regional Office" },
    { assetTag: "PNGICA-UNI-005", assetName: "Border Officer Tactical Vest (15 units)",categoryName: "Uniforms & Accoutrements", serialNumber: "UNI-VAN-VEST-2024",                     purchaseDate: "2024-03-12", purchaseCost: "7500",   supplier: "Pacific Industries Ltd", usefulLifeYears: 5, status: "active", condition: "excellent", salvageValue: "0",    notes: "Vanimo border post tactical vests (15 units)",    siteName: "ICSA Vanimo Border Post" },
    { assetTag: "PNGICA-UNI-006", assetName: "Officer Cap & Insignia Issue (40 sets)",categoryName: "Uniforms & Accoutrements", serialNumber: "UNI-HQ-CAP-2024-Q1",                    purchaseDate: "2024-01-25", purchaseCost: "3200",   supplier: "Pacific Industries Ltd", usefulLifeYears: 5, status: "active", condition: "good",      salvageValue: "0",    notes: "HQ cap & insignia issue (40 sets)",               siteName: "ICSA Konedobu Headquarters" },
    { assetTag: "PNGICA-UNI-007", assetName: "Wet-Weather Field Jacket (12 units)",  categoryName: "Uniforms & Accoutrements", serialNumber: "UNI-WUT-JKT-2024",                       purchaseDate: "2024-04-08", purchaseCost: "4800",   supplier: "Pacific Industries Ltd", usefulLifeYears: 5, status: "active", condition: "excellent", salvageValue: "0",    notes: "Wutung crossing wet-weather kit (12 units)",      siteName: "ICSA Wutung Border Crossing" },

    // ── Additional vehicles & comms across regional sites ──
    { assetTag: "PNGICA-VEH-010", assetName: "Toyota Land Cruiser 79 Series", categoryName: "Vehicles & Transport",       serialNumber: "JTERB71J507123456", brand: "Toyota",   model: "Land Cruiser 79", purchaseDate: "2023-05-20", purchaseCost: "165000", supplier: "Ela Motors PNG",      usefulLifeYears: 10, status: "active", condition: "excellent", salvageValue: "16500", notes: "Kiunga border patrol vehicle",                    siteName: "ICSA Kiunga Border Office" },
    { assetTag: "PNGICA-VEH-011", assetName: "Toyota Hilux Dual Cab",         categoryName: "Vehicles & Transport",       serialNumber: "MR0FZ29G801234572", brand: "Toyota",   model: "Hilux SR5",       purchaseDate: "2023-08-14", purchaseCost: "138000", supplier: "Ela Motors PNG",      usefulLifeYears: 8,  status: "active", condition: "good",      salvageValue: "13800", notes: "Madang regional field vehicle",                   siteName: "ICSA Madang Regional Office" },
    { assetTag: "PNGICA-COM-006", assetName: "Iridium Satellite Phone",       categoryName: "Communication Equipment",    serialNumber: "IRID-9555-004",     brand: "Iridium",  model: "Extreme 9575",    purchaseDate: "2023-02-18", purchaseCost: "3500",   supplier: "Daltron PNG",         usefulLifeYears: 7,  status: "active", condition: "good",      salvageValue: "350",   notes: "Wutung emergency comms",                          siteName: "ICSA Wutung Border Crossing" },
    { assetTag: "PNGICA-COM-007", assetName: "Iridium Satellite Phone",       categoryName: "Communication Equipment",    serialNumber: "IRID-9555-005",     brand: "Iridium",  model: "Extreme 9575",    purchaseDate: "2023-02-18", purchaseCost: "3500",   supplier: "Daltron PNG",         usefulLifeYears: 7,  status: "active", condition: "good",      salvageValue: "350",   notes: "Daru sea port emergency comms",                   siteName: "ICSA Daru Sea Port Office" },
  ];

  let inserted = 0;
  for (const a of extras) {
    const categoryId = catMap[a.categoryName];
    const facilityId = siteIdByName[a.siteName];
    if (!categoryId || !facilityId) continue;
    const [row] = await db.insert(assets).values({
      assetTag: a.assetTag,
      assetName: a.assetName,
      categoryId,
      serialNumber: a.serialNumber ?? null,
      brand: a.brand ?? null,
      model: a.model ?? null,
      purchaseDate: a.purchaseDate,
      purchaseCost: a.purchaseCost,
      supplier: a.supplier,
      usefulLifeYears: a.usefulLifeYears,
      status: a.status,
      condition: a.condition,
      agencyId: ica.id,
      facilityId,
      depreciationMethod: "straight_line",
      salvageValue: a.salvageValue,
      notes: a.notes,
    }).onConflictDoNothing().returning({ id: assets.id });
    if (row) inserted++;
  }
  if (inserted > 0) logger.info({ inserted, agency: "PNGICA" }, "Auto-seed: additional ICSA assets");
}

// Adds 10+ ICSA staff users (besides the existing immigration.admin) covering
// executive, divisions, regional offices and border posts. All idempotent.
async function seedAdditionalIcaUsers(): Promise<void> {
  const [ica] = await db.select({ id: agencies.id }).from(agencies).where(eq(agencies.agencyCode, "PNGICA")).limit(1);
  if (!ica) return;
  const [agencyRole] = await db.select({ id: roles.id }).from(roles).where(eq(roles.roleName, "Agency Admin")).limit(1);
  if (!agencyRole) return;

  // The roles table currently only ships one agency-scoped role
  // ("Agency Admin"); the others are National/Provincial/Super. We therefore
  // assign Agency Admin to every ICSA user but vary jobTitle, department and
  // home facility so the roster is meaningful.
  const hash = await bcrypt.hash(DEFAULT_PASSWORD, HASH_ROUNDS);
  type IcaUser = {
    fullName: string; email: string; title: string;
    department: string;
    homeSite: string; // must match an ICA presence facilityName
  };
  const HQ = "ICSA Konedobu Headquarters";
  const icaUsers: IcaUser[] = [
    { fullName: "Stanis Hulahau",   email: "stanis.hulahau@ica.gov.pg",   title: "Director General",                              department: "Executive",                  homeSite: HQ },
    { fullName: "Robert Kennedy",   email: "robert.kennedy@ica.gov.pg",   title: "Deputy DG — Operations",                        department: "Executive",                  homeSite: HQ },
    { fullName: "Esther Bagari",    email: "esther.bagari@ica.gov.pg",    title: "Deputy DG — Corporate Services",                department: "Corporate Services",         homeSite: HQ },
    { fullName: "Mathew Bilong",    email: "mathew.bilong@ica.gov.pg",    title: "Director, Border Operations",                   department: "Border Operations",          homeSite: HQ },
    { fullName: "Joyce Marewu",     email: "joyce.marewu@ica.gov.pg",     title: "Director, Citizenship & Passports",             department: "Citizenship & Passports",    homeSite: HQ },
    { fullName: "Peter Yawi",       email: "peter.yawi@ica.gov.pg",       title: "Director, Visa Operations",                     department: "Visa Operations",            homeSite: HQ },
    { fullName: "Maria Tanda",      email: "maria.tanda@ica.gov.pg",      title: "Manager, Lae Regional Office",                  department: "Regional Operations",        homeSite: "ICSA Lae Regional Office" },
    { fullName: "Samson Wapi",      email: "samson.wapi@ica.gov.pg",      title: "Manager, Mt Hagen Regional Office",             department: "Regional Operations",        homeSite: "ICSA Mt Hagen Regional Office" },
    { fullName: "Grace Tomu",       email: "grace.tomu@ica.gov.pg",       title: "Manager, Kokopo Regional Office",               department: "Regional Operations",        homeSite: "ICSA Kokopo Regional Office" },
    { fullName: "Joseph Kambian",   email: "joseph.kambian@ica.gov.pg",   title: "Officer-in-Charge, Vanimo Border Post",         department: "Border Operations",          homeSite: "ICSA Vanimo Border Post" },
    { fullName: "Lucy Womai",       email: "lucy.womai@ica.gov.pg",       title: "Officer-in-Charge, Wutung Crossing",            department: "Border Operations",          homeSite: "ICSA Wutung Border Crossing" },
    { fullName: "Aaron Kalo",       email: "aaron.kalo@ica.gov.pg",       title: "Chief, Jacksons Airport Immigration",           department: "Border Operations",          homeSite: "ICSA Jacksons Airport Immigration" },
    { fullName: "Helen Pala",       email: "helen.pala@ica.gov.pg",       title: "Records & Stationery Custodian",                department: "Corporate Services",         homeSite: HQ },
    { fullName: "Daniel Maima",     email: "daniel.maima@ica.gov.pg",     title: "ICT Manager",                                   department: "Information Technology",     homeSite: HQ },
  ];

  // Resolve home-site facilityIds in one round-trip.
  const siteRows = await db
    .select({ id: facilities.id, name: facilities.facilityName })
    .from(facilities)
    .where(inArray(facilities.facilityName, ICA_PRESENCE_SITES.map((s) => s.facilityName)));
  const siteIdByName: Record<string, string> = {};
  for (const r of siteRows) siteIdByName[r.name] = r.id;

  for (const u of icaUsers) {
    const homeFacilityId = siteIdByName[u.homeSite] ?? null;
    const existing = await db.select({ id: users.id }).from(users).where(eq(users.email, u.email)).limit(1);
    let userId: string;
    if (existing.length > 0) {
      userId = existing[0].id;
      // Backfill jobTitle / department in case earlier seed runs created the
      // user without them (idempotent — safe to overwrite to canonical values).
      await db
        .update(users)
        .set({ fullName: u.fullName, jobTitle: u.title, department: u.department })
        .where(eq(users.id, userId));
    } else {
      const [row] = await db
        .insert(users)
        .values({
          fullName: u.fullName,
          email: u.email,
          passwordHash: hash,
          jobTitle: u.title,
          department: u.department,
        })
        .returning();
      userId = row.id;
    }
    await db.insert(userRoles).values({ userId, roleId: agencyRole.id }).onConflictDoNothing();
    await db
      .insert(userScope)
      .values({ userId, agencyId: ica.id, facilityId: homeFacilityId })
      .onConflictDoUpdate({
        target: userScope.userId,
        set: { agencyId: ica.id, provinceId: null, facilityId: homeFacilityId },
      });
  }
  logger.info({ count: icaUsers.length, agency: "PNGICA" }, "Auto-seed: ICSA staff users");
}

// Seeds a small but realistic set of example purchase requests, maintenance
// schedules, and audit sessions/assignments/items for PNGICA. Idempotent:
// every entity is keyed on a stable natural key (PR request_number, asset+title
// for maintenance, session name for audits) and uses onConflictDoNothing where
// the schema allows; otherwise the function bails out early when prior rows
// for that natural key already exist.
async function seedExampleWorkflowData(): Promise<void> {
  const [ica] = await db.select({ id: agencies.id }).from(agencies).where(eq(agencies.agencyCode, "PNGICA")).limit(1);
  if (!ica) return;

  // Bail out completely if example workflow data already exists for ICSA.
  const existingPr = await db
    .select({ id: purchaseRequests.id })
    .from(purchaseRequests)
    .where(eq(purchaseRequests.agencyId, ica.id))
    .limit(1);
  const existingMs = await db
    .select({ id: maintenanceSchedules.id })
    .from(maintenanceSchedules)
    .innerJoin(assets, eq(assets.id, maintenanceSchedules.assetId))
    .where(eq(assets.agencyId, ica.id))
    .limit(1);
  // Audit gating uses our seeded session names so unrelated existing sessions
  // (e.g. user-created or E2E test sessions) don't block example backfill.
  const SEEDED_AUDIT_SESSION_NAMES = [
    "Q2 2026 National Asset Verification",
    "Lae & Mt Hagen Regional Stock-take",
  ] as const;
  const existingAs = await db
    .select({ id: auditSessions.id })
    .from(auditSessions)
    .where(inArray(auditSessions.name, [...SEEDED_AUDIT_SESSION_NAMES]));
  if (existingPr.length > 0 && existingMs.length > 0 && existingAs.length >= SEEDED_AUDIT_SESSION_NAMES.length) return;

  // Resolve required lookups in parallel.
  const [admin] = await db.select({ id: users.id }).from(users).where(eq(users.email, "immigration.admin@npams.gov.pg")).limit(1);
  const [helen] = await db.select({ id: users.id }).from(users).where(eq(users.email, "helen.pala@ica.gov.pg")).limit(1);
  const [daniel] = await db.select({ id: users.id }).from(users).where(eq(users.email, "daniel.maima@ica.gov.pg")).limit(1);
  const [robert] = await db.select({ id: users.id }).from(users).where(eq(users.email, "robert.kennedy@ica.gov.pg")).limit(1);
  const [aaron] = await db.select({ id: users.id }).from(users).where(eq(users.email, "aaron.kalo@ica.gov.pg")).limit(1);
  const [maria] = await db.select({ id: users.id }).from(users).where(eq(users.email, "maria.tanda@ica.gov.pg")).limit(1);
  if (!admin) return;

  const requester = helen?.id ?? admin.id;
  const ictRequester = daniel?.id ?? admin.id;
  const approver = robert?.id ?? admin.id;
  const auditor = aaron?.id ?? admin.id;

  // Pick a few ICSA stock items and assets to attach the records to.
  const stockRows = await db
    .select({ id: stockItems.id, code: stockItems.itemCode, facilityId: stockItems.facilityId, provinceId: stockItems.provinceId })
    .from(stockItems)
    .where(and(eq(stockItems.agencyId, ica.id), isNull(stockItems.deletedAt)))
    .limit(20);
  const byCode = new Map<string, typeof stockRows[number]>();
  for (const r of stockRows) byCode.set(r.code, r);

  const assetRows = await db
    .select({
      id: assets.id, tag: assets.assetTag, facilityId: assets.facilityId,
      districtId: facilities.districtId, provinceId: districts.provinceId,
    })
    .from(assets)
    .leftJoin(facilities, eq(facilities.id, assets.facilityId))
    .leftJoin(districts, eq(districts.id, facilities.districtId))
    .where(eq(assets.agencyId, ica.id));
  const assetByTag = new Map<string, typeof assetRows[number]>();
  for (const a of assetRows) assetByTag.set(a.tag, a);

  // ── 1) Purchase Requests ─────────────────────────────────────────────────
  if (existingPr.length === 0) {
    type PrSeed = {
      requestNumber: string; itemCode: string; supplier: string; quantity: number;
      unitCost: string; status: "draft" | "submitted" | "approved" | "rejected" | "received" | "closed";
      notes: string; rejectedReason?: string; daysAgo: number; requesterId?: string;
    };
    const candidates: PrSeed[] = [
      { requestNumber: "PR-2026-0001", itemCode: "PNGICA-STK-001", supplier: "Office National PNG",     quantity: 50,  unitCost: "12.50",  status: "submitted", notes: "Top-up for HQ records section",                  daysAgo: 2 },
      { requestNumber: "PR-2026-0002", itemCode: "PNGICA-STK-013", supplier: "Ela Motors PNG",          quantity: 12,  unitCost: "55.00",  status: "approved",  notes: "Vehicle service stock — Hilux fleet",            daysAgo: 6, requesterId: ictRequester },
      { requestNumber: "PR-2026-0003", itemCode: "PNGICA-STK-001", supplier: "Office National PNG",     quantity: 100, unitCost: "12.30",  status: "received",  notes: "Q1 bulk paper order — fully received",           daysAgo: 21 },
      { requestNumber: "PR-2026-0004", itemCode: "PNGICA-STK-013", supplier: "Boroko Motors",           quantity: 6,   unitCost: "62.00",  status: "rejected",  notes: "Duplicate of PR-2026-0002",                       daysAgo: 5, rejectedReason: "Duplicate request — already covered by PR-2026-0002" },
      { requestNumber: "PR-2026-0005", itemCode: "PNGICA-STK-001", supplier: "Office National PNG",     quantity: 25,  unitCost: "12.80",  status: "draft",     notes: "Lae regional office quarterly stationery",       daysAgo: 1, requesterId: maria?.id },
      { requestNumber: "PR-2026-0006", itemCode: "PNGICA-STK-013", supplier: "Ela Motors PNG",          quantity: 8,   unitCost: "55.00",  status: "closed",    notes: "Closed — service completed Q4 2025",             daysAgo: 95, requesterId: ictRequester },
    ];
    let inserted = 0;
    for (const p of candidates) {
      const stock = byCode.get(p.itemCode);
      if (!stock) continue;
      const createdAt = new Date(Date.now() - p.daysAgo * 24 * 60 * 60 * 1000);
      const approvedAt = (p.status === "approved" || p.status === "received" || p.status === "closed")
        ? new Date(createdAt.getTime() + 24 * 60 * 60 * 1000) : null;
      const receivedAt = (p.status === "received" || p.status === "closed")
        ? new Date(createdAt.getTime() + 7 * 24 * 60 * 60 * 1000) : null;
      const closedAt = p.status === "closed" ? new Date(createdAt.getTime() + 14 * 24 * 60 * 60 * 1000) : null;
      const [row] = await db.insert(purchaseRequests).values({
        requestNumber: p.requestNumber,
        stockItemId: stock.id,
        supplier: p.supplier,
        quantity: p.quantity,
        receivedQuantity: (p.status === "received" || p.status === "closed") ? p.quantity : 0,
        unitCost: p.unitCost,
        notes: p.notes,
        status: p.status,
        agencyId: ica.id,
        provinceId: stock.provinceId ?? null,
        facilityId: stock.facilityId ?? null,
        requestedBy: p.requesterId ?? requester,
        approvedBy: approvedAt ? approver : null,
        approvedAt,
        rejectedReason: p.rejectedReason ?? null,
        receivedAt,
        closedAt,
        createdAt,
        updatedAt: closedAt ?? receivedAt ?? approvedAt ?? createdAt,
      }).onConflictDoNothing().returning({ id: purchaseRequests.id });
      if (row) inserted++;
    }
    if (inserted > 0) logger.info({ inserted }, "Auto-seed: example purchase requests");
  }

  // ── 2) Maintenance Schedules ─────────────────────────────────────────────
  if (existingMs.length === 0) {
    type MsSeed = {
      assetTag: string; title: string; description: string;
      priority: "low" | "medium" | "high" | "critical";
      status: "scheduled" | "in_progress" | "completed" | "cancelled";
      daysFromNow: number; estimatedCost: string;
      assignedTo?: string; completionNotes?: string; actualCost?: string;
    };
    const items: MsSeed[] = [
      { assetTag: "PNGICA-VEH-005", title: "Engine service — overdue",          description: "Engine oil, filter and full inspection — staff bus", priority: "high",     status: "in_progress", daysFromNow: -3, estimatedCost: "1850", assignedTo: ictRequester },
      { assetTag: "PNGICA-PDP-005", title: "Printer feed assembly replacement", description: "Mt Hagen Quantum 2 — intermittent feed failure",     priority: "critical", status: "scheduled",   daysFromNow:  4, estimatedCost: "4200" },
      { assetTag: "PNGICA-VEH-001", title: "Quarterly fleet service",           description: "Routine 10,000 km service — DG vehicle",             priority: "medium",   status: "scheduled",   daysFromNow: 14, estimatedCost: "950" },
      { assetTag: "PNGICA-VEH-002", title: "Tyres replaced (full set)",         description: "Vanimo Hilux — 4 tyres replaced under warranty",     priority: "medium",   status: "completed",   daysFromNow: -28, estimatedCost: "3200", actualCost: "3050", completionNotes: "Completed by Ela Motors PNG, warranty applied", assignedTo: ictRequester },
      { assetTag: "PNGICA-BRD-004", title: "eGate firmware upgrade",            description: "Vision-Box eGate — Q2 firmware update",              priority: "low",      status: "scheduled",   daysFromNow: 30, estimatedCost: "0", assignedTo: ictRequester },
    ];
    let inserted = 0;
    for (const m of items) {
      const asset = assetByTag.get(m.assetTag);
      if (!asset) continue;
      const scheduledDate = new Date(Date.now() + m.daysFromNow * 24 * 60 * 60 * 1000);
      const completedDate = m.status === "completed"
        ? new Date(scheduledDate.getTime() + 2 * 24 * 60 * 60 * 1000) : null;
      const dup = await db
        .select({ id: maintenanceSchedules.id })
        .from(maintenanceSchedules)
        .where(and(eq(maintenanceSchedules.assetId, asset.id), eq(maintenanceSchedules.title, m.title)))
        .limit(1);
      if (dup.length > 0) continue;
      await db.insert(maintenanceSchedules).values({
        assetId: asset.id,
        title: m.title,
        description: m.description,
        priority: m.priority,
        status: m.status,
        scheduledDate,
        completedDate,
        assignedTo: m.assignedTo ?? null,
        estimatedCost: m.estimatedCost,
        actualCost: m.actualCost ?? null,
        completionNotes: m.completionNotes ?? null,
        createdBy: admin.id,
      });
      inserted++;
    }
    if (inserted > 0) logger.info({ inserted }, "Auto-seed: example maintenance schedules");
  }

  // ── 3) Audit Sessions + Assignments + Items ──────────────────────────────
  if (existingAs.length < SEEDED_AUDIT_SESSION_NAMES.length) {
    type SessionSeed = {
      name: string; description: string;
      status: "planned" | "active" | "completed" | "cancelled";
      startDaysAgo: number; endDaysFromNow: number;
      facilityNames: string[]; assetTags: string[];
    };
    const sessions: SessionSeed[] = [
      {
        name: "Q2 2026 National Asset Verification",
        description: "Quarterly verification sweep across HQ and key border posts",
        status: "active",
        startDaysAgo: 7, endDaysFromNow: 21,
        facilityNames: ["ICSA Konedobu Headquarters", "ICSA Jacksons Airport Immigration", "ICSA Vanimo Border Post"],
        assetTags: ["PNGICA-VEH-001", "PNGICA-BRD-004", "PNGICA-BIO-004"],
      },
      {
        name: "Lae & Mt Hagen Regional Stock-take",
        description: "Regional office reconciliation of vehicles, ICT and PDP equipment",
        status: "planned",
        startDaysAgo: -7, endDaysFromNow: 28,
        facilityNames: ["ICSA Lae Regional Office", "ICSA Mt Hagen Regional Office"],
        assetTags: ["PNGICA-PDP-005", "PNGICA-VEH-008"],
      },
    ];
    let sessionsInserted = 0, assignmentsInserted = 0, itemsInserted = 0;
    for (const s of sessions) {
      const dup = await db.select({ id: auditSessions.id }).from(auditSessions).where(eq(auditSessions.name, s.name)).limit(1);
      if (dup.length > 0) continue;
      const startDate = new Date(Date.now() - s.startDaysAgo * 24 * 60 * 60 * 1000);
      const endDate = new Date(Date.now() + s.endDaysFromNow * 24 * 60 * 60 * 1000);
      // Province for the session = first relevant facility's province (or null = national).
      const facRows = await db
        .select({ id: facilities.id, name: facilities.facilityName, districtId: facilities.districtId, provinceId: districts.provinceId })
        .from(facilities)
        .leftJoin(districts, eq(districts.id, facilities.districtId))
        .where(inArray(facilities.facilityName, s.facilityNames));
      const sessionProvinceId = s.facilityNames.length > 1 ? null : (facRows[0]?.provinceId ?? null);
      const [sessionRow] = await db.insert(auditSessions).values({
        name: s.name,
        description: s.description,
        provinceId: sessionProvinceId,
        createdBy: admin.id,
        status: s.status,
        startDate,
        endDate,
      }).returning({ id: auditSessions.id });
      sessionsInserted++;

      for (const fac of facRows) {
        const dueDate = new Date(endDate.getTime() - 3 * 24 * 60 * 60 * 1000);
        const assignmentStatus: "pending" | "in_progress" | "completed" =
          s.status === "active" ? "in_progress" : s.status === "completed" ? "completed" : "pending";
        const [assignmentRow] = await db.insert(auditAssignments).values({
          sessionId: sessionRow.id,
          provinceId: fac.provinceId ?? null,
          districtId: fac.districtId ?? null,
          facilityId: fac.id,
          assignedTo: auditor,
          status: assignmentStatus,
          dueDate,
        }).returning({ id: auditAssignments.id });
        assignmentsInserted++;

        // Attach any seeded asset that lives at this facility.
        const itemsToAdd = s.assetTags
          .map((t) => assetByTag.get(t))
          .filter((a): a is NonNullable<typeof a> => !!a && a.facilityId === fac.id);
        for (const a of itemsToAdd) {
          const itemStatus: "pending" | "verified" | "not_found" | "damaged" =
            assignmentStatus === "completed" ? "verified" :
            assignmentStatus === "in_progress" ? "verified" : "pending";
          await db.insert(auditItems).values({
            assignmentId: assignmentRow.id,
            assetId: a.id,
            status: itemStatus,
            conditionObserved: itemStatus === "verified" ? "good" : null,
            verifiedBy: itemStatus === "verified" ? auditor : null,
            verifiedAt: itemStatus === "verified" ? new Date() : null,
            notes: itemStatus === "verified" ? "On site, condition matches register" : null,
          });
          itemsInserted++;
        }
      }
    }
    if (sessionsInserted > 0) {
      logger.info({ sessions: sessionsInserted, assignments: assignmentsInserted, items: itemsInserted }, "Auto-seed: example audit sessions");
    }
  }
}

// Distributes per-location stock balances for every PNGICA stock item across
// the full ICSA presence facility set, in addition to the existing 4-bucket
// distribution. Idempotent: only inserts a balance row where one does not
// already exist for that (item, facility) pair, so existing balances and any
// prior movements stay intact.
async function seedIcaPerLocationStockBalances(): Promise<void> {
  const [ica] = await db.select({ id: agencies.id }).from(agencies).where(eq(agencies.agencyCode, "PNGICA")).limit(1);
  if (!ica) return;

  const items = await db
    .select({ id: stockItems.id, itemCode: stockItems.itemCode, reorderLevel: stockItems.reorderLevel })
    .from(stockItems)
    .where(and(eq(stockItems.agencyId, ica.id), isNull(stockItems.deletedAt)));

  const siteRows = await db
    .select({ id: facilities.id, name: facilities.facilityName })
    .from(facilities)
    .where(inArray(facilities.facilityName, ICA_PRESENCE_SITES.map((s) => s.facilityName)));

  // Per-site share of the item's reorder level — chosen so most sites get a
  // small working stock and a couple of border posts intentionally sit at or
  // near the reorder line for low-stock demos.
  const siteShare: Record<string, number> = {
    "ICSA Konedobu Headquarters":        80,
    "ICSA Jacksons Airport Immigration": 40,
    "ICSA Lae Regional Office":          25,
    "ICSA Mt Hagen Regional Office":     20,
    "ICSA Kokopo Regional Office":       18,
    "ICSA Madang Regional Office":       15,
    "ICSA Vanimo Border Post":           12,
    "ICSA Wutung Border Crossing":       8,
    "ICSA Kiunga Border Office":         6,
    "ICSA Daru Sea Port Office":         5,
    "ICSA Lae Sea Port Office":          14,
    "ICSA Rabaul Sea Port Office":       7,
    "ICSA Alotau Sea Port Office":       6,
    "ICSA Kavieng Sea Port Office":      5,
  };

  let inserts = 0;
  for (const item of items) {
    for (const site of siteRows) {
      const sharePct = siteShare[site.name] ?? 5;
      const qty = Math.max(1, Math.round((item.reorderLevel || 10) * (sharePct / 100)));
      const reorderForSite = Math.max(1, Math.floor((item.reorderLevel || 10) * (sharePct / 200)));
      const inserted = await db.insert(stockBalances).values({
        stockItemId: item.id,
        facilityId: site.id,
        quantity: qty,
        reorderLevel: reorderForSite,
      }).onConflictDoNothing().returning({ id: stockBalances.id });
      if (inserted.length > 0) inserts++;
    }
  }
  if (inserts > 0) logger.info({ inserts }, "Auto-seed: ICSA per-location stock balances");

  // Enforce ICSA-only stock locations: any PNGICA stock balance attached to a
  // non-ICSA facility (or to no facility at all) is a leftover from earlier
  // seed runs that targeted generic provincial HQs. Remove them so source/
  // destination pickers in Stock & Inventory only ever offer ICSA presence
  // sites for PNGICA items. Idempotent.
  const presenceIds = siteRows.map((s) => s.id);
  const itemIds = items.map((i) => i.id);
  if (itemIds.length > 0) {
    const removed = await db
      .delete(stockBalances)
      .where(
        and(
          inArray(stockBalances.stockItemId, itemIds),
          presenceIds.length > 0
            ? or(isNull(stockBalances.facilityId), notInArray(stockBalances.facilityId, presenceIds))!
            : sql`true`,
        ),
      )
      .returning({ id: stockBalances.id });
    if (removed.length > 0) {
      logger.info({ removed: removed.length }, "Auto-seed: removed PNGICA stock balances at non-ICSA facilities");
    }
  }
}

// ── ASSET HISTORY: depreciation defaults + transfer history + activity log ───
// Idempotent — backfills missing depreciation fields, then for each seeded
// asset that has no transfers/activity yet, creates a believable history.
async function seedAssetHistory(): Promise<void> {
  // 1) Backfill depreciation fields on assets that were seeded without them.
  await backfillDepreciationDefaults();

  // 2) Per-asset history (transfers + activity log). Skips any asset that
  //    already has rows so server restarts and real user actions never get
  //    duplicated.
  await seedPerAssetHistory();
}

// Demo asset prefixes — only assets whose tag starts with one of these are
// touched by the history seeder. Real, user-created assets (any other tag,
// e.g. test fixtures or assets created via the UI) are left alone so that
// repeated server starts cannot mutate non-demo records.
const DEMO_ASSET_PREFIXES = ["MO-", "WHP-", "NCD-", "PNGICA-"] as const;

function isDemoAssetTag(tag: string | null | undefined): boolean {
  if (!tag) return false;
  return DEMO_ASSET_PREFIXES.some((p) => tag.startsWith(p));
}

const CATEGORY_DEFAULTS: Record<string, { life: number; salvagePct: number }> = {
  "ICT Equipment":                  { life: 5,  salvagePct: 0.10 },
  "Vehicles & Transport":           { life: 8,  salvagePct: 0.10 },
  "Office Furniture":               { life: 12, salvagePct: 0.10 },
  "Buildings & Infrastructure":     { life: 40, salvagePct: 0.10 },
  "Communication Equipment":        { life: 8,  salvagePct: 0.10 },
  "Passport & Document Production": { life: 8,  salvagePct: 0.10 },
  "Biometric & Identity Capture":   { life: 7,  salvagePct: 0.10 },
  "Border Control Equipment":       { life: 6,  salvagePct: 0.05 },
  "Uniforms & Accoutrements":       { life: 4,  salvagePct: 0.05 },
  // Legacy — kept here so any pre-task-#80 assets that still carry these
  // categories receive sensible depreciation defaults until the prune step
  // re-homes them.
  "Medical Equipment":              { life: 10, salvagePct: 0.05 },
  "Heavy Machinery":                { life: 15, salvagePct: 0.10 },
};

function ymd(d: Date): string {
  return d.toISOString().slice(0, 10);
}

async function backfillDepreciationDefaults(): Promise<void> {
  const cats = await db.select({ id: assetCategories.id, categoryName: assetCategories.categoryName }).from(assetCategories);
  const catNameById: Record<string, string> = {};
  for (const c of cats) catNameById[c.id] = c.categoryName;

  const rows = await db
    .select({
      id: assets.id,
      assetTag: assets.assetTag,
      categoryId: assets.categoryId,
      purchaseCost: assets.purchaseCost,
      purchaseDate: assets.purchaseDate,
      usefulLifeYears: assets.usefulLifeYears,
      salvageValue: assets.salvageValue,
      depreciationMethod: assets.depreciationMethod,
      createdAt: assets.createdAt,
    })
    .from(assets)
    .where(isNull(assets.deletedAt));

  let updated = 0;
  for (const a of rows) {
    if (!isDemoAssetTag(a.assetTag)) continue;
    const catName = a.categoryId ? catNameById[a.categoryId] : undefined;
    const defaults = catName ? CATEGORY_DEFAULTS[catName] : undefined;
    const patch: Partial<typeof assets.$inferInsert> = {};

    if (a.depreciationMethod === "none") patch.depreciationMethod = "straight_line";

    if (!a.usefulLifeYears && defaults) patch.usefulLifeYears = defaults.life;

    if (!a.purchaseDate) {
      // Fall back to ~3 years before created_at so depreciation has elapsed.
      const base = a.createdAt ? new Date(a.createdAt) : new Date();
      base.setFullYear(base.getFullYear() - 3);
      patch.purchaseDate = ymd(base);
    }

    if (!a.salvageValue && a.purchaseCost && defaults) {
      const cost = parseFloat(a.purchaseCost);
      patch.salvageValue = (cost * defaults.salvagePct).toFixed(2);
    }

    if (Object.keys(patch).length > 0) {
      await db.update(assets).set(patch).where(eq(assets.id, a.id));
      updated++;
    }
  }
  if (updated > 0) logger.info({ updated }, "Auto-seed: backfilled depreciation defaults");
}

// Tiny deterministic hash → integer in [0, m).
function hashMod(s: string, m: number): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return h % m;
}

const TRANSFER_REASONS = [
  "Reassignment to operational priority site",
  "Facility consolidation",
  "Loaned to district office for temporary use",
  "Returned from maintenance facility",
  "Officer transfer — equipment follows custodian",
  "Re-allocation following annual asset review",
  "Replacing decommissioned unit at destination",
  "Capacity boost for high-demand site",
];

async function seedPerAssetHistory(): Promise<void> {
  // Load assets with their current location.
  const assetRows = await db
    .select({
      id: assets.id,
      assetTag: assets.assetTag,
      assetName: assets.assetName,
      status: assets.status,
      provinceId: assets.provinceId,
      agencyId: assets.agencyId,
      districtId: assets.districtId,
      facilityId: assets.facilityId,
      purchaseDate: assets.purchaseDate,
      createdAt: assets.createdAt,
      createdBy: assets.createdBy,
    })
    .from(assets)
    .where(isNull(assets.deletedAt));

  if (assetRows.length === 0) return;

  // Pre-resolve province for each facility (used when an asset is agency-scoped
  // and has no provinceId of its own).
  const facilityIds = Array.from(new Set(assetRows.map((a) => a.facilityId).filter((v): v is string => !!v)));
  const facilityProvince: Record<string, { provinceId: string | null; districtId: string | null }> = {};
  if (facilityIds.length > 0) {
    const fRows = await db
      .select({
        facilityId: facilities.id,
        districtId: facilities.districtId,
        provinceId: districts.provinceId,
      })
      .from(facilities)
      .leftJoin(districts, eq(facilities.districtId, districts.id))
      .where(inArray(facilities.id, facilityIds));
    for (const r of fRows) {
      facilityProvince[r.facilityId] = { provinceId: r.provinceId ?? null, districtId: r.districtId ?? null };
    }
  }

  // Per-province alternative facilities to use as "from" sources.
  const allFacRows = await db
    .select({
      id: facilities.id,
      name: facilities.facilityName,
      districtId: facilities.districtId,
      provinceId: districts.provinceId,
    })
    .from(facilities)
    .leftJoin(districts, eq(facilities.districtId, districts.id));
  const facByProvince: Record<string, Array<{ id: string; name: string; districtId: string | null }>> = {};
  for (const f of allFacRows) {
    const pid = f.provinceId ?? "__none__";
    (facByProvince[pid] ??= []).push({ id: f.id, name: f.name, districtId: f.districtId ?? null });
  }

  // Pick a pool of seeded users to attribute history to. Prefer named non-superadmin.
  const userRows = await db.select({ id: users.id, fullName: users.fullName, email: users.email }).from(users);
  const userPool = userRows.filter((u) => !u.email.startsWith("superadmin@"));
  const fallbackUserId = (userRows[0]?.id) ?? null;
  if (!fallbackUserId) return;

  // Existing maintenance schedules per asset (used to weave linked entries).
  const maintRows = await db
    .select({
      id: maintenanceSchedules.id,
      assetId: maintenanceSchedules.assetId,
      title: maintenanceSchedules.title,
      status: maintenanceSchedules.status,
      scheduledDate: maintenanceSchedules.scheduledDate,
      completedDate: maintenanceSchedules.completedDate,
    })
    .from(maintenanceSchedules);
  const maintByAsset: Record<string, typeof maintRows> = {};
  for (const m of maintRows) (maintByAsset[m.assetId] ??= []).push(m);

  // Existing transfer + activity counts per asset, for idempotency.
  const existingTransfers = await db
    .select({ assetId: assetTransfers.assetId })
    .from(assetTransfers);
  const hasTransfer = new Set(existingTransfers.map((r) => r.assetId));

  const existingActivity = await db
    .select({ entityId: activityLogs.entityId })
    .from(activityLogs)
    .where(eq(activityLogs.entityType, "asset"));
  const hasActivity = new Set(existingActivity.map((r) => r.entityId).filter((v): v is string => !!v));

  // Existing audit items per asset (used to weave linked AUDIT events).
  const auditRows = await db
    .select({
      id: auditItems.id,
      assetId: auditItems.assetId,
      status: auditItems.status,
      conditionObserved: auditItems.conditionObserved,
      verifiedAt: auditItems.verifiedAt,
      verifiedBy: auditItems.verifiedBy,
      sessionName: auditSessions.name,
      sessionId: auditSessions.id,
    })
    .from(auditItems)
    .leftJoin(auditAssignments, eq(auditItems.assignmentId, auditAssignments.id))
    .leftJoin(auditSessions, eq(auditAssignments.sessionId, auditSessions.id));
  const auditByAsset: Record<string, typeof auditRows> = {};
  for (const r of auditRows) (auditByAsset[r.assetId] ??= []).push(r);

  let transfersInserted = 0;
  let activityInserted = 0;
  let skippedNonDemo = 0;

  for (const a of assetRows) {
    // Demo-only: never touch user-created or test assets.
    if (!isDemoAssetTag(a.assetTag)) {
      skippedNonDemo++;
      continue;
    }

    // Resolve "current" province/district/facility for this asset.
    let currProvinceId = a.provinceId;
    let currDistrictId = a.districtId;
    if (!currProvinceId && a.facilityId && facilityProvince[a.facilityId]) {
      currProvinceId = facilityProvince[a.facilityId].provinceId;
      currDistrictId = currDistrictId ?? facilityProvince[a.facilityId].districtId;
    }
    const currFacilityId = a.facilityId ?? null;

    // Pick a deterministic actor user.
    const actor = userPool.length > 0
      ? userPool[hashMod(a.id, userPool.length)]
      : { id: fallbackUserId, fullName: "System" };

    // ── Transfers ────────────────────────────────────────────────────────
    type TransferRecord = { id: string; transferredAt: Date; reason: string };
    const seededTransfers: TransferRecord[] = [];

    if (!hasTransfer.has(a.id) && currProvinceId) {
      // Choose 0–3 transfers for ~50% of assets, deterministically.
      const bucket = hashMod(a.id, 10);
      const numTransfers = bucket < 1 ? 3 : bucket < 3 ? 2 : bucket < 5 ? 1 : 0;

      if (numTransfers > 0) {
        // Build pool of possible "from" facilities — same province first,
        // then any other facility, excluding the current one.
        const sameProvincePool = (facByProvince[currProvinceId] ?? [])
          .filter((f) => f.id !== currFacilityId);
        const fromPool = sameProvincePool.length > 0
          ? sameProvincePool
          : allFacRows.filter((f) => f.id !== currFacilityId).map((f) => ({ id: f.id, name: f.name, districtId: f.districtId ?? null }));

        // Spread transfers between purchaseDate and ~3 months ago.
        const start = a.purchaseDate
          ? new Date(a.purchaseDate)
          : (a.createdAt ? new Date(a.createdAt) : new Date(Date.now() - 1000 * 60 * 60 * 24 * 365 * 3));
        const end = new Date(Date.now() - 1000 * 60 * 60 * 24 * 90);
        if (end.getTime() > start.getTime() && fromPool.length > 0) {
          const span = end.getTime() - start.getTime();
          for (let i = 0; i < numTransfers; i++) {
            const fromFac = fromPool[hashMod(a.id + ":from:" + i, fromPool.length)];
            const reason = TRANSFER_REASONS[hashMod(a.id + ":r:" + i, TRANSFER_REASONS.length)];
            const offset = Math.floor(span * ((i + 1) / (numTransfers + 1)));
            const ts = new Date(start.getTime() + offset);
            const fromProvinceId = (allFacRows.find((f) => f.id === fromFac.id)?.provinceId) ?? currProvinceId;
            const transferredBy = userPool.length > 0
              ? userPool[hashMod(a.id + ":by:" + i, userPool.length)].id
              : fallbackUserId;
            const [row] = await db
              .insert(assetTransfers)
              .values({
                assetId: a.id,
                fromProvinceId,
                fromDistrictId: fromFac.districtId,
                fromFacilityId: fromFac.id,
                toProvinceId: currProvinceId,
                toDistrictId: currDistrictId ?? null,
                toFacilityId: currFacilityId,
                transferredBy,
                reason,
                transferredAt: ts,
              })
              .returning({ id: assetTransfers.id });
            if (row) {
              seededTransfers.push({ id: row.id, transferredAt: ts, reason });
              transfersInserted++;
            }
          }
        }
      }
    }

    // ── Activity log ─────────────────────────────────────────────────────
    if (hasActivity.has(a.id)) continue;

    type LogEvent = {
      actionType: string;
      description: string;
      createdAt: Date;
      userId: string;
      metadata?: Record<string, unknown>;
    };
    const events: LogEvent[] = [];

    const createdAt = a.purchaseDate
      ? new Date(a.purchaseDate)
      : (a.createdAt ? new Date(a.createdAt) : new Date(Date.now() - 1000 * 60 * 60 * 24 * 365));
    const creatorId = a.createdBy ?? actor.id;

    events.push({
      actionType: "CREATE",
      description: `Registered asset ${a.assetTag} - ${a.assetName}`,
      createdAt,
      userId: creatorId,
      metadata: { assetTag: a.assetTag },
    });

    // 1–3 update events spread between creation and now.
    const numUpdates = 1 + hashMod(a.id + ":u", 3); // 1, 2 or 3
    const now = new Date();
    const lifeSpan = Math.max(1000 * 60 * 60 * 24 * 30, now.getTime() - createdAt.getTime());
    const updateDescriptions = [
      "Updated condition assessment after annual audit",
      "Reassigned custodian following staff rotation",
      "Updated supplier contact details",
      "Refreshed inventory record with serial number verification",
      "Photo and notes updated during site visit",
    ];
    for (let i = 0; i < numUpdates; i++) {
      const offset = Math.floor(lifeSpan * ((i + 1) / (numUpdates + 2)));
      const desc = updateDescriptions[hashMod(a.id + ":ud:" + i, updateDescriptions.length)];
      const u = userPool.length > 0
        ? userPool[hashMod(a.id + ":uu:" + i, userPool.length)]
        : { id: fallbackUserId, fullName: "System" };
      events.push({
        actionType: "UPDATE",
        description: desc,
        createdAt: new Date(createdAt.getTime() + offset),
        userId: u.id,
      });
    }

    // Transfer events (already inserted above; mirror them in the log).
    for (const t of seededTransfers) {
      events.push({
        actionType: "TRANSFER",
        description: `Transferred asset ${a.assetTag}: ${t.reason}`,
        createdAt: t.transferredAt,
        userId: actor.id,
        metadata: { transferId: t.id, reason: t.reason },
      });
    }

    // Maintenance link events (one per existing schedule).
    const maint = maintByAsset[a.id] ?? [];
    for (const m of maint) {
      events.push({
        actionType: "MAINTENANCE_SCHEDULED",
        description: `Maintenance scheduled: ${m.title}`,
        createdAt: m.scheduledDate ?? createdAt,
        userId: actor.id,
        metadata: { maintenanceId: m.id },
      });
      if (m.status === "completed" && m.completedDate) {
        events.push({
          actionType: "MAINTENANCE_COMPLETED",
          description: `Maintenance completed: ${m.title}`,
          createdAt: m.completedDate,
          userId: actor.id,
          metadata: { maintenanceId: m.id },
        });
      }
    }

    // Audit-linked events (one per existing audit item for this asset).
    const audits = auditByAsset[a.id] ?? [];
    for (const ai of audits) {
      const ts = ai.verifiedAt ?? new Date(now.getTime() - 1000 * 60 * 60 * 24 * 14);
      const sessionLabel = ai.sessionName ? ` (${ai.sessionName})` : "";
      let actionType = "AUDIT_PENDING";
      let desc = `Audit pending${sessionLabel}`;
      if (ai.status === "verified") {
        actionType = "AUDIT_VERIFIED";
        desc = `Audit verified${sessionLabel}${ai.conditionObserved ? ` — condition ${ai.conditionObserved}` : ""}`;
      } else if (ai.status === "not_found") {
        actionType = "AUDIT_NOT_FOUND";
        desc = `Audit could not locate asset${sessionLabel}`;
      } else if (ai.status === "damaged") {
        actionType = "AUDIT_DAMAGED";
        desc = `Audit reported asset damaged${sessionLabel}`;
      }
      events.push({
        actionType,
        description: desc,
        createdAt: ts,
        userId: ai.verifiedBy ?? actor.id,
        metadata: { auditItemId: ai.id, auditSessionId: ai.sessionId, status: ai.status },
      });
    }

    // Status-derived events for non-active assets.
    if (a.status === "under_maintenance") {
      events.push({
        actionType: "STATUS_TO_MAINTENANCE",
        description: "Asset placed under maintenance",
        createdAt: new Date(now.getTime() - 1000 * 60 * 60 * 24 * 21),
        userId: actor.id,
      });
    } else if (a.status === "missing") {
      events.push({
        actionType: "STATUS_REPORTED_MISSING",
        description: "Asset reported missing during stocktake",
        createdAt: new Date(now.getTime() - 1000 * 60 * 60 * 24 * 60),
        userId: actor.id,
      });
    } else if (a.status === "disposed") {
      events.push({
        actionType: "STATUS_DISPOSED",
        description: "Asset disposed and written off the register",
        createdAt: new Date(now.getTime() - 1000 * 60 * 60 * 24 * 30),
        userId: actor.id,
      });
    }

    // Insert activity events in chronological order.
    events.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    if (events.length > 0) {
      await db.insert(activityLogs).values(
        events.map((e) => ({
          userId: e.userId,
          actionType: e.actionType,
          entityType: "asset",
          entityId: a.id,
          description: e.description,
          metadata: e.metadata ?? null,
          createdAt: e.createdAt,
        })),
      );
      activityInserted += events.length;
    }
  }

  if (transfersInserted > 0 || activityInserted > 0) {
    logger.info(
      { transfers: transfersInserted, activity: activityInserted, assets: assetRows.length, skippedNonDemo },
      "Auto-seed: asset history (demo assets only)",
    );
  }
}

/**
 * Idempotent re-categorisation of pre-existing PNGICA assets that were seeded
 * before the ICSA-specific catalog (task #80) existed. Maps known asset tags
 * to their correct ICSA category by name. Safe to run repeatedly: it only
 * updates rows where the assetTag matches and the new category exists.
 */
async function recategorizeIcaAssetsForIcsaCatalog(): Promise<void> {
  const tagToCategory: Record<string, string> = {
    "PNGICA-ICT-003": "Passport & Document Production",
    "PNGICA-ICT-004": "Biometric & Identity Capture",
    "PNGICA-ICT-005": "Biometric & Identity Capture",
    "PNGICA-ICT-006": "Border Control Equipment",
    "PNGICA-ICT-007": "Border Control Equipment",
    "PNGICA-ICT-008": "Border Control Equipment",
    "PNGICA-ICT-015": "Border Control Equipment",
    "PNGICA-ICT-016": "Biometric & Identity Capture",
    "PNGICA-ICT-017": "Border Control Equipment",
    "PNGICA-ICT-018": "Border Control Equipment",
    "PNGICA-ICT-019": "Biometric & Identity Capture",
  };

  const cats = await db
    .select({ id: assetCategories.id, name: assetCategories.categoryName })
    .from(assetCategories);
  const catId: Record<string, string> = {};
  for (const c of cats) catId[c.name] = c.id;

  let updated = 0;
  for (const [tag, catName] of Object.entries(tagToCategory)) {
    const targetCatId = catId[catName];
    if (!targetCatId) continue;
    const r = await db
      .update(assets)
      .set({ categoryId: targetCatId })
      .where(eq(assets.assetTag, tag))
      .returning({ id: assets.id });
    updated += r.length;
  }
  if (updated > 0) {
    logger.info({ updated }, "Auto-seed: recategorized ICSA assets to new ICSA-specific catalog");
  }
}

/**
 * Seed comprehensive multi-industry asset categories across:
 * - Healthcare & Medical
 * - Banking, Finance & Insurance
 * - Information Technology & Telecom
 * - Transportation, Fleet & Logistics
 * - Facilities, Buildings & Infrastructure
 * - Manufacturing, Mining & Heavy Industry
 * - Education & Academic Institutions
 * - Agriculture, Forestry & Natural Resources
 * - Government, Law Enforcement & Public Safety
 * - Corporate, Hospitality & Commercial
 *
 * Fully idempotent, non-destructive (upsert only, never wipes or deletes).
 */
async function seedMultiIndustryCategories(): Promise<void> {
  interface SeedCat {
    industry: string;
    categoryName: string;
    categoryCode: string;
    usefulLifeYears: number;
    depreciationMethod: string;
    description: string;
  }

  const INDUSTRY_CATEGORIES: SeedCat[] = [
    // 1. Healthcare & Medical
    {
      industry: "Healthcare & Medical",
      categoryName: "Diagnostic & Medical Imaging",
      categoryCode: "IMG",
      usefulLifeYears: 7,
      depreciationMethod: "straight_line",
      description: "X-Ray machines, CT scanners, MRI units, ultrasound and echocardiogram systems.",
    },
    {
      industry: "Healthcare & Medical",
      categoryName: "Laboratory & Pathology Equipment",
      categoryCode: "LAB",
      usefulLifeYears: 5,
      depreciationMethod: "straight_line",
      description: "Centrifuges, hematology analyzers, microscopes, PCR units, and chemistry analyzers.",
    },
    {
      industry: "Healthcare & Medical",
      categoryName: "Patient Care & Monitoring",
      categoryCode: "PCM",
      usefulLifeYears: 5,
      depreciationMethod: "straight_line",
      description: "Multiparameter patient monitors, infusion pumps, defibrillators, ECG units, and hospital beds.",
    },
    {
      industry: "Healthcare & Medical",
      categoryName: "Surgical & Operating Theatre",
      categoryCode: "SUR",
      usefulLifeYears: 7,
      depreciationMethod: "straight_line",
      description: "Anesthesia workstations, surgical operating lights, electrosurgical units, and autoclaves.",
    },
    {
      industry: "Healthcare & Medical",
      categoryName: "Cold Chain & Vaccine Storage",
      categoryCode: "CLD",
      usefulLifeYears: 7,
      depreciationMethod: "straight_line",
      description: "Solar direct drive fridges, ultra-low temperature freezers (-80C), vaccine cold boxes and temperature loggers.",
    },
    {
      industry: "Healthcare & Medical",
      categoryName: "Mobile Health & Emergency Response",
      categoryCode: "AMB",
      usefulLifeYears: 6,
      depreciationMethod: "straight_line",
      description: "Emergency ambulances, mobile clinic vans, rapid triage sets, and emergency medical kits.",
    },

    // 2. Banking, Finance & Insurance
    {
      industry: "Banking, Finance & Insurance",
      categoryName: "ATMs & Cash Recyclers",
      categoryCode: "ATM",
      usefulLifeYears: 5,
      depreciationMethod: "straight_line",
      description: "Automated Teller Machines, smart cash deposit recyclers, and kiosk terminals.",
    },
    {
      industry: "Banking, Finance & Insurance",
      categoryName: "Point of Sale & Payment Devices",
      categoryCode: "POS",
      usefulLifeYears: 3,
      depreciationMethod: "straight_line",
      description: "Wireless EFTPOS terminals, smart POS checkout registers, card readers, and biometric verifiers.",
    },
    {
      industry: "Banking, Finance & Insurance",
      categoryName: "Vault & Cash Processing Systems",
      categoryCode: "VLT",
      usefulLifeYears: 10,
      depreciationMethod: "straight_line",
      description: "High-speed banknote counters and sorters, currency detectors, cash drop safes, and vault timer locks.",
    },
    {
      industry: "Banking, Finance & Insurance",
      categoryName: "Branch Teller & Counter Stations",
      categoryCode: "BNK",
      usefulLifeYears: 5,
      depreciationMethod: "straight_line",
      description: "Teller authentication stations, UV currency scanners, passport/ID document verifiers.",
    },
    {
      industry: "Banking, Finance & Insurance",
      categoryName: "Financial Security & Transaction Appliances",
      categoryCode: "HSM",
      usefulLifeYears: 5,
      depreciationMethod: "straight_line",
      description: "Hardware Security Modules (HSM), cryptographic transaction servers, financial token signers.",
    },

    // 3. Information Technology & Telecom
    {
      industry: "Information Technology & Telecom",
      categoryName: "Server & Datacenter Infrastructure",
      categoryCode: "SRV",
      usefulLifeYears: 5,
      depreciationMethod: "straight_line",
      description: "Rackmount and blade servers, SAN/NAS storage arrays, server racks, and hyperconverged nodes.",
    },
    {
      industry: "Information Technology & Telecom",
      categoryName: "Networking & Telecommunications",
      categoryCode: "NET",
      usefulLifeYears: 5,
      depreciationMethod: "straight_line",
      description: "Core switches, routers, edge firewalls, fiber transceivers, cellular base station gear, and microwave links.",
    },
    {
      industry: "Information Technology & Telecom",
      categoryName: "End-User Computing & Workstations",
      categoryCode: "CMP",
      usefulLifeYears: 4,
      depreciationMethod: "straight_line",
      description: "Laptops, desktop workstations, all-in-one PCs, monitors, and ergonomic workstation docks.",
    },
    {
      industry: "Information Technology & Telecom",
      categoryName: "Power Backup & UPS Systems",
      categoryCode: "UPS",
      usefulLifeYears: 5,
      depreciationMethod: "straight_line",
      description: "Online uninterruptible power supplies (UPS), inverter units, deep-cycle battery banks, and PDUs.",
    },
    {
      industry: "Information Technology & Telecom",
      categoryName: "Audio-Visual & Conferencing Systems",
      categoryCode: "AV",
      usefulLifeYears: 4,
      depreciationMethod: "straight_line",
      description: "Interactive board displays, video conference codecs, ceiling mic arrays, and digital signage players.",
    },
    {
      industry: "Information Technology & Telecom",
      categoryName: "Printers & Document Scanning",
      categoryCode: "PRN",
      usefulLifeYears: 4,
      depreciationMethod: "straight_line",
      description: "Departmental multifunction copiers, high-capacity duplex scanners, heavy duty plotters.",
    },

    // 4. Transportation, Fleet & Logistics
    {
      industry: "Transportation, Fleet & Logistics",
      categoryName: "Passenger Vehicles & Light Fleet",
      categoryCode: "FLT",
      usefulLifeYears: 5,
      depreciationMethod: "straight_line",
      description: "Staff sedans, 4x4 utility pick-ups, passenger minibuses, and dispatch motorcycles.",
    },
    {
      industry: "Transportation, Fleet & Logistics",
      categoryName: "Heavy Commercial Trucks & Haulage",
      categoryCode: "TRK",
      usefulLifeYears: 8,
      depreciationMethod: "straight_line",
      description: "Heavy cargo lorries, prime movers, flatbeds, refrigerated transport trucks, and water tankers.",
    },
    {
      industry: "Transportation, Fleet & Logistics",
      categoryName: "Warehouse & Material Handling",
      categoryCode: "WHS",
      usefulLifeYears: 7,
      depreciationMethod: "straight_line",
      description: "Electric forklifts, pallet trucks, reach stackers, warehouse racking, and automated conveyor systems.",
    },
    {
      industry: "Transportation, Fleet & Logistics",
      categoryName: "Marine Vessels & Watercraft",
      categoryCode: "MAR",
      usefulLifeYears: 10,
      depreciationMethod: "straight_line",
      description: "Patrol speedboats, river transport barges, outboard engines, and marine GPS equipment.",
    },

    // 5. Facilities, Buildings & Infrastructure
    {
      industry: "Facilities, Buildings & Infrastructure",
      categoryName: "Buildings & Permanent Structures",
      categoryCode: "BLD",
      usefulLifeYears: 25,
      depreciationMethod: "straight_line",
      description: "Administrative headquarters, hospital wings, border posts, regional branch offices, and warehouses.",
    },
    {
      industry: "Facilities, Buildings & Infrastructure",
      categoryName: "Power Generation & Solar Plants",
      categoryCode: "PWR",
      usefulLifeYears: 10,
      depreciationMethod: "straight_line",
      description: "Industrial diesel generators (50KVA-500KVA), solar PV arrays, step-down transformers, and distribution boards.",
    },
    {
      industry: "Facilities, Buildings & Infrastructure",
      categoryName: "HVAC & Central Climate Systems",
      categoryCode: "HVC",
      usefulLifeYears: 8,
      depreciationMethod: "straight_line",
      description: "Chiller systems, variable refrigerant flow (VRF) units, ducted AHUs, and industrial exhaust blowers.",
    },
    {
      industry: "Facilities, Buildings & Infrastructure",
      categoryName: "Water & Sanitation Systems",
      categoryCode: "WTR",
      usefulLifeYears: 12,
      depreciationMethod: "straight_line",
      description: "Deep boreholes, water filtration plants, heavy-duty pressure pumps, overhead storage reservoirs.",
    },
    {
      industry: "Facilities, Buildings & Infrastructure",
      categoryName: "Fire Protection & Safety Systems",
      categoryCode: "FIR",
      usefulLifeYears: 10,
      depreciationMethod: "straight_line",
      description: "Fire alarm control panels, sprinkler pumps, gaseous clean-agent suppression systems, hydrants.",
    },

    // 6. Manufacturing, Mining & Heavy Industry
    {
      industry: "Manufacturing, Mining & Heavy Industry",
      categoryName: "Production & Processing Machinery",
      categoryCode: "MFG",
      usefulLifeYears: 10,
      depreciationMethod: "straight_line",
      description: "Automated filling and packaging lines, industrial milling units, CNC machining centers, and mixers.",
    },
    {
      industry: "Manufacturing, Mining & Heavy Industry",
      categoryName: "Heavy Earthmoving Equipment",
      categoryCode: "HVY",
      usefulLifeYears: 8,
      depreciationMethod: "straight_line",
      description: "Hydraulic excavators, track bulldozers, motor graders, wheel loaders, and dump trucks.",
    },
    {
      industry: "Manufacturing, Mining & Heavy Industry",
      categoryName: "Industrial Compressors & Pneumatics",
      categoryCode: "TLS",
      usefulLifeYears: 7,
      depreciationMethod: "straight_line",
      description: "Rotary screw air compressors, high-pressure washers, heavy-duty welding rigs, and plasma cutters.",
    },

    // 7. Education & Academic Institutions
    {
      industry: "Education & Academic Institutions",
      categoryName: "Smart Classroom & Audio-Visual",
      categoryCode: "EDU",
      usefulLifeYears: 5,
      depreciationMethod: "straight_line",
      description: "Interactive smartboards, digital laser projectors, classroom sound reinforcement, and document cameras.",
    },
    {
      industry: "Education & Academic Institutions",
      categoryName: "Scientific & Research Laboratories",
      categoryCode: "SCI",
      usefulLifeYears: 6,
      depreciationMethod: "straight_line",
      description: "Fume hoods, analytical balances, laboratory spectrometers, optical microscopes, and STEM training stations.",
    },
    {
      industry: "Education & Academic Institutions",
      categoryName: "Vocational & Technical Workshop Equipment",
      categoryCode: "VOC",
      usefulLifeYears: 8,
      depreciationMethod: "straight_line",
      description: "Woodworking machinery, metal turning lathes, automotive diagnostic rigs, and electrical training boards.",
    },

    // 8. Agriculture, Forestry & Natural Resources
    {
      industry: "Agriculture, Forestry & Natural Resources",
      categoryName: "Tractors & Agricultural Implements",
      categoryCode: "AGR",
      usefulLifeYears: 8,
      depreciationMethod: "straight_line",
      description: "Farm tractors, disc ploughs, seeders, combined harvesters, and boom sprayers.",
    },
    {
      industry: "Agriculture, Forestry & Natural Resources",
      categoryName: "Irrigation & Water Distribution",
      categoryCode: "IRR",
      usefulLifeYears: 7,
      depreciationMethod: "straight_line",
      description: "Centre-pivot irrigation, drip distribution manifolds, solar irrigation booster pumps, and water bowsers.",
    },
    {
      industry: "Agriculture, Forestry & Natural Resources",
      categoryName: "Post-Harvest & Processing Equipment",
      categoryCode: "PST",
      usefulLifeYears: 8,
      depreciationMethod: "straight_line",
      description: "Grain driers, maize/coffee milling machinery, fruit sorting lines, and produce cooling chambers.",
    },

    // 9. Government, Law Enforcement & Public Safety
    {
      industry: "Government, Law Enforcement & Public Safety",
      categoryName: "Passport & Document Production",
      categoryCode: "PAS",
      usefulLifeYears: 7,
      depreciationMethod: "straight_line",
      description: "Laser engravers, chip encoders, high-speed passport book printers, and booklet laminators.",
    },
    {
      industry: "Government, Law Enforcement & Public Safety",
      categoryName: "Biometric & Identity Capture",
      categoryCode: "BIO",
      usefulLifeYears: 5,
      depreciationMethod: "straight_line",
      description: "Ten-print fingerprint scanners, dual iris cameras, face capture kits, and mobile enrolment suitcases.",
    },
    {
      industry: "Government, Law Enforcement & Public Safety",
      categoryName: "Border & Security Screening",
      categoryCode: "BDR",
      usefulLifeYears: 7,
      depreciationMethod: "straight_line",
      description: "Dual-view luggage X-ray scanners, walk-through metal detectors, handheld explosives trace detectors.",
    },
    {
      industry: "Government, Law Enforcement & Public Safety",
      categoryName: "Law Enforcement & Tactical Equipment",
      categoryCode: "SEC",
      usefulLifeYears: 5,
      depreciationMethod: "straight_line",
      description: "Secure digital radios, body-worn cameras, speed detection radars, and alcohol breathalyzers.",
    },
    {
      industry: "Government, Law Enforcement & Public Safety",
      categoryName: "Uniforms & Personal Protective Equipment",
      categoryCode: "PPE",
      usefulLifeYears: 2,
      depreciationMethod: "straight_line",
      description: "Ceremonial and service uniforms, ballistic body armor, tactical helmets, and high-visibility gear.",
    },

    // 10. Corporate, Hospitality & Commercial
    {
      industry: "Corporate, Hospitality & Commercial",
      categoryName: "Office Furniture & Executive Fixtures",
      categoryCode: "FF",
      usefulLifeYears: 7,
      depreciationMethod: "straight_line",
      description: "Boardroom conference tables, executive desks, ergonomic mesh seating, and steel filing cabinets.",
    },
    {
      industry: "Corporate, Hospitality & Commercial",
      categoryName: "Commercial Kitchen & Catering",
      categoryCode: "KIT",
      usefulLifeYears: 7,
      depreciationMethod: "straight_line",
      description: "Combi ovens, industrial cold rooms, stainless steel preparation stations, and dishwashers.",
    },
  ];

  // Existing categories mapping update:
  // For categories that already exist by name, assign their correct industry.
  const existingCats = await db
    .select({
      id: assetCategories.id,
      categoryName: assetCategories.categoryName,
      categoryCode: assetCategories.categoryCode,
      industry: assetCategories.industry,
    })
    .from(assetCategories);

  const existingMap = new Map(existingCats.map((c) => [c.categoryName.toLowerCase(), c]));

  let inserted = 0;
  let updated = 0;

  for (const cat of INDUSTRY_CATEGORIES) {
    const existing = existingMap.get(cat.categoryName.toLowerCase());
    if (existing) {
      // Update industry if missing or different
      if (!existing.industry || existing.industry !== cat.industry) {
        await db
          .update(assetCategories)
          .set({ industry: cat.industry })
          .where(eq(assetCategories.id, existing.id));
        updated++;
      }
    } else {
      // Check if code collision exists
      let code = cat.categoryCode;
      const codeExists = existingCats.some((c) => c.categoryCode === code);
      if (codeExists) {
        code = `${cat.categoryCode}1`;
      }

      await db.insert(assetCategories).values({
        industry: cat.industry,
        categoryName: cat.categoryName,
        categoryCode: code,
        description: cat.description,
      });
      inserted++;
    }
  }

  // Also assign appropriate industry to any pre-existing legacy category names
  const LEGACY_INDUSTRY_MAP: Record<string, string> = {
    "ICT & Networking Equipment": "Information Technology & Telecom",
    "Office Equipment & Furniture": "Corporate, Hospitality & Commercial",
    "Fleet Vehicles & Vessels": "Transportation, Fleet & Logistics",
    "Buildings & Infrastructure": "Facilities, Buildings & Infrastructure",
    "Border Control Equipment": "Government, Law Enforcement & Public Safety",
    "Medical Equipment": "Healthcare & Medical",
    "Heavy Machinery": "Manufacturing, Mining & Heavy Industry",
  };

  for (const [name, ind] of Object.entries(LEGACY_INDUSTRY_MAP)) {
    const match = existingMap.get(name.toLowerCase());
    if (match && (!match.industry || match.industry !== ind)) {
      await db
        .update(assetCategories)
        .set({ industry: ind })
        .where(eq(assetCategories.id, match.id));
      updated++;
    }
  }

  if (inserted > 0 || updated > 0) {
    logger.info(
      { inserted, updated, totalConfigured: INDUSTRY_CATEGORIES.length },
      "Auto-seed: multi-industry category catalog initialized and synchronized",
    );
  }
}

