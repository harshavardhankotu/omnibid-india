import { useMemo, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "wouter";
import Layout from "@/components/layout";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { useAuth } from "@/lib/auth";
import { useToast } from "@/hooks/use-toast";
import {
  buildUtmUrl,
  HYDERABAD_ZONES,
  OUTREACH_SCRIPTS,
  PLAYBOOK_TASKS,
  type LeadChannel,
  type LeadRole,
  type LeadStage,
} from "@/lib/growth-marketing";
import {
  BarChart3,
  Check,
  CheckSquare,
  Copy,
  Download,
  ExternalLink,
  MessageSquare,
  Plus,
  Search,
  Square,
  Trash2,
  Users,
} from "lucide-react";
import { AiGrowthDrafter } from "@/components/ai-growth-drafter";

const TOKEN_KEY = "omnibid_token";

function authFetch(path: string, options: RequestInit = {}) {
  const token = localStorage.getItem(TOKEN_KEY);
  return fetch(`/api${path}`, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(options.headers ?? {}),
    },
  });
}

interface GrowthLead {
  id: string;
  name: string;
  organization: string;
  role: LeadRole;
  zone: string;
  phone: string;
  email: string;
  channel: LeadChannel;
  stage: LeadStage;
  projectScope: string;
  estimatedValueInr: number | null;
  notes: string;
  nextFollowUpDate: string | null;
  utmSource: string | null;
  utmMedium: string | null;
  utmCampaign: string | null;
  createdAt: string;
  updatedAt: string;
}

interface GrowthOverview {
  storageMode: string;
  pilotTargets: {
    hyderabadContractors: number;
    realBuyerBoqs: number;
    avgBidsPerBoq: number;
    awardedContracts: number;
  };
  funnel: {
    totalLeads: number;
    leadsByStage: Record<string, number>;
    leadsByRole: Record<string, number>;
    leadsByChannel: Record<string, number>;
    realUsersCount: number;
    demoUsersExcluded: number;
    realHyderabadUsersCount: number;
    realRequirementsCount: number;
    realHyderabadRequirementsCount: number;
    realBidsCount: number;
    totalReferralsCount: number;
    convertedReferralsCount: number;
    utmSignupsBySource: Record<string, number>;
  };
}

interface PlaybookStateMap {
  tasks: Record<string, { taskId: string; completed: boolean; notes: string; updatedAt: string }>;
}

const STAGE_LABELS: Record<LeadStage, string> = {
  prospect: "Prospect",
  contacted: "Contacted",
  replied: "Replied",
  onboarded: "Onboarded",
  first_activity: "First RFQ / Bid",
};

const ROLE_LABELS: Record<LeadRole, string> = {
  buyer: "Buyer / RWA",
  contractor: "Civil Contractor",
  architect_pmc: "Architect / PMC",
  material_dealer: "Material Dealer",
};

const CHANNEL_LABELS: Record<LeadChannel, string> = {
  whatsapp_group: "WhatsApp Group",
  walkin_dealer: "Dealer Walk-in",
  linkedin_dm: "LinkedIn DM",
  google_business_profile: "Google Business Profile",
  contractor_referral: "Contractor Referral",
  ts_rera_directory: "TS-RERA Directory",
  hyderabad_landing_form: "Hyderabad Landing Form",
  direct_call: "Direct Call",
};

type HubTab = "playbook" | "crm" | "scripts" | "funnel";

export default function GrowthHub() {
  const { user } = useAuth();
  const { toast } = useToast();
  const qc = useQueryClient();

  const [activeTab, setActiveTab] = useState<HubTab>("playbook");
  const [phaseFilter, setPhaseFilter] = useState<"all" | 1 | 2 | 3>("all");
  const [expandedTaskId, setExpandedTaskId] = useState<string | null>(PLAYBOOK_TASKS[0]?.id ?? null);

  // CRM Filters & Add Modal
  const [searchTerm, setSearchTerm] = useState("");
  const [stageFilter, setStageFilter] = useState<string>("all");
  const [roleFilter, setRoleFilter] = useState<string>("all");
  const [addOpen, setAddOpen] = useState(false);
  const [newLead, setNewLead] = useState({
    name: "",
    organization: "",
    role: "contractor" as LeadRole,
    zone: HYDERABAD_ZONES[0] as string,
    phone: "",
    email: "",
    channel: "walkin_dealer" as LeadChannel,
    stage: "prospect" as LeadStage,
    projectScope: "",
    notes: "",
    nextFollowUpDate: "",
  });

  // Script Personalizer
  const [scriptAudience, setScriptAudience] = useState<string>("all");
  const [founderName, setFounderName] = useState(user?.name || "Vardhan");
  const [contactName, setContactName] = useState("Ramesh");
  const [targetZone, setTargetZone] = useState<string>("Miyapur & Kukatpally");
  const [copiedScriptId, setCopiedScriptId] = useState<string | null>(null);

  const origin =
    typeof window !== "undefined" ? window.location.origin : "https://omnibid.in";

  // Queries
  const overviewQuery = useQuery<GrowthOverview>({
    queryKey: ["growth-overview"],
    queryFn: async () => {
      const res = await authFetch("/growth/overview");
      if (res.status === 403 || res.status === 401) {
        throw new Error("ADMIN_REQUIRED");
      }
      if (!res.ok) throw new Error("Failed to load overview");
      return res.json();
    },
    enabled: !!user,
    retry: false,
  });

  const leadsQuery = useQuery<{ leads: GrowthLead[]; total: number }>({
    queryKey: ["growth-leads", stageFilter, roleFilter, searchTerm],
    queryFn: async () => {
      const params = new URLSearchParams();
      if (stageFilter !== "all") params.set("stage", stageFilter);
      if (roleFilter !== "all") params.set("role", roleFilter);
      if (searchTerm.trim()) params.set("search", searchTerm.trim());
      const res = await authFetch(`/growth/leads?${params.toString()}`);
      if (res.status === 403 || res.status === 401) {
        throw new Error("ADMIN_REQUIRED");
      }
      if (!res.ok) throw new Error("Failed to load leads");
      return res.json();
    },
    enabled: !!user && overviewQuery.error?.message !== "ADMIN_REQUIRED",
    retry: false,
  });

  const playbookQuery = useQuery<PlaybookStateMap>({
    queryKey: ["growth-playbook"],
    queryFn: async () => {
      const res = await authFetch("/growth/playbook");
      if (res.status === 403 || res.status === 401) {
        throw new Error("ADMIN_REQUIRED");
      }
      if (!res.ok) throw new Error("Failed to load playbook");
      return res.json();
    },
    enabled: !!user && overviewQuery.error?.message !== "ADMIN_REQUIRED",
    retry: false,
  });

  const togglePlaybookTask = useMutation({
    mutationFn: async ({ taskId, completed }: { taskId: string; completed: boolean }) => {
      const res = await authFetch(`/growth/playbook/${encodeURIComponent(taskId)}`, {
        method: "PATCH",
        body: JSON.stringify({ completed }),
      });
      if (!res.ok) throw new Error("Could not save task status");
      return res.json();
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["growth-playbook"] });
    },
    onError: (err: Error) => {
      toast({ title: "Save failed", description: err.message, variant: "destructive" });
    },
  });

  const createLeadMutation = useMutation({
    mutationFn: async () => {
      const res = await authFetch("/growth/leads", {
        method: "POST",
        body: JSON.stringify({
          ...newLead,
          nextFollowUpDate: newLead.nextFollowUpDate || null,
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: "Invalid lead data" }));
        throw new Error(err.error || "Failed to create prospect");
      }
      return res.json();
    },
    onSuccess: () => {
      toast({ title: "Prospect added to Hyderabad CRM" });
      setAddOpen(false);
      setNewLead({
        name: "",
        organization: "",
        role: "contractor",
        zone: HYDERABAD_ZONES[0],
        phone: "",
        email: "",
        channel: "walkin_dealer",
        stage: "prospect",
        projectScope: "",
        notes: "",
        nextFollowUpDate: "",
      });
      qc.invalidateQueries({ queryKey: ["growth-leads"] });
      qc.invalidateQueries({ queryKey: ["growth-overview"] });
    },
    onError: (err: Error) => {
      toast({ title: "Could not add prospect", description: err.message, variant: "destructive" });
    },
  });

  const updateStageMutation = useMutation({
    mutationFn: async ({ id, stage }: { id: string; stage: LeadStage }) => {
      const res = await authFetch(`/growth/leads/${encodeURIComponent(id)}`, {
        method: "PATCH",
        body: JSON.stringify({ stage }),
      });
      if (!res.ok) throw new Error("Failed to update stage");
      return res.json();
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["growth-leads"] });
      qc.invalidateQueries({ queryKey: ["growth-overview"] });
    },
  });

  const deleteLeadMutation = useMutation({
    mutationFn: async (id: string) => {
      const res = await authFetch(`/growth/leads/${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
      if (!res.ok) throw new Error("Failed to delete lead");
      return res.json();
    },
    onSuccess: () => {
      toast({ title: "Prospect removed" });
      qc.invalidateQueries({ queryKey: ["growth-leads"] });
      qc.invalidateQueries({ queryKey: ["growth-overview"] });
    },
  });

  const handleExportCsv = async () => {
    try {
      const res = await authFetch("/growth/leads/export.csv");
      if (!res.ok) throw new Error("Export failed");
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "omnibid-hyderabad-outreach-leads.csv";
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      toast({ title: "CSV exported" });
    } catch {
      toast({ title: "Could not export CSV", variant: "destructive" });
    }
  };

  const taskMap = playbookQuery.data?.tasks ?? {};
  const completedCount = PLAYBOOK_TASKS.filter((t) => taskMap[t.id]?.completed).length;
  const filteredPlaybook = PLAYBOOK_TASKS.filter((t) =>
    phaseFilter === "all" ? true : t.phase === phaseFilter
  );

  const filteredScripts = useMemo(
    () =>
      OUTREACH_SCRIPTS.filter((s) =>
        scriptAudience === "all" ? true : s.audience === scriptAudience
      ),
    [scriptAudience]
  );

  const renderPersonalizedScript = (template: string, scriptId: string) => {
    const landingUrl = buildUtmUrl(origin, "/hyderabad-civil-works", {
      utm_source: scriptId.startsWith("li_")
        ? "linkedin"
        : scriptId.startsWith("gbp_")
          ? "gbp"
          : "whatsapp",
      utm_medium: "founder_outreach",
      utm_campaign: "hyd_civil_pilot",
    });

    return template
      .replace(/\{\{founderName\}\}/g, founderName.trim() || "OmniBid Founder")
      .replace(/\{\{contactName\}\}/g, contactName.trim() || "Sir/Madam")
      .replace(/\{\{zone\}\}/g, targetZone.trim() || "Hyderabad")
      .replace(/\{\{landingUrl\}\}/g, landingUrl);
  };

  const handleCopyScript = async (scriptId: string, renderedText: string) => {
    try {
      await navigator.clipboard.writeText(renderedText);
      setCopiedScriptId(scriptId);
      toast({ title: "Script copied to clipboard" });
      setTimeout(() => setCopiedScriptId(null), 2000);
    } catch {
      toast({ title: "Clipboard unavailable", variant: "destructive" });
    }
  };

  const isForbidden = overviewQuery.error?.message === "ADMIN_REQUIRED";

  if (!user || isForbidden) {
    return (
      <Layout>
        <div className="max-w-2xl mx-auto py-16 px-4 text-center space-y-4">
          <h1 className="font-['Plus_Jakarta_Sans',sans-serif] text-2xl font-bold text-slate-900 dark:text-slate-100">
            Founder Growth &amp; Outreach Command Hub
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
            {!user
              ? "Sign in with an admin/founder account configured in ADMIN_EMAILS to manage your Hyderabad Outreach CRM, 90-day playbook, and real pilot funnel."
              : "Your current account does not have admin access. Add your email to the ADMIN_EMAILS environment variable (or sign in as an admin) to access the Outreach CRM."}
          </p>
          <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
            {!user && (
              <Link
                href="/login"
                className="inline-flex items-center rounded-lg bg-[#1E40AF] hover:bg-blue-900 text-white text-sm font-semibold px-4 py-2"
              >
                Sign In
              </Link>
            )}
            <Link
              href="/hyderabad-civil-works"
              className="inline-flex items-center rounded-lg border border-slate-300 dark:border-slate-700 text-sm font-medium px-4 py-2 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              Open Public Hyderabad Pilot Page
            </Link>
          </div>
        </div>
      </Layout>
    );
  }

  const leads = leadsQuery.data?.leads ?? [];
  const funnel = overviewQuery.data?.funnel;
  const targets = overviewQuery.data?.pilotTargets;

  return (
    <Layout>
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-6 font-['DM_Sans',sans-serif]">
        {/* Header Breadcrumb & Primary Action */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-5 border-b border-slate-200 dark:border-slate-800">
          <div>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Founder Operations / Zero-Rupee GTM / Hyderabad &amp; Telangana Civil Works
            </p>
            <h1 className="font-['Plus_Jakarta_Sans',sans-serif] text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-50 mt-1">
              Growth &amp; Outreach Command Hub
            </h1>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <Link
              href="/hyderabad-civil-works"
              className="inline-flex items-center rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
            >
              <ExternalLink className="h-3.5 w-3.5 mr-1.5" />
              Public Pilot Page
            </Link>

            <Dialog open={addOpen} onOpenChange={setAddOpen}>
              <DialogTrigger asChild>
                <Button
                  type="button"
                  size="sm"
                  className="bg-[#1E40AF] hover:bg-blue-900 text-white whitespace-nowrap"
                >
                  <Plus className="h-3.5 w-3.5 mr-1.5" />
                  Add Hyderabad Prospect
                </Button>
              </DialogTrigger>
              <DialogContent className="sm:max-w-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                <DialogHeader>
                  <DialogTitle className="font-['Plus_Jakarta_Sans',sans-serif]">
                    Log Real Hyderabad Prospect
                  </DialogTitle>
                  <DialogDescription>
                    Track builders, civil contractors, architects, or material dealers met via WhatsApp, LinkedIn, or field visits.
                  </DialogDescription>
                </DialogHeader>

                <div className="space-y-3 py-2">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <Label>Contact Name *</Label>
                      <Input
                        value={newLead.name}
                        onChange={(e) => setNewLead((p) => ({ ...p, name: e.target.value }))}
                        placeholder="e.g. Mahesh Goud"
                      />
                    </div>
                    <div className="space-y-1">
                      <Label>Company / Firm</Label>
                      <Input
                        value={newLead.organization}
                        onChange={(e) => setNewLead((p) => ({ ...p, organization: e.target.value }))}
                        placeholder="e.g. Sri Sai Civil Works"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <Label>Role</Label>
                      <select
                        value={newLead.role}
                        onChange={(e) => setNewLead((p) => ({ ...p, role: e.target.value as LeadRole }))}
                        className="w-full h-9 rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 px-2.5 text-sm"
                      >
                        {Object.entries(ROLE_LABELS).map(([k, label]) => (
                          <option key={k} value={k}>
                            {label}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="space-y-1">
                      <Label>Acquisition Channel</Label>
                      <select
                        value={newLead.channel}
                        onChange={(e) =>
                          setNewLead((p) => ({ ...p, channel: e.target.value as LeadChannel }))
                        }
                        className="w-full h-9 rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 px-2.5 text-sm"
                      >
                        {Object.entries(CHANNEL_LABELS).map(([k, label]) => (
                          <option key={k} value={k}>
                            {label}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <Label>Hyderabad Zone</Label>
                      <select
                        value={newLead.zone}
                        onChange={(e) => setNewLead((p) => ({ ...p, zone: e.target.value }))}
                        className="w-full h-9 rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 px-2.5 text-sm"
                      >
                        {HYDERABAD_ZONES.map((z) => (
                          <option key={z} value={z}>
                            {z}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="space-y-1">
                      <Label>Phone / WhatsApp *</Label>
                      <Input
                        value={newLead.phone}
                        onChange={(e) => setNewLead((p) => ({ ...p, phone: e.target.value }))}
                        placeholder="9848012345"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <Label>Email (Optional)</Label>
                      <Input
                        value={newLead.email}
                        onChange={(e) => setNewLead((p) => ({ ...p, email: e.target.value }))}
                        placeholder="name@firm.in"
                      />
                    </div>
                    <div className="space-y-1">
                      <Label>Next Follow-up Date</Label>
                      <Input
                        type="date"
                        value={newLead.nextFollowUpDate}
                        onChange={(e) =>
                          setNewLead((p) => ({ ...p, nextFollowUpDate: e.target.value }))
                        }
                      />
                    </div>
                  </div>

                  <div className="space-y-1">
                    <Label>Scope / Notes</Label>
                    <Textarea
                      rows={2}
                      value={newLead.notes}
                      onChange={(e) => setNewLead((p) => ({ ...p, notes: e.target.value }))}
                      placeholder="Trade specialty, GST status, or upcoming BOQ timeline"
                    />
                  </div>
                </div>

                <DialogFooter>
                  <Button type="button" variant="outline" onClick={() => setAddOpen(false)}>
                    Cancel
                  </Button>
                  <Button
                    type="button"
                    disabled={!newLead.name.trim() || !newLead.phone.trim() || createLeadMutation.isPending}
                    onClick={() => createLeadMutation.mutate()}
                    className="bg-[#1E40AF] hover:bg-blue-900 text-white"
                  >
                    {createLeadMutation.isPending ? "Saving..." : "Save Prospect"}
                  </Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>
          </div>
        </div>

        {/* Summary KPI Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
            <p className="text-xs text-slate-500 dark:text-slate-400">Marketing Spend</p>
            <p className="font-mono tabular-nums text-2xl font-bold text-slate-900 dark:text-slate-100 mt-1">
              ₹0
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              100% organic, field &amp; WhatsApp
            </p>
          </div>

          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
            <p className="text-xs text-slate-500 dark:text-slate-400">90-Day Playbook Progress</p>
            <p className="font-mono tabular-nums text-2xl font-bold text-[#1E40AF] dark:text-blue-400 mt-1">
              {completedCount} / {PLAYBOOK_TASKS.length}
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              Milestones completed
            </p>
          </div>

          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
            <p className="text-xs text-slate-500 dark:text-slate-400">Hyderabad CRM Prospects</p>
            <p className="font-mono tabular-nums text-2xl font-bold text-slate-900 dark:text-slate-100 mt-1">
              {funnel?.totalLeads ?? 0}
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              {funnel?.leadsByStage?.onboarded ?? 0} onboarded · {funnel?.leadsByStage?.first_activity ?? 0} active
            </p>
          </div>

          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
            <p className="text-xs text-slate-500 dark:text-slate-400">Real Hyderabad BOQs</p>
            <p className="font-mono tabular-nums text-2xl font-bold text-slate-900 dark:text-slate-100 mt-1">
              {funnel?.realHyderabadRequirementsCount ?? 0}
              <span className="text-sm font-normal text-slate-400">
                {" "}/ {targets?.realBuyerBoqs ?? 5}
              </span>
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              {funnel?.demoUsersExcluded ?? 0} demo accounts excluded
            </p>
          </div>
        </div>

        {/* Workspace Navigation Tabs */}
        <div className="flex flex-wrap items-center gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-800/80 w-fit">
          {(
            [
              { id: "playbook", label: "01. 90-Day Playbook" },
              { id: "crm", label: "02. Hyderabad Outreach CRM" },
              { id: "scripts", label: "03. Copy-Ready Scripts" },
              { id: "funnel", label: "04. Real Pilot Funnel" },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`px-3.5 py-2 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                activeTab === tab.id
                  ? "bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs"
                  : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100"
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {/* TAB 1: 90-DAY ZERO-RUPEE PLAYBOOK */}
        {activeTab === "playbook" && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    { id: "all", label: "All Phases" },
                    { id: 1, label: "Phase 1 · Weeks 1–2 Supply" },
                    { id: 2, label: "Phase 2 · Weeks 3–6 Demand" },
                    { id: 3, label: "Phase 3 · Weeks 7–12 Flywheel" },
                  ] as const
                ).map((p) => (
                  <button
                    key={String(p.id)}
                    type="button"
                    onClick={() => setPhaseFilter(p.id)}
                    className={`px-3 py-1.5 rounded-md text-xs font-medium border transition-colors whitespace-nowrap ${
                      phaseFilter === p.id
                        ? "border-[#1E40AF] bg-blue-50 dark:bg-blue-950/40 text-[#1E40AF] dark:text-blue-300"
                        : "border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-400"
                    }`}
                  >
                    {p.label}
                  </button>
                ))}
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                {Math.round((completedCount / PLAYBOOK_TASKS.length) * 100)}% complete
              </p>
            </div>

            <div className="divide-y divide-slate-200 dark:divide-slate-800 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
              {filteredPlaybook.map((task) => {
                const isDone = Boolean(taskMap[task.id]?.completed);
                const isExpanded = expandedTaskId === task.id;
                return (
                  <div key={task.id} className="p-4 sm:p-5">
                    <div className="flex items-start gap-3">
                      <button
                        type="button"
                        onClick={() =>
                          togglePlaybookTask.mutate({ taskId: task.id, completed: !isDone })
                        }
                        aria-label={`Mark ${task.title} as ${isDone ? "incomplete" : "complete"}`}
                        className="mt-0.5 text-slate-500 hover:text-[#1E40AF] dark:hover:text-blue-400 shrink-0"
                      >
                        {isDone ? (
                          <CheckSquare className="h-5 w-5 text-emerald-600" />
                        ) : (
                          <Square className="h-5 w-5" />
                        )}
                      </button>

                      <div className="flex-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500 dark:text-slate-400">
                          <span className="font-medium text-slate-700 dark:text-slate-300">
                            {task.weeks}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>{task.channel}</span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono">₹0 Budget</span>
                          <span aria-hidden="true">·</span>
                          <span>Gate: {task.goalMetric}</span>
                        </div>

                        <button
                          type="button"
                          onClick={() =>
                            setExpandedTaskId(isExpanded ? null : task.id)
                          }
                          className="text-left mt-1 block w-full"
                        >
                          <h3
                            className={`font-['Plus_Jakarta_Sans',sans-serif] text-sm sm:text-base font-semibold ${
                              isDone
                                ? "line-through text-slate-400 dark:text-slate-500"
                                : "text-slate-900 dark:text-slate-100"
                            }`}
                          >
                            {task.title}
                          </h3>
                        </button>

                        {isExpanded && (
                          <ol className="mt-3 space-y-1.5 pl-4 list-decimal text-xs sm:text-sm text-slate-600 dark:text-slate-300">
                            {task.steps.map((step, idx) => (
                              <li key={idx} className="leading-relaxed">
                                {step}
                              </li>
                            ))}
                          </ol>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* TAB 2: HYDERABAD OUTREACH CRM */}
        {activeTab === "crm" && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[240px]">
                <div className="relative flex-1 max-w-xs">
                  <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <Input
                    value={searchTerm}
                    onChange={(e) => setSearchTerm(e.target.value)}
                    placeholder="Search name, zone, phone..."
                    className="pl-9 h-9 text-sm"
                  />
                </div>

                <select
                  value={roleFilter}
                  onChange={(e) => setRoleFilter(e.target.value)}
                  className="h-9 rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-2.5 text-xs"
                >
                  <option value="all">All Roles</option>
                  {Object.entries(ROLE_LABELS).map(([k, label]) => (
                    <option key={k} value={k}>
                      {label}
                    </option>
                  ))}
                </select>

                <select
                  value={stageFilter}
                  onChange={(e) => setStageFilter(e.target.value)}
                  className="h-9 rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-2.5 text-xs"
                >
                  <option value="all">All Stages</option>
                  {Object.entries(STAGE_LABELS).map(([k, label]) => (
                    <option key={k} value={k}>
                      {label}
                    </option>
                  ))}
                </select>
              </div>

              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleExportCsv}
                className="whitespace-nowrap"
              >
                <Download className="h-3.5 w-3.5 mr-1.5" />
                Export CSV
              </Button>
            </div>

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto">
              {leadsQuery.isLoading ? (
                <div className="p-8 text-center text-sm text-slate-500">Loading prospects...</div>
              ) : leads.length === 0 ? (
                <div className="p-10 text-center space-y-3">
                  <Users className="h-8 w-8 text-slate-400 mx-auto" />
                  <p className="font-['Plus_Jakarta_Sans',sans-serif] text-sm font-semibold text-slate-900 dark:text-slate-100">
                    No Hyderabad outreach leads logged yet
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
                    Add civil contractors from Kukatpally/Patancheru material dealers, architects from LinkedIn, or let inquiries arrive automatically from /hyderabad-civil-works.
                  </p>
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => setAddOpen(true)}
                    className="bg-[#1E40AF] hover:bg-blue-900 text-white"
                  >
                    Log First Prospect
                  </Button>
                </div>
              ) : (
                <table className="w-full text-left border-collapse text-xs sm:text-sm">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400 bg-slate-50/70 dark:bg-slate-950/60">
                      <th className="py-2.5 px-4 font-medium">Contact</th>
                      <th className="py-2.5 px-4 font-medium">Role &amp; Channel</th>
                      <th className="py-2.5 px-4 font-medium">Hyderabad Zone</th>
                      <th className="py-2.5 px-4 font-medium">Stage</th>
                      <th className="py-2.5 px-4 font-medium text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                    {leads.map((lead) => {
                      const waUrl = `https://wa.me/91${lead.phone.replace(/\D/g, "").slice(-10)}`;
                      return (
                        <tr
                          key={lead.id}
                          className="hover:bg-slate-50/60 dark:hover:bg-slate-800/40 transition-colors"
                        >
                          <td className="py-3 px-4">
                            <p className="font-semibold text-slate-900 dark:text-slate-100">
                              {lead.name}
                            </p>
                            <p className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                              {lead.phone}
                              {lead.organization ? ` · ${lead.organization}` : ""}
                            </p>
                          </td>
                          <td className="py-3 px-4">
                            <p className="text-slate-800 dark:text-slate-200">
                              {ROLE_LABELS[lead.role] || lead.role}
                            </p>
                            <p className="text-xs text-slate-500 dark:text-slate-400">
                              {CHANNEL_LABELS[lead.channel] || lead.channel}
                            </p>
                          </td>
                          <td className="py-3 px-4 text-slate-700 dark:text-slate-300">
                            <p>{lead.zone}</p>
                            {lead.projectScope && (
                              <p className="text-xs text-slate-500 dark:text-slate-400 truncate max-w-[220px]">
                                {lead.projectScope}
                              </p>
                            )}
                          </td>
                          <td className="py-3 px-4">
                            <select
                              value={lead.stage}
                              onChange={(e) =>
                                updateStageMutation.mutate({
                                  id: lead.id,
                                  stage: e.target.value as LeadStage,
                                })
                              }
                              className="h-8 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 text-xs font-medium"
                            >
                              {Object.entries(STAGE_LABELS).map(([k, label]) => (
                                <option key={k} value={k}>
                                  {label}
                                </option>
                              ))}
                            </select>
                          </td>
                          <td className="py-3 px-4 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-1.5">
                              <a
                                href={waUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center px-2 py-1 rounded border border-emerald-600/30 text-emerald-700 dark:text-emerald-300 text-xs hover:bg-emerald-50 dark:hover:bg-emerald-950/40"
                              >
                                <MessageSquare className="h-3 w-3 mr-1" />
                                WhatsApp
                              </a>
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                onClick={() => deleteLeadMutation.mutate(lead.id)}
                                className="h-7 w-7 p-0 text-slate-400 hover:text-red-600"
                                aria-label={`Delete ${lead.name}`}
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </Button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        )}

        {/* TAB 3: COPY-READY SCRIPTS & CONTENT KIT */}
        {activeTab === "scripts" && (
          <div className="space-y-5">
            <AiGrowthDrafter defaultMode="outreach" defaultZone={targetZone} />

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
              <p className="text-xs font-semibold text-slate-700 dark:text-slate-300 mb-3">
                Personalize Live Variables Across All Zero-Cost Templates
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                <div className="space-y-1">
                  <Label className="text-xs">Your Name</Label>
                  <Input
                    value={founderName}
                    onChange={(e) => setFounderName(e.target.value)}
                    className="h-9 text-sm"
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">Prospect Name</Label>
                  <Input
                    value={contactName}
                    onChange={(e) => setContactName(e.target.value)}
                    className="h-9 text-sm"
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">Target Hyderabad Area</Label>
                  <Input
                    value={targetZone}
                    onChange={(e) => setTargetZone(e.target.value)}
                    className="h-9 text-sm"
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">Filter Audience</Label>
                  <select
                    value={scriptAudience}
                    onChange={(e) => setScriptAudience(e.target.value)}
                    className="w-full h-9 rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 px-2.5 text-sm"
                  >
                    <option value="all">All Scripts</option>
                    <option value="contractor">Civil Contractors</option>
                    <option value="buyer">Buyers / RWAs</option>
                    <option value="architect_pmc">Architects &amp; PMCs</option>
                    <option value="material_dealer">Material Dealers</option>
                    <option value="public_post">LinkedIn &amp; GBP Posts</option>
                  </select>
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
              {filteredScripts.map((script) => {
                const rendered = renderPersonalizedScript(script.template, script.id);
                const isCopied = copiedScriptId === script.id;
                const waHref = `https://wa.me/?text=${encodeURIComponent(rendered)}`;
                return (
                  <div
                    key={script.id}
                    className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 flex flex-col justify-between gap-4"
                  >
                    <div className="space-y-2">
                      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                        <span>{script.channel}</span>
                        <span aria-hidden="true">·</span>
                        <span>{script.language}</span>
                      </div>
                      <h3 className="font-['Plus_Jakarta_Sans',sans-serif] text-base font-semibold text-slate-900 dark:text-slate-100">
                        {script.title}
                      </h3>
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        {script.description}
                      </p>
                      <pre className="whitespace-pre-wrap break-words rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-3.5 text-xs leading-relaxed text-slate-800 dark:text-slate-200 font-['DM_Sans',sans-serif]">
                        {rendered}
                      </pre>
                    </div>

                    <div className="flex items-center gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                      <Button
                        type="button"
                        size="sm"
                        onClick={() => handleCopyScript(script.id, rendered)}
                        className="bg-[#1E40AF] hover:bg-blue-900 text-white whitespace-nowrap"
                      >
                        {isCopied ? <Check className="h-3.5 w-3.5 mr-1.5" /> : <Copy className="h-3.5 w-3.5 mr-1.5" />}
                        {isCopied ? "Copied" : "Copy Script"}
                      </Button>
                      {script.channel === "WhatsApp" && (
                        <a
                          href={waHref}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center rounded-md border border-emerald-600/30 px-3 py-1.5 text-xs font-medium text-emerald-700 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 whitespace-nowrap"
                        >
                          <MessageSquare className="h-3.5 w-3.5 mr-1.5" />
                          Send on WhatsApp
                        </a>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* TAB 4: REAL PILOT FUNNEL & UTM ATTRIBUTION */}
        {activeTab === "funnel" && (
          <div className="space-y-6">
            <AiGrowthDrafter defaultMode="case_study" defaultZone={targetZone} />
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-7 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-5">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="font-['Plus_Jakarta_Sans',sans-serif] text-base font-semibold text-slate-900 dark:text-slate-100">
                    Real-Only Hyderabad Pilot Gates
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Excludes demo/seeded users ({funnel?.demoUsersExcluded ?? 0} filtered out).
                  </p>
                </div>
                <BarChart3 className="h-5 w-5 text-slate-400" />
              </div>

              <div className="space-y-4">
                {[
                  {
                    label: "Real Hyderabad Users Registered",
                    current: funnel?.realHyderabadUsersCount ?? 0,
                    target: targets?.hyderabadContractors ?? 20,
                  },
                  {
                    label: "Real Hyderabad Civil BOQs Posted",
                    current: funnel?.realHyderabadRequirementsCount ?? 0,
                    target: targets?.realBuyerBoqs ?? 5,
                  },
                  {
                    label: "Real Competitive Bids Submitted",
                    current: funnel?.realBidsCount ?? 0,
                    target: (targets?.realBuyerBoqs ?? 5) * (targets?.avgBidsPerBoq ?? 3),
                  },
                  {
                    label: "Zero-Cash Referral Conversions",
                    current: funnel?.convertedReferralsCount ?? 0,
                    target: 5,
                  },
                ].map((metric) => {
                  const pct = Math.min(100, Math.round((metric.current / Math.max(1, metric.target)) * 100));
                  return (
                    <div key={metric.label} className="space-y-1.5">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-medium text-slate-700 dark:text-slate-300">
                          {metric.label}
                        </span>
                        <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">
                          {metric.current} / {metric.target} ({pct}%)
                        </span>
                      </div>
                      <div className="h-2 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                        <div
                          className="h-full bg-[#1E40AF] dark:bg-blue-500 transition-all"
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="lg:col-span-5 space-y-6">
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-3">
                <h3 className="font-['Plus_Jakarta_Sans',sans-serif] text-sm font-semibold text-slate-900 dark:text-slate-100">
                  CRM Pipeline Breakdown
                </h3>
                <div className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                  {(Object.entries(STAGE_LABELS) as [LeadStage, string][]).map(([key, label]) => (
                    <div key={key} className="py-2 flex items-center justify-between">
                      <span className="text-slate-600 dark:text-slate-400">{label}</span>
                      <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">
                        {funnel?.leadsByStage?.[key] ?? 0}
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-3">
                <h3 className="font-['Plus_Jakarta_Sans',sans-serif] text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Tracked UTM Signups by Source
                </h3>
                {funnel && Object.keys(funnel.utmSignupsBySource).length > 0 ? (
                  <div className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                    {Object.entries(funnel.utmSignupsBySource).map(([src, cnt]) => (
                      <div key={src} className="py-2 flex items-center justify-between">
                        <span className="font-mono text-slate-600 dark:text-slate-400">{src}</span>
                        <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">
                          {cnt}
                        </span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    No UTM-attributed signups recorded yet. Share links from the Copy-Ready Scripts tab or RFQ Share Kit to track organic channels automatically.
                  </p>
                )}
              </div>
            </div>
            </div>
          </div>
        )}
      </div>
    </Layout>
  );
}
