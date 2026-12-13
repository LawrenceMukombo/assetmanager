import { ReactNode } from "react";
import { Link } from "wouter";
import { Sidebar } from "./sidebar";
import { Header } from "./header";
import { MobileNav } from "./mobile-nav";
import { SidebarProvider } from "@/components/ui/sidebar";
import { useLicense } from "@/context/license-context";
import { AlertTriangle } from "lucide-react";

export function AppShell({ children }: { children: ReactNode }) {
  const { license } = useLicense();

  const showLicenseBanner =
    license &&
    (license.status === "grace_period" ||
      (license.status === "active" && license.daysRemaining !== null && license.daysRemaining <= 30));

  return (
    <SidebarProvider>
      <div className="flex min-h-screen w-full bg-background">
        <Sidebar />
        <div className="flex flex-col flex-1 overflow-hidden w-full">
          <Header />
          {showLicenseBanner && (
            <div className="bg-amber-500/15 border-b border-amber-500/30 px-4 py-2 text-xs text-amber-900 dark:text-amber-200 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                <span>
                  {license.status === "grace_period"
                    ? `License expired — ${license.graceDaysRemaining ?? 0} day(s) left in grace period before lockout.`
                    : `Software license expires in ${license.daysRemaining} day(s).`}
                </span>
              </div>
              <Link href="/settings" className="font-semibold underline whitespace-nowrap">
                Manage License
              </Link>
            </div>
          )}
          <main className="flex-1 overflow-auto pb-20 md:pb-8">
            <div className="mx-auto w-full max-w-[1400px] px-4 py-5 md:px-8 md:py-7 space-y-6">
              {children}
            </div>
          </main>
        </div>
      </div>
      <MobileNav />
    </SidebarProvider>
  );
}
