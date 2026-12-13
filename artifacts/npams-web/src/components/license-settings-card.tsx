import { useEffect, useState } from "react";
import { useAuth } from "@/hooks/use-auth";
import { useLicense } from "@/context/license-context";
import { apiFetchJson } from "@/lib/api-fetch";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { KeyRound, Copy, Check, ShieldCheck, ShieldAlert, Loader2 } from "lucide-react";

interface LicenseDetailsResponse {
  valid: boolean;
  locked: boolean;
  enforcement: string;
  status: string;
  message: string;
  publicKeyConfigured: boolean;
  installationId: string;
  daysRemaining: number | null;
  graceDaysRemaining: number | null;
  activatedAt: string | null;
  payload: {
    licenseId: string;
    issuedTo: string;
    tier: string;
    machineFingerprint: string;
    expiresAt: string | null;
    maxOrganizations?: number | null;
    maxUsers?: number | null;
    maxAssets?: number | null;
  } | null;
  usage?: {
    users: number;
    assets: number;
    organizations: number;
  };
}

export function LicenseSettingsCard() {
  const { user } = useAuth();
  const { activateLicense } = useLicense();
  const { toast } = useToast();
  const [details, setDetails] = useState<LicenseDetailsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [keyInput, setKeyInput] = useState("");
  const [activating, setActivating] = useState(false);
  const [copied, setCopied] = useState(false);

  const isSuperAdmin = user?.role === "Super Admin";

  const loadDetails = async () => {
    setLoading(true);
    const r = await apiFetchJson<LicenseDetailsResponse>("/api/v1/license/details");
    if (r.ok && r.data) {
      setDetails(r.data);
    }
    setLoading(false);
  };

  useEffect(() => {
    loadDetails();
  }, []);

  const handleCopy = async () => {
    if (!details?.installationId) return;
    try {
      await navigator.clipboard.writeText(details.installationId);
      setCopied(true);
      toast({ title: "Installation ID copied" });
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast({ variant: "destructive", title: "Copy failed" });
    }
  };

  const handleActivate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!keyInput.trim()) return;
    setActivating(true);
    const res = await activateLicense(keyInput.trim());
    setActivating(false);
    if (res.ok) {
      toast({ title: "License Activated", description: res.message });
      setKeyInput("");
      loadDetails();
    } else {
      toast({ variant: "destructive", title: "Activation Failed", description: res.message });
    }
  };

  const badgeVariant =
    details?.status === "active"
      ? "default"
      : details?.status === "grace_period"
      ? "secondary"
      : "destructive";

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div>
            <CardTitle className="flex items-center gap-2">
              <KeyRound className="w-5 h-5 text-primary" />
              Software License &amp; Activation
            </CardTitle>
            <CardDescription>
              Hardware-bound Ed25519 license verification for this installation.
            </CardDescription>
          </div>
          {details && (
            <Badge variant={badgeVariant} className="gap-1 capitalize">
              {details.valid ? <ShieldCheck className="w-3.5 h-3.5" /> : <ShieldAlert className="w-3.5 h-3.5" />}
              {details.status.replace(/_/g, " ")}
            </Badge>
          )}
        </div>
      </CardHeader>

      <CardContent className="space-y-5">
        {loading ? (
          <p className="text-sm text-muted-foreground">Loading license status...</p>
        ) : !details ? (
          <p className="text-sm text-muted-foreground">Could not retrieve license information.</p>
        ) : (
          <>
            <div className="space-y-1.5">
              <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                Server Installation ID
              </p>
              <div className="flex items-center gap-2">
                <code className="flex-1 rounded-md border bg-muted px-3 py-2 font-mono text-xs sm:text-sm font-semibold select-all">
                  {details.installationId}
                </code>
                <Button type="button" variant="outline" size="sm" onClick={handleCopy}>
                  {copied ? <Check className="w-4 h-4 text-green-600" /> : <Copy className="w-4 h-4" />}
                  <span className="ml-1.5">{copied ? "Copied" : "Copy"}</span>
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">{details.message}</p>
            </div>

            {details.payload && (
              <div className="grid sm:grid-cols-2 md:grid-cols-3 gap-3 rounded-lg border bg-muted/20 p-4 text-sm">
                <div>
                  <p className="text-xs text-muted-foreground">Licensed To</p>
                  <p className="font-semibold">{details.payload.issuedTo}</p>
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">License ID</p>
                  <p className="font-mono text-xs font-medium mt-0.5">{details.payload.licenseId}</p>
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">Tier &amp; Mode</p>
                  <p className="font-medium capitalize">{details.payload.tier} ({details.enforcement})</p>
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">Expires</p>
                  <p className="font-medium">
                    {details.payload.expiresAt
                      ? `${details.payload.expiresAt.slice(0, 10)}${details.daysRemaining !== null ? ` (${details.daysRemaining}d)` : ""}`
                      : "Perpetual"}
                  </p>
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">Users Usage</p>
                  <p className="font-medium">
                    {details.usage?.users ?? 0} / {details.payload.maxUsers ?? "Unlimited"}
                  </p>
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">Assets / Orgs Usage</p>
                  <p className="font-medium">
                    {details.usage?.assets ?? 0} / {details.payload.maxAssets ?? "∞"} assets · {details.usage?.organizations ?? 0} / {details.payload.maxOrganizations ?? "∞"} orgs
                  </p>
                </div>
              </div>
            )}

            {isSuperAdmin && (
              <form onSubmit={handleActivate} className="space-y-3 pt-2 border-t">
                <div className="space-y-1.5">
                  <label htmlFor="settings-license-key" className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                    {details.valid ? "Update / Renew License Key" : "Activate License Key"}
                  </label>
                  <Textarea
                    id="settings-license-key"
                    rows={3}
                    placeholder="Paste signed AMLIC1.... license key from your software vendor"
                    className="font-mono text-xs"
                    value={keyInput}
                    onChange={(e) => setKeyInput(e.target.value)}
                    disabled={activating}
                  />
                </div>
                <Button type="submit" disabled={activating || !keyInput.trim() || !details.publicKeyConfigured}>
                  {activating ? <Loader2 className="w-4 h-4 animate-spin mr-1.5" /> : <KeyRound className="w-4 h-4 mr-1.5" />}
                  {activating ? "Verifying..." : details.valid ? "Apply New License Key" : "Activate License"}
                </Button>
              </form>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}
