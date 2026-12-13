import { useState } from "react";
import { useLicense } from "@/context/license-context";
import { useOrganization } from "@/context/organization-context";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { useToast } from "@/hooks/use-toast";
import { KeyRound, Copy, Check, ShieldAlert, Lock, Loader2, RefreshCw } from "lucide-react";

export default function ActivateLicense() {
  const { license, activateLicense, refreshLicense } = useLicense();
  const { organization } = useOrganization();
  const { toast } = useToast();
  const [keyInput, setKeyInput] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [copied, setCopied] = useState(false);

  const installationId = license?.installationId || "Loading...";

  const handleCopyId = async () => {
    try {
      await navigator.clipboard.writeText(installationId);
      setCopied(true);
      toast({ title: "Installation ID copied", description: "Send this ID to your software vendor to obtain an activation key." });
      setTimeout(() => setCopied(false), 2500);
    } catch {
      toast({ variant: "destructive", title: "Copy failed", description: "Please highlight and copy the Installation ID manually." });
    }
  };

  const handleActivate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!keyInput.trim()) {
      toast({ variant: "destructive", title: "License key required", description: "Paste your signed AMLIC1 license key." });
      return;
    }
    setSubmitting(true);
    const result = await activateLicense(keyInput.trim());
    setSubmitting(false);
    if (result.ok) {
      toast({ title: "Software Activated", description: result.message });
      setKeyInput("");
    } else {
      toast({ variant: "destructive", title: "Activation Failed", description: result.message });
    }
  };

  const statusLabel: Record<string, string> = {
    unlicensed: "Activation Required",
    expired: "License Expired",
    machine_mismatch: "Hardware / Server Mismatch",
    clock_tampered: "System Clock Tampering Detected",
    invalid_signature: "Invalid License Signature",
    public_key_missing: "Server Public Key Missing",
  };

  return (
    <div className="min-h-screen flex items-center justify-center px-4 py-10 bg-gradient-to-br from-slate-950 via-slate-900 to-slate-950">
      <div className="w-full max-w-lg space-y-4">
        <Card className="border-white/10 shadow-2xl">
          <CardHeader className="text-center border-b pb-5">
            <div className="mx-auto mb-3 w-12 h-12 rounded-xl bg-amber-500/15 text-amber-500 flex items-center justify-center">
              <Lock className="w-6 h-6" />
            </div>
            <CardTitle className="text-xl">{organization.organizationName || "Asset Manager"} — Activation Required</CardTitle>
            <CardDescription className="mt-1">
              This installation must be unlocked with a valid vendor-signed license key bound to this server.
            </CardDescription>
            {license && (
              <div className="pt-2 flex justify-center">
                <Badge variant="destructive" className="gap-1.5">
                  <ShieldAlert className="w-3.5 h-3.5" />
                  {statusLabel[license.status] ?? license.status}
                </Badge>
              </div>
            )}
          </CardHeader>

          <CardContent className="pt-6 space-y-5">
            {license?.message && (
              <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-900 dark:text-amber-200">
                {license.message}
              </div>
            )}

            <div className="space-y-1.5">
              <label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                Step 1 — Share this Server&apos;s Installation ID with Vendor
              </label>
              <div className="flex items-center gap-2">
                <code className="flex-1 rounded-md border bg-muted px-3 py-2.5 font-mono text-sm font-semibold tracking-wider select-all">
                  {installationId}
                </code>
                <Button type="button" variant="outline" size="sm" onClick={handleCopyId} className="shrink-0 h-10">
                  {copied ? <Check className="w-4 h-4 text-green-600" /> : <Copy className="w-4 h-4" />}
                  <span className="ml-1.5">{copied ? "Copied" : "Copy"}</span>
                </Button>
              </div>
              <p className="text-[11px] text-muted-foreground">
                Each license is cryptographically bound to this unique Installation ID and cannot be cloned to unauthorized servers.
              </p>
            </div>

            <form onSubmit={handleActivate} className="space-y-3">
              <div className="space-y-1.5">
                <label htmlFor="license-key-input" className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                  Step 2 — Paste Your Signed License Key
                </label>
                <Textarea
                  id="license-key-input"
                  rows={4}
                  placeholder="AMLIC1.eyJ2IjoxLCJsaWNlbnNlSWQiOiJ..."
                  className="font-mono text-xs"
                  value={keyInput}
                  onChange={(e) => setKeyInput(e.target.value)}
                  disabled={submitting}
                />
              </div>

              <div className="flex items-center gap-2 pt-1">
                <Button type="submit" className="flex-1 gap-2" disabled={submitting || !license?.publicKeyConfigured}>
                  {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <KeyRound className="w-4 h-4" />}
                  {submitting ? "Verifying & Activating..." : "Activate License"}
                </Button>
                <Button type="button" variant="outline" size="icon" onClick={() => refreshLicense()} title="Recheck status">
                  <RefreshCw className="w-4 h-4" />
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
