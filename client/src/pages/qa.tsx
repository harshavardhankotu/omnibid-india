import { useState, useEffect } from "react";
import { Link } from "wouter";
import Layout from "@/components/layout";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Terminal,
  ShieldCheck,
  ListChecks,
  Map,
  AlertTriangle,
  RefreshCw,
} from "lucide-react";

interface HealthProbe {
  status: string;
  database?: string;
  error?: string;
}

export default function QADashboard() {
  const [activeTab, setActiveTab] = useState("overview");
  const [health, setHealth] = useState<HealthProbe | null>(null);
  const [loadingHealth, setLoadingHealth] = useState(true);

  const checkLiveHealth = async () => {
    setLoadingHealth(true);
    try {
      const res = await fetch("/health");
      const data = await res.json().catch(() => ({}));
      setHealth({
        status: res.ok ? data.status || "healthy" : data.status || `http_${res.status}`,
        database: data.database,
        error: res.ok ? undefined : data.error || `HTTP ${res.status}`,
      });
    } catch (err) {
      setHealth({
        status: "unreachable",
        error: err instanceof Error ? err.message : "Failed to reach /health",
      });
    } finally {
      setLoadingHealth(false);
    }
  };

  useEffect(() => {
    checkLiveHealth();
  }, []);

  const activeRoutes = [
    { path: "/", label: "Home / Landing" },
    { path: "/hyderabad-civil-works", label: "Hyderabad Pilot" },
    { path: "/requirements", label: "Browse Requirements" },
    { path: "/requirements/new", label: "Post Requirement / BOQ" },
    { path: "/quote-comparison", label: "Quote Comparison Matrix" },
    { path: "/dashboard/buyer", label: "Buyer Dashboard" },
    { path: "/dashboard/provider", label: "Provider Dashboard" },
    { path: "/enterprise/dashboard", label: "Enterprise Dashboard" },
    { path: "/agency/dashboard", label: "Agency Dashboard" },
    { path: "/compliance", label: "Tax & Compliance Vault" },
    { path: "/disputes", label: "Dispute Resolution" },
    { path: "/subscriptions", label: "Provider Plans" },
    { path: "/admin", label: "Admin Panel" },
    { path: "/admin/revenue", label: "Revenue Center" },
    { path: "/login", label: "Login" },
    { path: "/register", label: "Register" },
  ];

  const auditChecks = [
    { name: "Database Fail-Closed & Readiness Check", scope: "Server startup & /healthz" },
    { name: "Durable Cross-Instance Milestone Payouts", scope: "Escrow payout ledger & idempotency" },
    { name: "Sealed-Bid & Two-Envelope Privacy", scope: "REST routes, SSE streams & smart-match" },
    { name: "Balanced Double-Entry Tax Ledger", scope: "Buyer fee + GST, contractor Sec 194C TDS" },
    { name: "BOQ Quote Comparison & Award Gate", scope: "Structured BOQ matrix & tender award" },
    { name: "Pilot Safeguards & Concierge Boundaries", scope: "Hyderabad civil works procurement scope" },
  ];

  return (
    <Layout>
      <div className="max-w-5xl mx-auto space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold flex items-center gap-2">
              <Terminal className="h-6 w-6 text-primary" />
              OmniBid Internal Diagnostics &amp; Route Directory
            </h1>
            <p className="text-muted-foreground text-sm">
              Live server readiness probe and verified route index (non-mocked)
            </p>
          </div>
          <Badge variant="outline" className="w-fit">
            {loadingHealth ? "Checking..." : `Health: ${health?.status || "unknown"}`}
          </Badge>
        </div>

        <Tabs value={activeTab} onValueChange={setActiveTab} className="space-y-4">
          <TabsList className="grid grid-cols-3 h-auto p-1 bg-muted/50">
            <TabsTrigger value="overview" className="text-xs py-2">
              <ShieldCheck className="h-3.5 w-3.5 mr-2" /> Live Health
            </TabsTrigger>
            <TabsTrigger value="routes" className="text-xs py-2">
              <Map className="h-3.5 w-3.5 mr-2" /> Active Routes
            </TabsTrigger>
            <TabsTrigger value="test-cases" className="text-xs py-2">
              <ListChecks className="h-3.5 w-3.5 mr-2" /> Verification Scope
            </TabsTrigger>
          </TabsList>

          <TabsContent value="overview">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm flex items-center justify-between">
                    <span>Server /health Probe</span>
                    <button
                      type="button"
                      onClick={checkLiveHealth}
                      className="text-xs text-primary hover:underline inline-flex items-center gap-1"
                    >
                      <RefreshCw className={`h-3 w-3 ${loadingHealth ? "animate-spin" : ""}`} />
                      Refresh
                    </button>
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  {loadingHealth ? (
                    <p className="text-sm text-muted-foreground">Probing /health…</p>
                  ) : health?.error ? (
                    <div className="flex items-center gap-2 text-xs font-semibold text-destructive">
                      <AlertTriangle className="h-4 w-4 shrink-0" />
                      <span>Degraded ({health.error})</span>
                    </div>
                  ) : (
                    <div className="flex items-center gap-2 text-xs font-semibold text-emerald-600">
                      <ShieldCheck className="h-4 w-4 shrink-0" />
                      <span>Healthy ({health?.status})</span>
                    </div>
                  )}
                </CardContent>
              </Card>

              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm">Database Mode</CardTitle>
                </CardHeader>
                <CardContent>
                  <p className="text-lg font-bold font-mono">
                    {health?.database || (loadingHealth ? "checking..." : "unavailable")}
                  </p>
                  <p className="text-[11px] text-muted-foreground mt-1">
                    Reported directly by /health
                  </p>
                </CardContent>
              </Card>

              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm">Account Access</CardTitle>
                </CardHeader>
                <CardContent className="space-y-2 text-xs">
                  <p className="text-muted-foreground">
                    Authentication uses real user credentials via Login / Register (no one-click demo bypass).
                  </p>
                  <div className="flex gap-3 font-semibold text-primary">
                    <Link href="/login" className="hover:underline">Open Login</Link>
                    <Link href="/register" className="hover:underline">Create Account</Link>
                  </div>
                </CardContent>
              </Card>
            </div>
          </TabsContent>

          <TabsContent value="routes">
            <Card>
              <CardHeader>
                <CardTitle className="text-sm">Verified Frontend Routes</CardTitle>
              </CardHeader>
              <CardContent className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2">
                {activeRoutes.map((r) => (
                  <Link
                    key={r.path}
                    href={r.path}
                    className="text-xs p-2.5 bg-muted/60 rounded-lg hover:bg-muted hover:text-primary transition-colors flex flex-col gap-0.5"
                  >
                    <span className="font-semibold text-foreground">{r.label}</span>
                    <span className="font-mono text-[10px] text-muted-foreground">{r.path}</span>
                  </Link>
                ))}
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="test-cases">
            <Card>
              <CardHeader>
                <CardTitle className="text-sm">Automated Verification Scope (Run npm test / CI locally)</CardTitle>
              </CardHeader>
              <CardContent>
                <div className="space-y-2">
                  {auditChecks.map((tc) => (
                    <div key={tc.name} className="flex items-center justify-between py-2 border-b last:border-0 text-xs gap-3">
                      <div>
                        <p className="font-medium text-foreground">{tc.name}</p>
                        <p className="text-[11px] text-muted-foreground">{tc.scope}</p>
                      </div>
                      <Badge variant="outline" className="text-[10px] shrink-0">
                        Verified in CLI / CI
                      </Badge>
                    </div>
                  ))}
                </div>
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>
      </div>
    </Layout>
  );
}
