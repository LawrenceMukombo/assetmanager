import { createContext, useContext, useState, useEffect, useCallback, ReactNode } from "react";
import { apiFetchJson } from "@/lib/api-fetch";

export interface PublicLicenseStatus {
  valid: boolean;
  locked: boolean;
  enforcement: "strict" | "grace" | "off";
  status:
    | "active"
    | "grace_period"
    | "unlicensed"
    | "expired"
    | "machine_mismatch"
    | "clock_tampered"
    | "invalid_signature"
    | "public_key_missing";
  message: string;
  publicKeyConfigured: boolean;
  installationId: string;
  issuedTo: string | null;
  licenseId: string | null;
  tier: string | null;
  expiresAt: string | null;
  daysRemaining: number | null;
  graceDaysRemaining: number | null;
  activatedAt: string | null;
}

interface LicenseContextType {
  license: PublicLicenseStatus | null;
  isLoading: boolean;
  refreshLicense: () => Promise<void>;
  activateLicense: (licenseKey: string) => Promise<{ ok: boolean; message: string }>;
}

const LicenseContext = createContext<LicenseContextType | undefined>(undefined);

export function LicenseProvider({ children }: { children: ReactNode }) {
  const [license, setLicense] = useState<PublicLicenseStatus | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  const refreshLicense = useCallback(async () => {
    try {
      const res = await fetch("/api/v1/license/status");
      if (res.ok) {
        const json = await res.json();
        if (json?.data) {
          setLicense(json.data as PublicLicenseStatus);
        }
      }
    } catch {
      // Non-fatal: do not hard-lock on transient network errors
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    refreshLicense();
  }, [refreshLicense]);

  const activateLicense = useCallback(
    async (licenseKey: string): Promise<{ ok: boolean; message: string }> => {
      const res = await apiFetchJson<any>("/api/v1/license/activate", {
        method: "POST",
        body: JSON.stringify({ licenseKey }),
      });
      if (res.ok) {
        await refreshLicense();
        return { ok: true, message: res.message || "License activated successfully." };
      }
      return { ok: false, message: res.message || "License activation failed." };
    },
    [refreshLicense],
  );

  return (
    <LicenseContext.Provider value={{ license, isLoading, refreshLicense, activateLicense }}>
      {children}
    </LicenseContext.Provider>
  );
}

export function useLicense() {
  const ctx = useContext(LicenseContext);
  if (!ctx) {
    throw new Error("useLicense must be used within a LicenseProvider");
  }
  return ctx;
}
