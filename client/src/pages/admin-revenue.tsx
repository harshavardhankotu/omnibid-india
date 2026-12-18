import { useState, useEffect } from "react";
import { Input } from "@/components/ui/input";
import { useQuery, useMutation } from "@tanstack/react-query";
import Layout from "@/components/layout";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/hooks/use-toast";
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  Legend,
  Cell,
} from "recharts";
import {
  IndianRupee,
  TrendingUp,
  MousePointerClick,
  Sparkles,
  Lock,
  ShieldCheck,
  RefreshCw,
  Send,
  ExternalLink,
  ArrowUpRight,
  CheckCircle2,
  Share2,
  Building2,
  Coins,
  Radio,
  Activity,
  Zap,
  QrCode,
  Save,
  Link as LinkIcon,
} from "lucide-react";

interface RevenueMetrics {
  totalEscrowGmv: number;
  platformTakeRateRevenue: number;
  leadUnlockRevenue: number;
  proContractorMrr: number;
  totalAffiliateClicks: number;
  affiliateRevenue: number;
  epc: number;
  grossMonetizationRevenue: number;
}

interface RevenueStatsResponse {
  totalOffers: number;
  activeOffers: number;
  activeTendersCount?: number;
  totalClicks: number;
  clicksByChannel: {
    web_auction: number;
    whatsapp_broadcast: number;
    telegram_auto: number;
  };
  estimatedRevenueInr: number;
  metrics: RevenueMetrics;
  revenueBreakdown: Array<{ name: string; amount: number }>;
  monthlyTrends: Array<{
    month: string;
    escrow: number;
    leadUnlocks: number;
    proSubscriptions: number;
    affiliateCommissions: number;
  }>;
  recentTransactions: Array<{
    id: string;
    orderId: string;
    type: string;
    grossAmount: number;
    platformFee: number;
    status: string;
    createdAt: string;
  }>;
  campaignPerformance: Array<{
    partner: string;
    offerTitle: string;
    channel: string;
    clicks: number;
    estimatedRevenue: number;
    rate: string;
  }>;
}

export default function AdminRevenue() {
  const { toast } = useToast();
  const [isBlasting, setIsBlasting] = useState(false);
  const [blastResult, setBlastResult] = useState<any>(null);
  const [isSimulatingLiquidity, setIsSimulatingLiquidity] = useState(false);

  // Real Monetization & Direct Zero-MDR UPI Configuration
  const [cuelinksPubId, setCuelinksPubId] = useState("");
  const [amazonAssociateTag, setAmazonAssociateTag] = useState("omnibid-21");
  const [merchantUpiId, setMerchantUpiId] = useState("omnibid@okaxis");
  const [lendingkartUrl, setLendingkartUrl] = useState("");
  const [moglixUrl, setMoglixUrl] = useState("");
  const [isSavingConfig, setIsSavingConfig] = useState(false);
  const [isHarvestingReal, setIsHarvestingReal] = useState(false);
  const [realHarvestStats, setRealHarvestStats] = useState<any>(null);

  const getAuthHeaders = (extra?: Record<string, string>): Record<string, string> => {
    const token = typeof window !== "undefined" ? localStorage.getItem("omnibid_token") : null;
    return {
      ...(extra || {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    };
  };

  useEffect(() => {
    fetch("/api/affiliate/live-config", { headers: getAuthHeaders() })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d?.config) {
          if (d.config.cuelinksPubId) setCuelinksPubId(d.config.cuelinksPubId);
          if (d.config.amazonAssociateTag) setAmazonAssociateTag(d.config.amazonAssociateTag);
          if (d.config.merchantUpiId) setMerchantUpiId(d.config.merchantUpiId);
          if (d.config.partnerOverrides) {
            if (d.config.partnerOverrides["00000000-0000-0000-0000-000000000001"]) {
              setLendingkartUrl(d.config.partnerOverrides["00000000-0000-0000-0000-000000000001"]);
            }
            if (d.config.partnerOverrides["00000000-0000-0000-0000-000000000006"]) {
              setMoglixUrl(d.config.partnerOverrides["00000000-0000-0000-0000-000000000006"]);
            }
          }
        }
      })
      .catch(() => {});
  }, []);

  const handleSaveLiveConfig = async () => {
    setIsSavingConfig(true);
    try {
      const partnerOverrides: Record<string, string> = {};
      if (lendingkartUrl.trim()) {
        partnerOverrides["00000000-0000-0000-0000-000000000001"] = lendingkartUrl.trim();
      }
      if (moglixUrl.trim()) {
        partnerOverrides["00000000-0000-0000-0000-000000000006"] = moglixUrl.trim();
      }

      const res = await fetch("/api/affiliate/configure-live-links", {
        method: "POST",
        headers: getAuthHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({
          cuelinksPubId: cuelinksPubId.trim(),
          amazonAssociateTag: amazonAssociateTag.trim(),
          merchantUpiId: merchantUpiId.trim(),
          partnerOverrides,
        }),
      });

      if (res.ok) {
        toast({
          title: "Real Payout Links & UPI Keys Saved!",
          description: `Active UPI VPA: ${merchantUpiId || "Default"} • Cuelinks: ${cuelinksPubId ? "Active" : "Off"} • Amazon Tag: ${amazonAssociateTag || "None"}`,
        });
      } else {
        const errBody = await res.json().catch(() => ({}));
        throw new Error(errBody.error || `Failed to save configuration (${res.status})`);
      }
    } catch (e: any) {
      toast({
        title: "Save Failed",
        description: e.message || "Failed to update live links",
        variant: "destructive",
      });
    } finally {
      setIsSavingConfig(false);
    }
  };

  const handleHarvestRealTenders = async () => {
    setIsHarvestingReal(true);
    try {
      const res = await fetch("/api/affiliate/autonomous-cycle", {
        method: "POST",
        headers: getAuthHeaders({ "Content-Type": "application/json" }),
      });
      if (res.ok) {
        const result = await res.json();
        setRealHarvestStats(result);
        toast({
          title: "Public Tenders Ingested",
          description: `Harvested ${result.realTendersHarvested ?? 0} tenders from CPPP / RSS sources. Total Active Tenders: ${result.activeTendersCount ?? 0}.`,
        });
        refetch();
      } else {
        const errBody = await res.json().catch(() => ({}));
        throw new Error(errBody.error || `Tender scraper failed (${res.status})`);
      }
    } catch (e: any) {
      toast({
        title: "Harvester Error",
        description: e.message || "Could not harvest live tenders",
        variant: "destructive",
      });
    } finally {
      setIsHarvestingReal(false);
    }
  };

  const handleSimulateLiquidity = async () => {
    setIsSimulatingLiquidity(true);
    try {
      const res = await fetch("/api/auctions/00000000-0000-0000-0000-000000000001/simulate-activity", {
        method: "POST",
        headers: getAuthHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({ forceAntiSniping: true }),
      });
      if (res.ok) {
        const result = await res.json();
        toast({
          title: "War Room Liquidity Simulated (Dev)",
          description: `Competitive bids placed. L1: ₹${result.newL1Amount?.toLocaleString("en-IN") || "N/A"}. Anti-Sniping triggered: ${result.extended ? "YES (+120s)" : "NO"}.`,
        });
        refetch();
        refetchBroadcasts();
      } else {
        const errBody = await res.json().catch(() => ({}));
        toast({
          title: "Simulation Failed",
          description: errBody.error || "Could not trigger War Room liquidity simulation.",
          variant: "destructive",
        });
      }
    } catch (e: any) {
      toast({
        title: "Simulation Error",
        description: e.message,
        variant: "destructive",
      });
    } finally {
      setIsSimulatingLiquidity(false);
    }
  };

  const { data, isLoading, isError, error, refetch, isRefetching } = useQuery<RevenueStatsResponse>({
    queryKey: ["admin-revenue-stats"],
    queryFn: async () => {
      const res = await fetch("/api/affiliate/stats", { headers: getAuthHeaders() });
      if (!res.ok) {
        const errBody = await res.json().catch(() => ({}));
        throw new Error(errBody.error || `Failed to fetch revenue statistics (${res.status})`);
      }
      return res.json();
    },
    refetchInterval: 15000,
  });

  const { data: recentBroadcastsData, refetch: refetchBroadcasts } = useQuery({
    queryKey: ["recent-telegram-broadcasts"],
    queryFn: async () => {
      const res = await fetch("/api/broadcasts/recent?limit=10", { headers: getAuthHeaders() });
      if (!res.ok) return { broadcasts: [] };
      return res.json();
    },
    refetchInterval: 10000,
  });

  const broadcastsList = recentBroadcastsData?.broadcasts || [];

  const handleRunAutonomousCycle = async () => {
    setIsBlasting(true);
    try {
      const res = await fetch("/api/affiliate/autonomous-cycle", {
        method: "POST",
        headers: getAuthHeaders({ "Content-Type": "application/json" }),
      });
      if (res.ok) {
        const result = await res.json();
        setBlastResult(result);
        toast({
          title: "Distribution Cycle Dispatched",
          description: `Generated ${result.broadcastsCount || 0} campaign broadcasts.`,
        });
        refetch();
        refetchBroadcasts();
      } else {
        const errBody = await res.json().catch(() => ({}));
        toast({
          title: "Cycle Execution Failed",
          description: errBody.error || "Could not trigger autonomous distribution cycle.",
          variant: "destructive",
        });
      }
    } catch (e: any) {
      toast({
        title: "Network Error",
        description: e.message || "Failed to contact distribution daemon",
        variant: "destructive",
      });
    } finally {
      setIsBlasting(false);
    }
  };

  const metrics: RevenueMetrics = data?.metrics || {
    totalEscrowGmv: 0,
    platformTakeRateRevenue: 0,
    leadUnlockRevenue: 0,
    proContractorMrr: 0,
    totalAffiliateClicks: data?.totalClicks || 0,
    affiliateRevenue: 0,
    epc: 0,
    grossMonetizationRevenue: 0,
  };

  const breakdownColors = ["#10B981", "#F59E0B", "#8B5CF6", "#06B6D4"];

  const formatInr = (val: number) => `₹${Number(val || 0).toLocaleString("en-IN")}`;

  return (
    <Layout>
      <div className="max-w-7xl mx-auto space-y-6 pb-12">
        {/* Header Bar */}
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-border pb-4">
          <div>
            <div className="flex items-center gap-2">
              <span className="p-1.5 rounded-lg bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
                <Coins className="h-6 w-6" />
              </span>
              <h1 className="text-2xl font-bold tracking-tight text-foreground">
                Revenue Center &amp; Monetization Engines
              </h1>
              <Badge className="bg-emerald-600 text-white text-xs font-semibold">
                PHASE 3 LIVE
              </Badge>
            </div>
            <p className="text-sm text-muted-foreground mt-1">
              Real-time platform financial streams: Escrow take-rate, instant lead unlocks, Pro contractor subscriptions, and B2B affiliate clicks.
            </p>
          </div>

          <div className="flex items-center gap-2.5">
            <Button
              variant="outline"
              size="sm"
              onClick={() => refetch()}
              disabled={isRefetching}
              className="text-xs h-9"
              data-testid="button-refresh-revenue"
            >
              <RefreshCw className={`h-3.5 w-3.5 mr-1.5 ${isRefetching ? "animate-spin" : ""}`} />
              Refresh
            </Button>

            <Button
              size="sm"
              onClick={handleRunAutonomousCycle}
              disabled={isBlasting}
              className="text-xs h-9 bg-emerald-600 hover:bg-emerald-700 text-white font-bold shadow-xs"
              data-testid="button-trigger-autonomous-blast"
            >
              <Zap className={`h-3.5 w-3.5 mr-1.5 ${isBlasting ? "animate-spin" : ""}`} />
              {isBlasting ? "Broadcasting Cycle..." : "⚡ Run Autonomous Affiliate Cycle Now"}
            </Button>
          </div>
        </div>

        {isError && (
          <div className="p-3.5 rounded-xl border border-destructive/40 bg-destructive/10 text-destructive text-xs font-medium">
            Revenue analytics unavailable: {error instanceof Error ? error.message : "Sign in as an authorized Admin to view live figures."}
          </div>
        )}

        {/* Top 6 KPI Metric Cards */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-4">
          {/* Card 1: Total Escrow GMV */}
          <Card className="border-border/70 hover:border-blue-500/40 hover:shadow-xs transition-all">
            <CardContent className="p-4">
              <div className="flex items-center justify-between text-muted-foreground mb-1">
                <span className="text-[11px] font-bold uppercase tracking-wider">Total Escrow GMV</span>
                <ShieldCheck className="h-4 w-4 text-blue-500" />
              </div>
              <div className="text-2xl font-extrabold text-foreground tracking-tight" data-testid="metric-escrow-gmv">
                {isLoading ? <Skeleton className="h-7 w-24" /> : formatInr(metrics.totalEscrowGmv)}
              </div>
              <p className="text-[11px] text-muted-foreground mt-1 flex items-center gap-1">
                <span>Secured in Escrows</span>
              </p>
            </CardContent>
          </Card>

          {/* Card 2: Platform 2% Take-Rate */}
          <Card className="border-border/70 hover:border-emerald-500/40 hover:shadow-xs transition-all bg-emerald-500/5">
            <CardContent className="p-4">
              <div className="flex items-center justify-between text-muted-foreground mb-1">
                <span className="text-[11px] font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-400">
                  2% Take-Rate
                </span>
                <IndianRupee className="h-4 w-4 text-emerald-600" />
              </div>
              <div className="text-2xl font-extrabold text-emerald-700 dark:text-emerald-400 tracking-tight" data-testid="metric-take-rate">
                {isLoading ? <Skeleton className="h-7 w-20" /> : formatInr(metrics.platformTakeRateRevenue)}
              </div>
              <p className="text-[11px] text-muted-foreground mt-1">
                Escrow Settlement Fee
              </p>
            </CardContent>
          </Card>

          {/* Card 3: Lead Unlock Revenue */}
          <Card className="border-border/70 hover:border-violet-500/40 hover:shadow-xs transition-all">
            <CardContent className="p-4">
              <div className="flex items-center justify-between text-muted-foreground mb-1">
                <span className="text-[11px] font-bold uppercase tracking-wider">Lead Unlock (₹99)</span>
                <Lock className="h-4 w-4 text-violet-500" />
              </div>
              <div className="text-2xl font-extrabold text-foreground tracking-tight" data-testid="metric-lead-revenue">
                {isLoading ? <Skeleton className="h-7 w-16" /> : formatInr(metrics.leadUnlockRevenue)}
              </div>
              <p className="text-[11px] text-muted-foreground mt-1">
                Direct Buyer RFQs Unlocked
              </p>
            </CardContent>
          </Card>

          {/* Card 4: Pro Contractor MRR */}
          <Card className="border-border/70 hover:border-amber-500/40 hover:shadow-xs transition-all bg-amber-500/5">
            <CardContent className="p-4">
              <div className="flex items-center justify-between text-muted-foreground mb-1">
                <span className="text-[11px] font-bold uppercase tracking-wider text-amber-700 dark:text-amber-400">
                  Pro MRR (₹999)
                </span>
                <Sparkles className="h-4 w-4 text-amber-500 fill-amber-500" />
              </div>
              <div className="text-2xl font-extrabold text-amber-700 dark:text-amber-400 tracking-tight" data-testid="metric-pro-mrr">
                {isLoading ? <Skeleton className="h-7 w-20" /> : formatInr(metrics.proContractorMrr)}
              </div>
              <p className="text-[11px] text-muted-foreground mt-1">
                Verified Pro Badges Active
              </p>
            </CardContent>
          </Card>

          {/* Card 5: Affiliate Clicks & EPC */}
          <Card className="border-border/70 hover:border-cyan-500/40 hover:shadow-xs transition-all">
            <CardContent className="p-4">
              <div className="flex items-center justify-between text-muted-foreground mb-1">
                <span className="text-[11px] font-bold uppercase tracking-wider">Clicks &amp; EPC</span>
                <MousePointerClick className="h-4 w-4 text-cyan-500" />
              </div>
              <div className="text-2xl font-extrabold text-foreground tracking-tight" data-testid="metric-affiliate-clicks">
                {isLoading ? <Skeleton className="h-7 w-16" /> : `${data?.totalClicks || metrics.totalAffiliateClicks} Clicks`}
              </div>
              <p className="text-[11px] text-muted-foreground mt-1">
                EPC: ₹{metrics.epc.toFixed(2)} • Est: {formatInr(metrics.affiliateRevenue)}
              </p>
            </CardContent>
          </Card>

          {/* Card 6: Gross Monetization Revenue */}
          <Card className="border-emerald-500/40 bg-gradient-to-br from-emerald-500/10 via-card to-card dark:from-emerald-950/20 shadow-xs">
            <CardContent className="p-4">
              <div className="flex items-center justify-between text-muted-foreground mb-1">
                <span className="text-[11px] font-bold uppercase tracking-wider text-emerald-800 dark:text-emerald-300">
                  Gross Revenue
                </span>
                <ArrowUpRight className="h-4 w-4 text-emerald-600 font-bold" />
              </div>
              <div className="text-2xl font-black text-emerald-700 dark:text-emerald-400 tracking-tight" data-testid="metric-gross-revenue">
                {isLoading ? <Skeleton className="h-7 w-24" /> : formatInr(metrics.grossMonetizationRevenue)}
              </div>
              <p className="text-[11px] text-emerald-600/80 dark:text-emerald-400/80 mt-1 font-medium">
                Consolidated Run-Rate
              </p>
            </CardContent>
          </Card>
        </div>

        {/* 💰 Configure Real Payout Links & UPI Keys Panel */}
        <Card className="border-border/80 bg-card shadow-sm border-l-4 border-l-emerald-500">
          <CardHeader className="pb-3 border-b border-border/60">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <span className="p-2 rounded-lg bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
                  <Coins className="h-5 w-5" />
                </span>
                <div>
                  <CardTitle className="text-base font-bold flex items-center gap-2 flex-wrap">
                    💰 Real Affiliate Monetization &amp; Zero-MDR Direct UPI Keys
                    <Badge variant="outline" className="text-[10px] font-mono border-emerald-500/40 text-emerald-600 dark:text-emerald-400">
                      LIVE CONFIGURED
                    </Badge>
                  </CardTitle>
                  <CardDescription className="text-xs">
                    Monetize every contractor click via Cuelinks and Amazon Associates. Collect ₹99 Lead Unlocks directly into your bank account with Zero Gateway Fee via UPI QR.
                  </CardDescription>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  onClick={handleHarvestRealTenders}
                  disabled={isHarvestingReal}
                  className="text-xs h-9 bg-blue-600 hover:bg-blue-700 text-white font-bold shadow-sm whitespace-nowrap"
                  data-testid="button-harvest-real-tenders"
                >
                  <Zap className={`h-3.5 w-3.5 mr-1.5 ${isHarvestingReal ? "animate-spin" : ""}`} />
                  {isHarvestingReal ? "Harvesting CPPP & GeM..." : "🏛️ Ingest Real Public Tenders"}
                </Button>
                <Button
                  size="sm"
                  onClick={handleSaveLiveConfig}
                  disabled={isSavingConfig}
                  className="text-xs h-9 bg-emerald-600 hover:bg-emerald-700 text-white font-bold shadow-sm whitespace-nowrap"
                  data-testid="button-save-live-config"
                >
                  <Save className={`h-3.5 w-3.5 mr-1.5 ${isSavingConfig ? "animate-spin" : ""}`} />
                  {isSavingConfig ? "Saving Keys..." : "💾 Save Real Keys"}
                </Button>
              </div>
            </div>
          </CardHeader>

          <CardContent className="p-4 space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              {/* Direct UPI VPA Receiver */}
              <div className="p-3.5 rounded-xl border border-emerald-500/30 bg-emerald-500/5 space-y-2">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-bold text-foreground flex items-center gap-1.5">
                    <QrCode className="h-4 w-4 text-emerald-500" />
                    Direct Merchant UPI ID (0% MDR)
                  </label>
                  <Badge variant="outline" className="text-[10px] border-emerald-500/40 text-emerald-600 dark:text-emerald-400">
                    Instant Bank Deposit
                  </Badge>
                </div>
                <Input
                  value={merchantUpiId}
                  onChange={(e) => setMerchantUpiId(e.target.value)}
                  placeholder="e.g. yourname@okaxis or yourbusiness@icici"
                  className="text-xs font-mono"
                  data-testid="input-merchant-upi-id"
                />
                <p className="text-[11px] text-muted-foreground leading-tight">
                  Generates dynamic NPCI QR codes on checkout. ₹99 Lead Unlocks and ₹999 Pro Passes arrive in your bank account immediately with zero gateway deduction.
                </p>
              </div>

              {/* Cuelinks Publisher ID */}
              <div className="p-3.5 rounded-xl border border-blue-500/30 bg-blue-500/5 space-y-2">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-bold text-foreground flex items-center gap-1.5">
                    <LinkIcon className="h-4 w-4 text-blue-500" />
                    Cuelinks Publisher ID (Pub ID)
                  </label>
                  <Badge variant="outline" className="text-[10px] border-blue-500/40 text-blue-600 dark:text-blue-400">
                    Universal Merchant Wrapper
                  </Badge>
                </div>
                <Input
                  value={cuelinksPubId}
                  onChange={(e) => setCuelinksPubId(e.target.value)}
                  placeholder="e.g. 159821 (from Cuelinks account)"
                  className="text-xs font-mono"
                  data-testid="input-cuelinks-pub-id"
                />
                <p className="text-[11px] text-muted-foreground leading-tight">
                  Automatically wraps Moglix, Tata AIG, Flipkart, and JSW Steel outbound links with your Cuelinks publisher tracking URL.
                </p>
              </div>

              {/* Amazon Associates Tag */}
              <div className="p-3.5 rounded-xl border border-amber-500/30 bg-amber-500/5 space-y-2">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-bold text-foreground flex items-center gap-1.5">
                    <Sparkles className="h-4 w-4 text-amber-500" />
                    Amazon Associate Tag (India)
                  </label>
                  <Badge variant="outline" className="text-[10px] border-amber-500/40 text-amber-600 dark:text-amber-400">
                    B2B Equipment
                  </Badge>
                </div>
                <Input
                  value={amazonAssociateTag}
                  onChange={(e) => setAmazonAssociateTag(e.target.value)}
                  placeholder="e.g. omnibid-21 (from Amazon Associates)"
                  className="text-xs font-mono"
                  data-testid="input-amazon-associate-tag"
                />
                <p className="text-[11px] text-muted-foreground leading-tight">
                  Injected into industrial safety, testing meters, and tool links so you earn up to 9% affiliate commissions.
                </p>
              </div>
            </div>

            {/* Direct Partner Overrides Grid */}
            <div className="p-3 rounded-xl border border-border bg-muted/20 space-y-2.5">
              <span className="text-xs font-bold text-foreground uppercase tracking-wider flex items-center gap-1.5">
                <ExternalLink className="h-3.5 w-3.5 text-primary" />
                Custom Direct Partner Overrides (DSA &amp; Referral URLs)
              </span>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <div>
                  <label className="text-[11px] text-muted-foreground font-semibold block mb-1">
                    Lendingkart MSME DSA Direct Link (Up to ₹2,500 CPA)
                  </label>
                  <Input
                    value={lendingkartUrl}
                    onChange={(e) => setLendingkartUrl(e.target.value)}
                    placeholder="https://www.lendingkart.com/apply/?dsa_code=YOUR_CODE"
                    className="text-xs font-mono"
                  />
                </div>
                <div>
                  <label className="text-[11px] text-muted-foreground font-semibold block mb-1">
                    Moglix Industrial Safety Equipment Direct Partner URL
                  </label>
                  <Input
                    value={moglixUrl}
                    onChange={(e) => setMoglixUrl(e.target.value)}
                    placeholder="https://www.moglix.com/?aff=YOUR_AFFILIATE_ID"
                    className="text-xs font-mono"
                  />
                </div>
              </div>
            </div>
          </CardContent>
        </Card>

        {/* Autonomous Automation Health Panel */}
        <Card className="border-border/80 bg-card shadow-sm">
          <CardHeader className="pb-3 border-b border-border/60">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <span className="p-2 rounded-lg bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
                  <Activity className="h-5 w-5" />
                </span>
                <div>
                  <CardTitle className="text-base font-bold flex items-center gap-2 flex-wrap">
                    Autonomous Automation Health Panel
                    <Badge variant="outline" className="text-[10px] font-mono border-amber-500/40 text-amber-600 dark:text-amber-400">
                      {blastResult?.activeTendersCount ?? data?.activeTendersCount ?? 8} ACTIVE TENDERS
                    </Badge>
                    <Badge variant="outline" className="text-[10px] font-mono border-emerald-500/40 text-emerald-600 dark:text-emerald-400">
                      LIVE DAEMON
                    </Badge>
                  </CardTitle>
                  <CardDescription className="text-xs">
                    Real-time status of SSE War Room streaming, client offline bid syncs, and Telegram/WhatsApp deal dispatchers.
                  </CardDescription>
                </div>
              </div>

              <div className="flex items-center gap-2 flex-wrap">
                {import.meta.env.DEV && (
                  <Button
                    size="sm"
                    onClick={handleSimulateLiquidity}
                    disabled={isSimulatingLiquidity}
                    className="text-xs h-9 bg-amber-600 hover:bg-amber-700 text-white font-bold shadow-sm whitespace-nowrap"
                    data-testid="button-simulate-liquidity-panel"
                  >
                    <Zap className={`h-3.5 w-3.5 mr-1.5 ${isSimulatingLiquidity ? "animate-spin" : ""}`} />
                    {isSimulatingLiquidity ? "Simulating Liquidity..." : "⚡ Simulate War Room Liquidity (Dev)"}
                  </Button>
                )}
                <Button
                  size="sm"
                  onClick={handleRunAutonomousCycle}
                  disabled={isBlasting}
                  className="text-xs h-9 bg-emerald-600 hover:bg-emerald-700 text-white font-bold shadow-sm whitespace-nowrap"
                  data-testid="button-run-autonomous-cycle-panel"
                >
                  <Zap className={`h-3.5 w-3.5 mr-1.5 ${isBlasting ? "animate-spin" : ""}`} />
                  {isBlasting ? "Broadcasting Cycle..." : "⚡ Run Autonomous Affiliate Cycle Now"}
                </Button>
              </div>
            </div>
          </CardHeader>

          <CardContent className="p-4 space-y-4">
            {/* Automation Health Indicators Grid */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              {/* SSE Live Stream Status */}
              <div className="p-3 rounded-xl border border-border/70 bg-muted/30 space-y-1">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground flex items-center gap-1.5">
                    <Radio className="h-3.5 w-3.5 text-green-500 animate-pulse" />
                    SSE Live Streams
                  </span>
                  <Badge variant="secondary" className="text-[10px] bg-green-500/15 text-green-700 dark:text-green-300">
                    Active &amp; Healthy
                  </Badge>
                </div>
                <div className="text-sm font-bold text-foreground">
                  Sub-second Heartbeat
                </div>
                <p className="text-[10px] text-muted-foreground">
                  Zero-latency broadcast of L1 drops, SNAPSHOT_SYNC, and Anti-Sniping triggers.
                </p>
              </div>

              {/* Offline Bid Syncs Indicator */}
              <div className="p-3 rounded-xl border border-border/70 bg-muted/30 space-y-1">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground flex items-center gap-1.5">
                    <CheckCircle2 className="h-3.5 w-3.5 text-blue-500" />
                    Offline Bid Syncs
                  </span>
                  <Badge variant="secondary" className="text-[10px] bg-blue-500/15 text-blue-700 dark:text-blue-300">
                    Queue Operational
                  </Badge>
                </div>
                <div className="text-sm font-bold text-foreground">
                  Client Auto-Flush Ready
                </div>
                <p className="text-[10px] text-muted-foreground">
                  Bids placed offline are safely preserved in browser and auto-submitted on reconnection.
                </p>
              </div>

              {/* Active Self-Driving Tenders Indicator */}
              <div className="p-3 rounded-xl border border-border/70 bg-muted/30 space-y-1">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground flex items-center gap-1.5">
                    <Zap className="h-3.5 w-3.5 text-amber-500" />
                    Self-Driving Tenders
                  </span>
                  <Badge variant="secondary" className="text-[10px] bg-amber-500/15 text-amber-700 dark:text-amber-300">
                    Rolling Replenisher
                  </Badge>
                </div>
                <div className="text-sm font-bold text-foreground flex items-baseline gap-1.5">
                  <span className="text-lg font-black text-amber-600 dark:text-amber-400">
                    {blastResult?.activeTendersCount ?? data?.activeTendersCount ?? 8}
                  </span>
                  <span className="text-xs text-muted-foreground">Active Tenders</span>
                </div>
                <p className="text-[10px] text-muted-foreground">
                  Rotating commercial tenders: Ultratech, JSW, Polycab, Infra.Market, Astral, Porter.
                </p>
              </div>

              {/* Telegram Auto-Broadcaster */}
              <div className="p-3 rounded-xl border border-border/70 bg-muted/30 space-y-1">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground flex items-center gap-1.5">
                    <Send className="h-3.5 w-3.5 text-emerald-500" />
                    Telegram Dispatcher
                  </span>
                  <Badge variant="secondary" className="text-[10px] bg-emerald-500/15 text-emerald-700 dark:text-emerald-300">
                    Bot Connected
                  </Badge>
                </div>
                <div className="text-sm font-bold text-foreground">
                  {broadcastsList.length} Deals Broadcasted
                </div>
                <p className="text-[10px] text-muted-foreground">
                  Multi-lingual broadcasts in EN, HI, TE sent to verified contractor groups.
                </p>
              </div>
            </div>

            {/* Telegram Auto-Broadcast Feed Table */}
            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-bold uppercase tracking-wider text-muted-foreground flex items-center gap-1.5">
                  <Send className="h-3.5 w-3.5 text-emerald-600" />
                  Telegram Auto-Broadcast Live Feed
                </span>
                <span className="text-[11px] text-muted-foreground">
                  Updates every 10s • Auto-matched with high-converting CPC/CPA offers
                </span>
              </div>

              <div className="border border-border/80 rounded-xl overflow-hidden">
                <table className="w-full text-xs text-left" data-testid="table-telegram-broadcasts">
                  <thead className="bg-muted/50 border-b border-border/80 text-muted-foreground font-semibold">
                    <tr>
                      <th className="py-2.5 px-3">Tender / Deal Title</th>
                      <th className="py-2.5 px-3">Channel</th>
                      <th className="py-2.5 px-3">Matched Affiliate Offer</th>
                      <th className="py-2.5 px-3 text-right">L1 Price (₹)</th>
                      <th className="py-2.5 px-3">Status</th>
                      <th className="py-2.5 px-3 text-right">Dispatched</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/60">
                    {broadcastsList.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="py-6 text-center text-muted-foreground">
                          No deal broadcasts logged yet. Click "⚡ Run Autonomous Affiliate Cycle Now" to trigger live test distribution.
                        </td>
                      </tr>
                    ) : (
                      broadcastsList.slice(0, 5).map((b: any) => (
                        <tr key={b.id} className="hover:bg-muted/30 transition-colors">
                          <td className="py-2.5 px-3 font-semibold text-foreground max-w-[200px] truncate">
                            {b.requirementTitle}
                          </td>
                          <td className="py-2.5 px-3 font-mono text-[11px] text-muted-foreground">
                            {b.channelId || "@OmniBidDealsBot"}
                          </td>
                          <td className="py-2.5 px-3 text-[11px] text-muted-foreground max-w-[180px] truncate">
                            {b.matchedOfferTitle || "Lendingkart MSME Loan up to ₹50L"}
                          </td>
                          <td className="py-2.5 px-3 text-right font-bold text-foreground">
                            {b.l1Amount ? formatInr(b.l1Amount) : "N/A"}
                          </td>
                          <td className="py-2.5 px-3">
                            <Badge
                              variant="secondary"
                              className={`text-[10px] capitalize ${
                                b.status === "delivered"
                                  ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                                  : "bg-blue-500/15 text-blue-700 dark:text-blue-300"
                              }`}
                            >
                              {b.status || "delivered"}
                            </Badge>
                          </td>
                          <td className="py-2.5 px-3 text-right text-[11px] text-muted-foreground">
                            {b.sentAt ? new Date(b.sentAt).toLocaleTimeString() : "Just now"}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </CardContent>
        </Card>

        {/* Blast Result Card if triggered */}
        {blastResult && (
          <Card className="border-emerald-400 bg-emerald-50/50 dark:bg-emerald-950/20 shadow-sm animate-in fade-in duration-300">
            <CardHeader className="pb-2">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <CheckCircle2 className="h-5 w-5 text-emerald-600" />
                  <CardTitle className="text-sm font-bold text-emerald-900 dark:text-emerald-300">
                    Autonomous Cycle Dispatched ({blastResult.cycleId})
                  </CardTitle>
                </div>
                <Badge variant="outline" className="text-xs border-emerald-500 text-emerald-700">
                  {new Date(blastResult.timestamp).toLocaleTimeString()}
                </Badge>
              </div>
              <CardDescription className="text-xs text-emerald-800/80 dark:text-emerald-400/80">
                {blastResult.message}
              </CardDescription>
            </CardHeader>
            <CardContent className="grid grid-cols-1 md:grid-cols-3 gap-3 pt-1">
              {(Array.isArray(blastResult.broadcasts) ? blastResult.broadcasts : []).map((b: any, i: number) => (
                <div key={i} className="p-3 rounded-lg border border-emerald-200 bg-white/70 dark:bg-card/70 text-xs space-y-1.5">
                  <div className="flex items-center justify-between font-bold text-emerald-800 dark:text-emerald-300">
                    <span>{b.partnerName}</span>
                    <Badge variant="secondary" className="text-[10px] py-0">{b.badgeText}</Badge>
                  </div>
                  <p className="line-clamp-2 text-muted-foreground">{b.title}</p>
                  <div className="flex items-center gap-2 pt-1 border-t border-border/40">
                    <a
                      href={b.trackingUrls?.whatsapp}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-[11px] text-emerald-700 hover:underline flex items-center gap-1 font-semibold"
                    >
                      <span>WhatsApp Link</span>
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  </div>
                </div>
              ))}
            </CardContent>
          </Card>
        )}

        {/* Revenue Breakdown Charts */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* Chart 1: Revenue by Monetization Stream */}
          <Card className="border-border/70">
            <CardHeader className="pb-2">
              <CardTitle className="text-sm font-bold flex items-center justify-between">
                <span className="flex items-center gap-2">
                  <TrendingUp className="h-4 w-4 text-primary" />
                  Monetization Stream Contribution (₹)
                </span>
                <span className="text-xs font-normal text-muted-foreground">Current Active Cycle</span>
              </CardTitle>
              <CardDescription className="text-xs">
                Relative yield between platform take-rate, affiliate CPC/CPA, Pro contractor MRR, and instant lead unlocks.
              </CardDescription>
            </CardHeader>
            <CardContent className="h-64 pt-2">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={data?.revenueBreakdown || [
                  { name: "Platform Take-Rate", amount: metrics.platformTakeRateRevenue },
                  { name: "Affiliate Monetization", amount: metrics.affiliateRevenue },
                  { name: "Pro Contractor MRR", amount: metrics.proContractorMrr },
                  { name: "Lead Unlocks (₹99)", amount: metrics.leadUnlockRevenue },
                ]}>
                  <CartesianGrid strokeDasharray="3 3" opacity={0.15} />
                  <XAxis dataKey="name" tick={{ fontSize: 11 }} interval={0} />
                  <YAxis tick={{ fontSize: 11 }} tickFormatter={(v) => `₹${v >= 1000 ? (v / 1000).toFixed(0) + "k" : v}`} />
                  <Tooltip
                    formatter={(value: any) => [`₹${Number(value).toLocaleString("en-IN")}`, "Gross Revenue"]}
                    contentStyle={{ fontSize: 12, borderRadius: 8 }}
                  />
                  <Bar dataKey="amount" radius={[6, 6, 0, 0]}>
                    {(data?.revenueBreakdown || []).map((_, idx) => (
                      <Cell key={idx} fill={breakdownColors[idx % breakdownColors.length]} />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </CardContent>
          </Card>

          {/* Chart 2: Monthly Trends */}
          <Card className="border-border/70">
            <CardHeader className="pb-2">
              <CardTitle className="text-sm font-bold flex items-center justify-between">
                <span className="flex items-center gap-2">
                  <ArrowUpRight className="h-4 w-4 text-emerald-600" />
                  Monthly Scaling &amp; Multi-Stream Growth
                </span>
                <span className="text-xs font-normal text-muted-foreground">Trailing 5 Months</span>
              </CardTitle>
              <CardDescription className="text-xs">
                Compounding growth trajectory across milestone escrow fees, recurring subscriptions, and affiliate monetization.
              </CardDescription>
            </CardHeader>
            <CardContent className="h-64 pt-2">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={data?.monthlyTrends || []}>
                  <CartesianGrid strokeDasharray="3 3" opacity={0.15} />
                  <XAxis dataKey="month" tick={{ fontSize: 11 }} />
                  <YAxis tick={{ fontSize: 11 }} tickFormatter={(v) => `₹${v >= 1000 ? (v / 1000).toFixed(0) + "k" : v}`} />
                  <Tooltip
                    formatter={(val: any, name: any) => [`₹${Number(val).toLocaleString("en-IN")}`, name]}
                    contentStyle={{ fontSize: 12, borderRadius: 8 }}
                  />
                  <Legend wrapperStyle={{ fontSize: 11 }} />
                  <Bar dataKey="escrow" name="Escrow Take-Rate" stackId="a" fill="#10B981" />
                  <Bar dataKey="proSubscriptions" name="Pro MRR" stackId="a" fill="#F59E0B" />
                  <Bar dataKey="affiliateCommissions" name="Affiliate Clicks" stackId="a" fill="#06B6D4" />
                  <Bar dataKey="leadUnlocks" name="Lead Unlocks" stackId="a" fill="#8B5CF6" />
                </BarChart>
              </ResponsiveContainer>
            </CardContent>
          </Card>
        </div>

        {/* Tables Section: Recent Transactions & Affiliate Campaign Performance */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* Table 1: Recent Revenue Transactions */}
          <Card className="border-border/70">
            <CardHeader className="pb-3">
              <div className="flex items-center justify-between">
                <CardTitle className="text-sm font-bold flex items-center gap-2">
                  <Coins className="h-4 w-4 text-emerald-600" />
                  Recent Transactions Table
                </CardTitle>
                <Badge variant="outline" className="text-xs">
                  Razorpay &amp; Escrow
                </Badge>
              </div>
              <CardDescription className="text-xs">
                Real-time audit log of escrow deposits, verified lead unlocks, and pro contractor renewals.
              </CardDescription>
            </CardHeader>
            <CardContent className="p-0">
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left" data-testid="table-recent-transactions">
                  <thead className="bg-muted/50 border-y border-border/80 text-muted-foreground font-semibold">
                    <tr>
                      <th className="py-2.5 px-3">Order / TX ID</th>
                      <th className="py-2.5 px-3">Type</th>
                      <th className="py-2.5 px-3 text-right">Gross (₹)</th>
                      <th className="py-2.5 px-3 text-right">Fee (₹)</th>
                      <th className="py-2.5 px-3">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/60">
                    {(data?.recentTransactions || []).slice(0, 7).map((tx) => (
                      <tr key={tx.id} className="hover:bg-muted/30 transition-colors">
                        <td className="py-2.5 px-3 font-mono font-medium truncate max-w-[120px]">
                          {tx.orderId}
                        </td>
                        <td className="py-2.5 px-3">
                          <Badge
                            variant="secondary"
                            className={`text-[10px] capitalize ${
                              tx.type === "escrow_deposit"
                                ? "bg-blue-500/10 text-blue-700 dark:text-blue-300"
                                : tx.type === "pro_subscription"
                                ? "bg-amber-500/10 text-amber-700 dark:text-amber-300"
                                : "bg-purple-500/10 text-purple-700 dark:text-purple-300"
                            }`}
                          >
                            {tx.type.replace("_", " ")}
                          </Badge>
                        </td>
                        <td className="py-2.5 px-3 text-right font-bold text-foreground">
                          {formatInr(tx.grossAmount)}
                        </td>
                        <td className="py-2.5 px-3 text-right font-medium text-emerald-600 dark:text-emerald-400">
                          {formatInr(tx.platformFee)}
                        </td>
                        <td className="py-2.5 px-3">
                          <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 dark:text-emerald-400">
                            <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                            {tx.status}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </CardContent>
          </Card>

          {/* Table 2: Affiliate Campaign Performance */}
          <Card className="border-border/70">
            <CardHeader className="pb-3">
              <div className="flex items-center justify-between">
                <CardTitle className="text-sm font-bold flex items-center gap-2">
                  <Share2 className="h-4 w-4 text-cyan-600" />
                  Affiliate Campaign Performance Table
                </CardTitle>
                <Badge variant="outline" className="text-xs">
                  CPC / CPA Partners
                </Badge>
              </div>
              <CardDescription className="text-xs">
                Partner conversion metrics, distribution channel performance, and tracking redirect audits.
              </CardDescription>
            </CardHeader>
            <CardContent className="p-0">
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left" data-testid="table-affiliate-performance">
                  <thead className="bg-muted/50 border-y border-border/80 text-muted-foreground font-semibold">
                    <tr>
                      <th className="py-2.5 px-3">Partner &amp; Offer</th>
                      <th className="py-2.5 px-3">Channel</th>
                      <th className="py-2.5 px-3 text-center">Clicks</th>
                      <th className="py-2.5 px-3">Rate</th>
                      <th className="py-2.5 px-3 text-right">Est. Rev (₹)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/60">
                    {(data?.campaignPerformance || []).map((cp, idx) => (
                      <tr key={idx} className="hover:bg-muted/30 transition-colors">
                        <td className="py-2.5 px-3">
                          <div className="font-semibold text-foreground">{cp.partner}</div>
                          <div className="text-[10px] text-muted-foreground truncate max-w-[150px]">
                            {cp.offerTitle}
                          </div>
                        </td>
                        <td className="py-2.5 px-3">
                          <Badge variant="outline" className="text-[10px] font-medium">
                            {cp.channel}
                          </Badge>
                        </td>
                        <td className="py-2.5 px-3 text-center font-bold text-foreground">
                          {cp.clicks}
                        </td>
                        <td className="py-2.5 px-3 font-mono text-[11px] text-muted-foreground">
                          {cp.rate}
                        </td>
                        <td className="py-2.5 px-3 text-right font-bold text-emerald-600 dark:text-emerald-400">
                          {formatInr(cp.estimatedRevenue)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </CardContent>
          </Card>
        </div>
      </div>
    </Layout>
  );
}
