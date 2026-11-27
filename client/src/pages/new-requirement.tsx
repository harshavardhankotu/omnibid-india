import { useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { useLocation } from "wouter";
import Layout from "@/components/layout";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Slider } from "@/components/ui/slider";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { useListCategories, useCreateRequirement, getListRequirementsQueryKey } from "@omnibid/api-client-react";
import { useAuth } from "@/lib/auth";
import { useQueryClient } from "@tanstack/react-query";
import { useToast } from "@/hooks/use-toast";
import { getCategoryIcon } from "@/lib/category-icons";
import {
  IndianRupee,
  Loader2,
  PlusCircle,
  Clock,
  RefreshCw,
  Users,
  MessageSquare,
  Zap,
  ShieldCheck,
  FileSpreadsheet,
  ClipboardCheck,
  Plus,
  Trash2,
  Lock,
} from "lucide-react";
import { Switch } from "@/components/ui/switch";
import type { Category } from "@omnibid/api-client-react";
import { RequirementQuickTips, type RequirementFormSection } from "@/components/requirement-quick-tips";
import { MarketPricePredictor } from "@/components/market-price-predictor";
import {
  DEFAULT_AUCTION_RULES,
  computeBoqTotals,
  type AuctionIntegrityRules,
  type BoqLineItem,
  type MilestoneCheckpoint,
} from "@/lib/auction-integrity";
import { AiBoqDraftPanel, type StructuredBoqDraft } from "@/components/ai-boq-draft-panel";
import { AiDocumentAnalyzerCard } from "@/components/ai-document-analyzer-card";

const RECURRING_INTERVALS = [
  { value: "weekly", label: "Every week" },
  { value: "biweekly", label: "Every 2 weeks" },
  { value: "monthly", label: "Every month" },
  { value: "quarterly", label: "Every quarter" },
];

const schema = z.object({
  categoryId: z.string().min(1, "Select a category"),
  title: z.string().min(5, "Title must be at least 5 characters"),
  description: z.string().min(20, "Description must be at least 20 characters"),
  city: z.string().min(2, "Enter your city"),
  state: z.string().min(2, "Enter your state"),
  maxBudget: z.number().min(100, "Budget must be at least ₹100"),
  deadlineHours: z.number().min(1).max(72),
  customData: z.record(z.string()).optional(),
  isRecurring: z.boolean(),
  recurringInterval: z.string().optional(),
  isMegaProject: z.boolean(),
  isSyndicate: z.boolean(),
  jugaadMode: z.boolean(),
});

type FormData = z.infer<typeof schema>;

const DEADLINE_OPTIONS = [
  { value: 2, label: "2 hours" },
  { value: 6, label: "6 hours" },
  { value: 12, label: "12 hours" },
  { value: 24, label: "1 day" },
  { value: 48, label: "2 days" },
  { value: 72, label: "3 days" },
];

export default function NewRequirement() {
  const [, setLocation] = useLocation();
  const { user } = useAuth();
  const { toast } = useToast();
  const qc = useQueryClient();

  const { data: categories } = useListCategories();
  const createMutation = useCreateRequirement();

  const form = useForm<FormData>({
    resolver: zodResolver(schema),
    defaultValues: {
      categoryId: "",
      title: "",
      description: "",
      city: user?.city ?? "",
      state: user?.state ?? "",
      maxBudget: 5000,
      deadlineHours: 24,
      customData: {},
      isRecurring: false,
      recurringInterval: "",
      isMegaProject: false,
      isSyndicate: false,
      jugaadMode: false,
    },
  });

  const [activeSection, setActiveSection] = useState<RequirementFormSection>("overview");
  const [auctionRules, setAuctionRules] = useState<AuctionIntegrityRules>({ ...DEFAULT_AUCTION_RULES });
  const [boqItems, setBoqItems] = useState<BoqLineItem[]>([]);
  const [milestones, setMilestones] = useState<MilestoneCheckpoint[]>([]);
  const [extractedDocNotes, setExtractedDocNotes] = useState<string>("");

  const selectedCategoryId = form.watch("categoryId");
  const title = form.watch("title");
  const description = form.watch("description");
  const city = form.watch("city");
  const state = form.watch("state");
  const maxBudget = form.watch("maxBudget");
  const deadlineHours = form.watch("deadlineHours");
  const customData = form.watch("customData");
  const isRecurring = form.watch("isRecurring");
  const recurringInterval = form.watch("recurringInterval");
  const isMegaProject = form.watch("isMegaProject");
  const isSyndicate = form.watch("isSyndicate");
  const jugaadMode = form.watch("jugaadMode");
  const categoryList = Array.isArray(categories) ? categories : [];
  const selectedCategory = categoryList.find((c: Category) => c.id === selectedCategoryId);

  const boqTargetRatesMap = Object.fromEntries(
    boqItems.map((item) => [item.id, item.targetUnitRateInr ?? 0])
  );
  const boqTargetTotals = computeBoqTotals(
    boqItems.filter((item) => item.description.trim().length > 0 && item.quantity > 0),
    boqTargetRatesMap
  );
  const milestonePercentSum = milestones.reduce((sum, m) => sum + (Number(m.percentage) || 0), 0);

  const addBoqRow = () => {
    setBoqItems((prev) => [
      ...prev,
      {
        id: `boq_${Date.now()}_${prev.length + 1}`,
        description: "",
        unit: "Nos",
        quantity: 1,
        targetUnitRateInr: 0,
      },
    ]);
  };

  const updateBoqRow = (id: string, patch: Partial<BoqLineItem>) => {
    setBoqItems((prev) => prev.map((row) => (row.id === id ? { ...row, ...patch } : row)));
  };

  const removeBoqRow = (id: string) => {
    setBoqItems((prev) => prev.filter((row) => row.id !== id));
  };

  const loadStandardMilestones = () => {
    const base = Date.now();
    setMilestones([
      {
        id: `ms_${base}_1`,
        title: "Mobilization & Material Dispatch",
        percentage: 30,
        status: "pending",
      },
      {
        id: `ms_${base}_2`,
        title: "Mid-Work Execution & Site Inspection",
        percentage: 40,
        status: "pending",
      },
      {
        id: `ms_${base}_3`,
        title: "Final Handover & QA Sign-Off",
        percentage: 30,
        status: "pending",
      },
    ]);
  };

  const addMilestoneRow = () => {
    setMilestones((prev) => [
      ...prev,
      {
        id: `ms_${Date.now()}_${prev.length + 1}`,
        title: "",
        percentage: Math.max(1, 100 - prev.reduce((s, m) => s + (Number(m.percentage) || 0), 0)),
        status: "pending",
      },
    ]);
  };

  const updateMilestoneRow = (id: string, patch: Partial<MilestoneCheckpoint>) => {
    setMilestones((prev) => prev.map((row) => (row.id === id ? { ...row, ...patch } : row)));
  };

  const removeMilestoneRow = (id: string) => {
    setMilestones((prev) => prev.filter((row) => row.id !== id));
  };

  const handleApplyAiBoqDraft = (draft: StructuredBoqDraft) => {
    const matchedCat =
      categoryList.find((c: Category) => c.slug.toLowerCase() === draft.categorySlug.toLowerCase()) ??
      categoryList.find((c: Category) => c.slug.toLowerCase().includes("civil") || c.slug.toLowerCase().includes("construction")) ??
      categoryList[0];

    if (matchedCat) {
      form.setValue("categoryId", matchedCat.id, { shouldValidate: true, shouldDirty: true });
    }
    form.setValue("title", draft.title, { shouldValidate: true, shouldDirty: true });
    form.setValue("description", draft.description, { shouldValidate: true, shouldDirty: true });
    form.setValue("city", draft.city, { shouldValidate: true, shouldDirty: true });
    form.setValue("state", draft.state, { shouldValidate: true, shouldDirty: true });
    form.setValue("maxBudget", draft.maxBudget, { shouldValidate: true, shouldDirty: true });
    form.setValue("deadlineHours", draft.deadlineHours, { shouldValidate: true, shouldDirty: true });

    const now = Date.now();
    if (draft.boqItems.length > 0) {
      setBoqItems(
        draft.boqItems.map((item, idx) => ({
          id: `boq_ai_${now}_${idx + 1}`,
          description: item.description,
          unit: item.unit,
          quantity: item.quantity,
          targetUnitRateInr: item.targetUnitRateInr,
        }))
      );
    }
    if (draft.milestones.length > 0) {
      setMilestones(
        draft.milestones.map((m, idx) => ({
          id: `ms_ai_${now}_${idx + 1}`,
          title: m.title,
          percentage: m.percentage,
          status: "pending",
        }))
      );
    }

    toast({
      title: "Structured RFQ & BOQ applied",
      description: `Populated ${draft.boqItems.length} BOQ items and ${draft.milestones.length} milestones. Review and edit before posting.`,
    });
  };

  const onSubmit = (data: FormData) => {
    const validBoq = boqItems.filter(
      (item) => item.description.trim().length > 0 && Number(item.quantity) > 0
    );
    const validMilestones = milestones.filter(
      (m) => m.title.trim().length > 0 && Number(m.percentage) > 0
    );

    if (validMilestones.length > 0) {
      const sum = validMilestones.reduce((acc, m) => acc + Math.round(Number(m.percentage)), 0);
      if (sum !== 100) {
        toast({
          title: "Milestone percentages must total 100%",
          description: `Currently ${sum}%. Adjust your milestone percentages before posting.`,
          variant: "destructive",
        });
        return;
      }
    }

    const mergedCustomData: Record<string, unknown> = {
      ...(data.customData ?? {}),
      __auctionRules: {
        minBidDecrementInr: Math.max(0, Math.round(Number(auctionRules.minBidDecrementInr) || 0)),
        minBidDecrementPercent: Math.max(0, Math.min(25, Number(auctionRules.minBidDecrementPercent) || 0)),
        autoExtendWindowSeconds: Math.max(0, Math.round(Number(auctionRules.autoExtendWindowSeconds) || 0)),
        autoExtendBySeconds: Math.max(0, Math.round(Number(auctionRules.autoExtendBySeconds) || 0)),
        maxAutoExtensions: Math.round(Number(auctionRules.maxAutoExtensions) ?? 5),
        sealedLiveIdentities: Boolean(auctionRules.sealedLiveIdentities),
      },
    };

    if (validBoq.length > 0) {
      mergedCustomData.__boqItems = validBoq;
    }
    if (validMilestones.length > 0) {
      mergedCustomData.__milestones = validMilestones.map((m) => ({
        id: m.id,
        title: m.title.trim(),
        percentage: Math.round(Number(m.percentage)),
        status: "pending",
      }));
    }

    createMutation.mutate(
      {
        data: {
          categoryId: data.categoryId,
          title: data.title,
          description: data.description,
          city: data.city,
          state: data.state,
          maxBudget: data.maxBudget,
          deadlineHours: data.deadlineHours,
          customData: mergedCustomData as unknown as Parameters<
            typeof createMutation.mutate
          >[0]["data"]["customData"],
          isRecurring: data.isRecurring,
          recurringInterval: data.recurringInterval || undefined,
          isMegaProject: data.isMegaProject,
          isSyndicate: data.isSyndicate,
          jugaadMode: data.jugaadMode,
        },
      },
      {
        onSuccess: (req) => {
          toast({ title: "Requirement posted!", description: "Providers will start bidding shortly." });
          qc.invalidateQueries({ queryKey: getListRequirementsQueryKey() });
          setLocation(`/requirements/${req.id}`);
        },
        onError: () => {
          toast({ title: "Error", description: "Failed to post requirement", variant: "destructive" });
        },
      }
    );
  };

  return (
    <Layout>
      <div className="max-w-5xl mx-auto">
        <div className="mb-6">
          <h1 className="text-2xl font-bold">Post a Problem</h1>
          <p className="text-muted-foreground text-sm mt-1">
            Describe what you need and set your maximum budget. Providers will compete to win your project.
          </p>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <div className="lg:col-span-7 space-y-5">
            <AiBoqDraftPanel
              defaultCity={city || user?.city || "Hyderabad"}
              defaultState={state || user?.state || "Telangana"}
              externalSeedNotes={extractedDocNotes}
              onApplyDraft={handleApplyAiBoqDraft}
            />

            <AiDocumentAnalyzerCard
              onSendNotesToBoq={(notes) => {
                setExtractedDocNotes(notes);
                toast({
                  title: "Extracted notes ready",
                  description: "Click 'Load Extracted Notes' in the BOQ generator above to draft your structured RFQ.",
                });
              }}
            />

            <Form {...form}>
              <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-5">
                {/* Category */}
                <Card onMouseDown={() => setActiveSection("category")} onFocusCapture={() => setActiveSection("category")}>
                  <CardHeader className="pb-3">
                    <CardTitle className="text-sm font-semibold">Category</CardTitle>
                  </CardHeader>
                  <CardContent>
                <FormField
                  control={form.control}
                  name="categoryId"
                  render={({ field }) => (
                    <FormItem>
                      <div className="grid grid-cols-3 sm:grid-cols-4 gap-2">
                        {categoryList.map((cat: Category) => {
                          const Icon = getCategoryIcon(cat.iconName);
                          return (
                            <button
                              key={cat.id}
                              type="button"
                              onClick={() => field.onChange(cat.id)}
                              className={`flex flex-col items-center gap-1.5 p-3 rounded-xl border-2 transition-all ${field.value === cat.id ? "border-primary bg-primary/5" : "border-border hover:border-primary/40"}`}
                              data-testid={`button-cat-${cat.slug}`}
                            >
                              <Icon className={`h-5 w-5 ${field.value === cat.id ? "text-primary" : "text-muted-foreground"}`} />
                              <span className="text-[11px] font-medium text-center leading-tight">{cat.name}</span>
                            </button>
                          );
                        })}
                      </div>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </CardContent>
            </Card>

            {/* Problem Details */}
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-sm font-semibold">Problem Details</CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <FormField control={form.control} name="title" render={({ field }) => (
                  <FormItem onFocusCapture={() => setActiveSection("title")}>
                    <FormLabel>Title</FormLabel>
                    <FormControl>
                      <Input placeholder="e.g. Need ACL surgery package in Hyderabad" data-testid="input-title" {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )} />

                <FormField control={form.control} name="description" render={({ field }) => (
                  <FormItem onFocusCapture={() => setActiveSection("description")}>
                    <FormLabel>Description</FormLabel>
                    <FormControl>
                      <Textarea
                        placeholder="Describe your requirement in detail. The more you share, the better bids you'll receive."
                        rows={4}
                        data-testid="input-description"
                        {...field}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )} />

                {/* Dynamic Category Fields */}
                {selectedCategory?.customFields && (selectedCategory.customFields as Array<{key: string; label: string; type: string; options?: string[]; required?: boolean}>).map((cf) => (
                  <FormField
                    key={cf.key}
                    control={form.control}
                    name={`customData.${cf.key}` as "customData"}
                    render={({ field }) => (
                      <FormItem onFocusCapture={() => setActiveSection("custom")}>
                        <FormLabel>{cf.label}{cf.required && <span className="text-destructive ml-1">*</span>}</FormLabel>
                        <FormControl>
                          {cf.type === "select" && cf.options ? (
                            <Select onValueChange={field.onChange} value={String(field.value ?? "")}>
                              <SelectTrigger data-testid={`select-${cf.key}`}>
                                <SelectValue placeholder={`Select ${cf.label}`} />
                              </SelectTrigger>
                              <SelectContent>
                                {cf.options.map((opt) => (
                                  <SelectItem key={opt} value={opt}>{opt}</SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          ) : (
                            <Input placeholder={cf.label} data-testid={`input-${cf.key}`} value={String(field.value ?? "")} onChange={field.onChange} />
                          )}
                        </FormControl>
                      </FormItem>
                    )}
                  />
                ))}
              </CardContent>
            </Card>

            {/* Location & Budget */}
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-sm font-semibold">Location & Budget</CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="grid grid-cols-2 gap-3" onFocusCapture={() => setActiveSection("location")}>
                  <FormField control={form.control} name="city" render={({ field }) => (
                    <FormItem>
                      <FormLabel>City</FormLabel>
                      <FormControl><Input placeholder="Bangalore" data-testid="input-city" {...field} /></FormControl>
                      <FormMessage />
                    </FormItem>
                  )} />
                  <FormField control={form.control} name="state" render={({ field }) => (
                    <FormItem>
                      <FormLabel>State</FormLabel>
                      <FormControl><Input placeholder="Karnataka" data-testid="input-state" {...field} /></FormControl>
                      <FormMessage />
                    </FormItem>
                  )} />
                </div>

                <FormField control={form.control} name="maxBudget" render={({ field }) => {
                  const sliderMax = Math.max(500000, Math.ceil((field.value || 500) / 100000) * 100000);
                  return (
                    <FormItem onMouseDown={() => setActiveSection("budget")} onFocusCapture={() => setActiveSection("budget")}>
                      <FormLabel className="flex flex-wrap items-center justify-between gap-2">
                        <span>Maximum Budget</span>
                        <div className="flex items-center gap-2">
                          <div className="relative flex items-center">
                            <IndianRupee className="h-3.5 w-3.5 text-primary absolute left-2 pointer-events-none" />
                            <Input
                              type="number"
                              min={100}
                              step={500}
                              value={field.value}
                              onChange={(e) => {
                                setActiveSection("budget");
                                const nextVal = Number(e.target.value);
                                field.onChange(Number.isFinite(nextVal) ? Math.max(0, nextVal) : 0);
                              }}
                              className="h-8 w-32 pl-6 pr-2 text-right font-bold text-primary tabular-nums"
                              aria-label="Maximum Budget in INR"
                              data-testid="input-max-budget"
                            />
                          </div>
                          {field.value > 10000 && <Badge className="text-[10px] bg-amber-500 text-white">High Value</Badge>}
                        </div>
                      </FormLabel>
                      <FormControl>
                        <Slider
                          min={500}
                          max={sliderMax}
                          step={500}
                          value={[Math.min(sliderMax, Math.max(500, field.value || 500))]}
                          onValueChange={(v) => {
                            setActiveSection("budget");
                            field.onChange(v[0]);
                          }}
                          className="mt-2"
                          data-testid="slider-budget"
                        />
                      </FormControl>
                      <div className="flex justify-between text-xs text-muted-foreground mt-1 tabular-nums">
                        <span>₹500</span>
                        <span>₹{sliderMax.toLocaleString("en-IN")}</span>
                      </div>
                      <FormMessage />
                    </FormItem>
                  );
                }} />

                <FormField control={form.control} name="deadlineHours" render={({ field }) => (
                  <FormItem onMouseDown={() => setActiveSection("deadline")} onFocusCapture={() => setActiveSection("deadline")}>
                    <FormLabel className="flex items-center gap-1.5">
                      <Clock className="h-3.5 w-3.5" />
                      Auction Duration
                    </FormLabel>
                    <div className="grid grid-cols-3 sm:grid-cols-6 gap-2 mt-1">
                      {DEADLINE_OPTIONS.map((opt) => (
                        <button
                          key={opt.value}
                          type="button"
                          onClick={() => {
                            setActiveSection("deadline");
                            field.onChange(opt.value);
                          }}
                          className={`py-2 px-3 rounded-lg border text-xs font-medium transition-all ${field.value === opt.value ? "border-primary bg-primary/5 text-primary" : "border-border hover:border-primary/40"}`}
                          data-testid={`button-deadline-${opt.value}`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                    <FormMessage />
                  </FormItem>
                )} />
              </CardContent>
            </Card>

            {/* Market Price Predictor */}
            <MarketPricePredictor
              categoryId={selectedCategoryId}
              city={city}
              state={state}
              deadlineHours={deadlineHours}
              maxBudget={maxBudget}
              isSyndicate={isSyndicate}
              isMegaProject={isMegaProject}
              onApplyBudget={(amount) => {
                setActiveSection("budget");
                form.setValue("maxBudget", amount, { shouldValidate: true, shouldDirty: true });
              }}
              onInteract={() => setActiveSection("budget")}
            />

            {/* Recurring */}
            <Card onMouseDown={() => setActiveSection("recurring")} onFocusCapture={() => setActiveSection("recurring")}>
              <CardContent className="p-4 space-y-3">
                <FormField control={form.control} name="isRecurring" render={({ field }) => (
                  <FormItem className="flex items-center justify-between">
                    <div>
                      <FormLabel className="flex items-center gap-1.5">
                        <RefreshCw className="h-4 w-4 text-blue-600" />
                        Recurring Requirement
                      </FormLabel>
                      <p className="text-xs text-muted-foreground mt-0.5">
                        One-click repost when this auction closes. E.g. weekly office cleaning.
                      </p>
                    </div>
                    <FormControl>
                      <Switch checked={field.value} onCheckedChange={field.onChange} data-testid="switch-recurring" />
                    </FormControl>
                  </FormItem>
                )} />

                {isRecurring && (
                  <FormField control={form.control} name="recurringInterval" render={({ field }) => (
                    <FormItem>
                      <FormLabel className="text-xs">How often?</FormLabel>
                      <div className="grid grid-cols-2 gap-2 mt-1">
                        {RECURRING_INTERVALS.map((opt) => (
                          <button
                            key={opt.value}
                            type="button"
                            onClick={() => field.onChange(opt.value)}
                            className={`py-2 px-3 rounded-lg border text-xs font-medium transition-all ${field.value === opt.value ? "border-blue-500 bg-blue-50 dark:bg-blue-950/20 text-blue-700 dark:text-blue-300" : "border-border hover:border-blue-300"}`}
                            data-testid={`button-interval-${opt.value}`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </FormItem>
                  )} />
                )}
              </CardContent>
            </Card>

            {/* Advanced Toggles — Mega Project, Syndicate, Jugaad */}
            <Card onMouseDown={() => setActiveSection("modes")} onFocusCapture={() => setActiveSection("modes")}>
              <CardContent className="p-4 space-y-4">
                <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">Special Modes</p>

                <FormField control={form.control} name="isMegaProject" render={({ field }) => (
                  <FormItem className="flex items-center justify-between">
                    <div>
                      <FormLabel className="flex items-center gap-1.5 cursor-pointer">
                        <Zap className="h-4 w-4 text-purple-600" />
                        Mega Project
                      </FormLabel>
                      <p className="text-xs text-muted-foreground mt-0.5">
                        Split into sub-tasks. Providers bid on individual tasks.
                      </p>
                    </div>
                    <FormControl>
                      <Switch checked={field.value} onCheckedChange={field.onChange} data-testid="switch-mega-project" />
                    </FormControl>
                  </FormItem>
                )} />
                {isMegaProject && (
                  <div className="ml-6 p-2.5 rounded-lg bg-purple-50 dark:bg-purple-950/20 text-xs text-purple-700 dark:text-purple-400 border border-purple-200 dark:border-purple-800">
                    After posting, you can add sub-tasks (Catering, Flowers, DJ, etc.) with individual budgets. Providers bid on each task separately.
                  </div>
                )}

                <FormField control={form.control} name="isSyndicate" render={({ field }) => (
                  <FormItem className="flex items-center justify-between">
                    <div>
                      <FormLabel className="flex items-center gap-1.5 cursor-pointer">
                        <Users className="h-4 w-4 text-teal-600" />
                        Society Syndicate (Group Buy)
                      </FormLabel>
                      <p className="text-xs text-muted-foreground mt-0.5">
                        Pool your requirement with neighbours. Providers see "Bulk Deal" and bid lower.
                      </p>
                    </div>
                    <FormControl>
                      <Switch checked={field.value} onCheckedChange={field.onChange} data-testid="switch-syndicate" />
                    </FormControl>
                  </FormItem>
                )} />
                {isSyndicate && (
                  <div className="ml-6 p-2.5 rounded-lg bg-teal-50 dark:bg-teal-950/20 text-xs text-teal-700 dark:text-teal-400 border border-teal-200 dark:border-teal-800">
                    A shareable link will be generated after posting. Anyone joining the syndicate strengthens the group's bargaining power.
                  </div>
                )}

                <FormField control={form.control} name="jugaadMode" render={({ field }) => (
                  <FormItem className="flex items-center justify-between">
                    <div>
                      <FormLabel className="flex items-center gap-1.5 cursor-pointer">
                        <MessageSquare className="h-4 w-4 text-orange-500" />
                        Jugaad Mode
                      </FormLabel>
                      <p className="text-xs text-muted-foreground mt-0.5">
                        Don't know the category? Just describe your problem in plain language.
                      </p>
                    </div>
                    <FormControl>
                      <Switch checked={field.value} onCheckedChange={field.onChange} data-testid="switch-jugaad" />
                    </FormControl>
                  </FormItem>
                )} />
                {jugaadMode && (
                  <div className="ml-6 p-2.5 rounded-lg bg-orange-50 dark:bg-orange-950/20 text-xs text-orange-700 dark:text-orange-400 border border-orange-200 dark:border-orange-800">
                    Your post will be shown with a "Jugaad" badge. Providers from all categories can suggest solutions.
                  </div>
                )}
              </CardContent>
            </Card>

            {/* Auction Integrity Rules */}
            <Card className="border-primary/20">
              <CardHeader className="pb-3">
                <CardTitle className="text-sm font-semibold flex items-center gap-2">
                  <ShieldCheck className="h-4 w-4 text-primary" />
                  Reverse Auction Integrity Rules
                </CardTitle>
                <p className="text-xs text-muted-foreground">
                  Prevent ₹1 bid spam, stop last-second sniping, and optionally seal bidder identities while bidding is live.
                </p>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="text-xs font-medium block mb-1">Min Bid Decrement (₹ Fixed)</label>
                    <Input
                      type="number"
                      min={0}
                      step={50}
                      value={auctionRules.minBidDecrementInr}
                      onChange={(e) =>
                        setAuctionRules((prev) => ({
                          ...prev,
                          minBidDecrementInr: Math.max(0, Number(e.target.value) || 0),
                        }))
                      }
                      placeholder="e.g. 500"
                      data-testid="input-min-decrement-inr"
                    />
                    <p className="text-[11px] text-muted-foreground mt-1">
                      0 = no fixed ₹ step. Server enforces higher of ₹ or %.
                    </p>
                  </div>
                  <div>
                    <label className="text-xs font-medium block mb-1">Min Bid Decrement (% of L1)</label>
                    <Input
                      type="number"
                      min={0}
                      max={25}
                      step={0.5}
                      value={auctionRules.minBidDecrementPercent}
                      onChange={(e) =>
                        setAuctionRules((prev) => ({
                          ...prev,
                          minBidDecrementPercent: Math.max(0, Math.min(25, Number(e.target.value) || 0)),
                        }))
                      }
                      placeholder="e.g. 1"
                      data-testid="input-min-decrement-percent"
                    />
                    <p className="text-[11px] text-muted-foreground mt-1">
                      e.g., 1% requires each new L1 to beat current L1 by ≥1%.
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="text-xs font-medium block mb-1">Anti-Snipe Window</label>
                    <Select
                      value={String(auctionRules.autoExtendWindowSeconds)}
                      onValueChange={(v) =>
                        setAuctionRules((prev) => ({ ...prev, autoExtendWindowSeconds: Number(v) }))
                      }
                    >
                      <SelectTrigger data-testid="select-snipe-window">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="0">Disabled</SelectItem>
                        <SelectItem value="60">Last 1 min</SelectItem>
                        <SelectItem value="120">Last 2 mins</SelectItem>
                        <SelectItem value="180">Last 3 mins</SelectItem>
                        <SelectItem value="300">Last 5 mins</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div>
                    <label className="text-xs font-medium block mb-1">Extend Deadline By</label>
                    <Select
                      value={String(auctionRules.autoExtendBySeconds)}
                      onValueChange={(v) =>
                        setAuctionRules((prev) => ({ ...prev, autoExtendBySeconds: Number(v) }))
                      }
                      disabled={auctionRules.autoExtendWindowSeconds === 0}
                    >
                      <SelectTrigger data-testid="select-snipe-extend">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="120">+2 mins</SelectItem>
                        <SelectItem value="180">+3 mins</SelectItem>
                        <SelectItem value="300">+5 mins</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div>
                    <label className="text-xs font-medium block mb-1">Max Extensions</label>
                    <Select
                      value={String(auctionRules.maxAutoExtensions)}
                      onValueChange={(v) =>
                        setAuctionRules((prev) => ({ ...prev, maxAutoExtensions: Number(v) }))
                      }
                      disabled={auctionRules.autoExtendWindowSeconds === 0}
                    >
                      <SelectTrigger data-testid="select-snipe-max">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="3">Up to 3</SelectItem>
                        <SelectItem value="5">Up to 5</SelectItem>
                        <SelectItem value="10">Up to 10</SelectItem>
                        <SelectItem value="-1">Unlimited</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </div>

                <div className="flex items-center justify-between p-3 rounded-lg border border-border bg-muted/30">
                  <div>
                    <div className="text-xs font-semibold flex items-center gap-1.5">
                      <Lock className="h-3.5 w-3.5 text-primary" />
                      Sealed Live Bidder Identities (Anti-Collusion)
                    </div>
                    <p className="text-[11px] text-muted-foreground mt-0.5">
                      Mask vendor names as &ldquo;Bidder A / B / C&rdquo; while the auction is open to prevent cartel signaling. Identities reveal when bidding ends or closes.
                    </p>
                  </div>
                  <Switch
                    checked={auctionRules.sealedLiveIdentities}
                    onCheckedChange={(checked) =>
                      setAuctionRules((prev) => ({ ...prev, sealedLiveIdentities: checked }))
                    }
                    data-testid="switch-sealed-identities"
                  />
                </div>
              </CardContent>
            </Card>

            {/* Structured BOQ Builder (Optional) */}
            <Card>
              <CardHeader className="pb-3">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div>
                    <CardTitle className="text-sm font-semibold flex items-center gap-2">
                      <FileSpreadsheet className="h-4 w-4 text-primary" />
                      Structured BOQ / Line Items (Optional)
                    </CardTitle>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      Providers will quote unit rates per line item and unlock a side-by-side Comparative Statement (CS).
                    </p>
                  </div>
                  <Button type="button" variant="outline" size="sm" onClick={addBoqRow} data-testid="button-add-boq-row">
                    <Plus className="h-3.5 w-3.5 mr-1" />
                    Add Line Item
                  </Button>
                </div>
              </CardHeader>
              {boqItems.length > 0 && (
                <CardContent className="space-y-3 pt-0">
                  {boqItems.map((item, idx) => (
                    <div key={item.id} className="grid grid-cols-12 gap-2 items-end p-2.5 rounded-lg border border-border bg-muted/20">
                      <div className="col-span-12 sm:col-span-5">
                        <label className="text-[11px] text-muted-foreground block mb-1">Item #{idx + 1} Description</label>
                        <Input
                          value={item.description}
                          onChange={(e) => updateBoqRow(item.id, { description: e.target.value })}
                          placeholder="e.g. TMT Steel Fe550D 12mm"
                          className="h-8 text-xs"
                        />
                      </div>
                      <div className="col-span-4 sm:col-span-2">
                        <label className="text-[11px] text-muted-foreground block mb-1">Unit</label>
                        <Input
                          value={item.unit}
                          onChange={(e) => updateBoqRow(item.id, { unit: e.target.value })}
                          placeholder="MT / Sqft"
                          className="h-8 text-xs"
                        />
                      </div>
                      <div className="col-span-4 sm:col-span-2">
                        <label className="text-[11px] text-muted-foreground block mb-1">Qty</label>
                        <Input
                          type="number"
                          min={0.01}
                          step="any"
                          value={item.quantity}
                          onChange={(e) =>
                            updateBoqRow(item.id, { quantity: Math.max(0, Number(e.target.value) || 0) })
                          }
                          className="h-8 text-xs tabular-nums"
                        />
                      </div>
                      <div className="col-span-3 sm:col-span-2">
                        <label className="text-[11px] text-muted-foreground block mb-1">Est. Rate (₹)</label>
                        <Input
                          type="number"
                          min={0}
                          step="any"
                          value={item.targetUnitRateInr ?? 0}
                          onChange={(e) =>
                            updateBoqRow(item.id, {
                              targetUnitRateInr: Math.max(0, Number(e.target.value) || 0),
                            })
                          }
                          className="h-8 text-xs tabular-nums"
                        />
                      </div>
                      <div className="col-span-1 flex justify-end">
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="h-8 w-8 text-muted-foreground hover:text-destructive"
                          onClick={() => removeBoqRow(item.id)}
                          aria-label="Remove BOQ item"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    </div>
                  ))}
                  {boqTargetTotals.grandTotalInr > 0 && (
                    <div className="flex items-center justify-between gap-2 p-2.5 rounded-lg bg-primary/5 border border-primary/20 text-xs">
                      <span>
                        Estimated BOQ Total:{" "}
                        <strong className="tabular-nums text-primary">
                          ₹{boqTargetTotals.grandTotalInr.toLocaleString("en-IN")}
                        </strong>
                      </span>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-7 text-xs"
                        onClick={() =>
                          form.setValue("maxBudget", Math.max(100, Math.round(boqTargetTotals.grandTotalInr)), {
                            shouldValidate: true,
                          })
                        }
                      >
                        Apply Total to Max Budget
                      </Button>
                    </div>
                  )}
                </CardContent>
              )}
            </Card>

            {/* Milestone Proof & Sign-Off Plan (Optional) */}
            <Card>
              <CardHeader className="pb-3">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div>
                    <CardTitle className="text-sm font-semibold flex items-center gap-2">
                      <ClipboardCheck className="h-4 w-4 text-primary" />
                      Milestone Proof &amp; Sign-Off Plan (Optional)
                    </CardTitle>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      Define stage checkpoints where the awarded provider submits proof for your sign-off.
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    {milestones.length === 0 && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={loadStandardMilestones}
                        data-testid="button-load-standard-milestones"
                      >
                        Load 30 / 40 / 30 Plan
                      </Button>
                    )}
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={addMilestoneRow}
                      data-testid="button-add-milestone"
                    >
                      <Plus className="h-3.5 w-3.5 mr-1" />
                      Add Stage
                    </Button>
                  </div>
                </div>
              </CardHeader>
              {milestones.length > 0 && (
                <CardContent className="space-y-2.5 pt-0">
                  {milestones.map((ms, idx) => (
                    <div key={ms.id} className="grid grid-cols-12 gap-2 items-center">
                      <div className="col-span-8">
                        <Input
                          value={ms.title}
                          onChange={(e) => updateMilestoneRow(ms.id, { title: e.target.value })}
                          placeholder={`Milestone ${idx + 1} deliverable`}
                          className="h-8 text-xs"
                        />
                      </div>
                      <div className="col-span-3">
                        <div className="relative">
                          <Input
                            type="number"
                            min={1}
                            max={100}
                            value={ms.percentage}
                            onChange={(e) =>
                              updateMilestoneRow(ms.id, {
                                percentage: Math.max(0, Math.min(100, Number(e.target.value) || 0)),
                              })
                            }
                            className="h-8 text-xs pr-6 tabular-nums"
                          />
                          <span className="absolute right-2 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">%</span>
                        </div>
                      </div>
                      <div className="col-span-1 flex justify-end">
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="h-8 w-8 text-muted-foreground hover:text-destructive"
                          onClick={() => removeMilestoneRow(ms.id)}
                          aria-label="Remove milestone"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    </div>
                  ))}
                  <div className="flex items-center justify-between text-xs pt-1">
                    <span className="text-muted-foreground">Total stage weight must equal 100%.</span>
                    <Badge
                      variant={milestonePercentSum === 100 ? "default" : "destructive"}
                      className="text-[11px] tabular-nums"
                    >
                      Total: {milestonePercentSum}%
                    </Badge>
                  </div>
                </CardContent>
              )}
            </Card>

                <Button type="submit" size="lg" className="w-full font-semibold" disabled={createMutation.isPending} data-testid="button-submit">
                  {createMutation.isPending ? (
                    <Loader2 className="h-4 w-4 animate-spin mr-2" />
                  ) : (
                    <PlusCircle className="h-4 w-4 mr-2" />
                  )}
                  Post Requirement
                </Button>
              </form>
            </Form>
          </div>

          <div className="lg:col-span-5">
            <RequirementQuickTips
              activeSection={activeSection}
              selectedCategory={selectedCategory}
              title={title}
              description={description}
              city={city}
              state={state}
              maxBudget={maxBudget}
              deadlineHours={deadlineHours}
              isRecurring={isRecurring}
              recurringInterval={recurringInterval}
              isMegaProject={isMegaProject}
              isSyndicate={isSyndicate}
              jugaadMode={jugaadMode}
              customData={customData}
            />
          </div>
        </div>
      </div>
    </Layout>
  );
}
