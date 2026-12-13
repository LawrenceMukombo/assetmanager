import { pgTable, uuid, varchar, text, timestamp } from "drizzle-orm/pg-core";

export const systemLicense = pgTable("system_license", {
  id: uuid("id").primaryKey().defaultRandom(),
  installationSalt: varchar("installation_salt", { length: 128 }).notNull(),
  machineFingerprint: varchar("machine_fingerprint", { length: 64 }),
  licenseKey: text("license_key"),
  licenseId: varchar("license_id", { length: 120 }),
  issuedTo: varchar("issued_to", { length: 255 }),
  tier: varchar("tier", { length: 50 }),
  expiresAt: timestamp("expires_at"),
  activatedAt: timestamp("activated_at"),
  activatedBy: uuid("activated_by"),
  lastSeenAt: timestamp("last_seen_at").notNull().defaultNow(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export type SystemLicense = typeof systemLicense.$inferSelect;
export type InsertSystemLicense = typeof systemLicense.$inferInsert;
