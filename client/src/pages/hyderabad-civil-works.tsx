import { useEffect, useMemo, useState } from "react";
import { Link, useLocation } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { ThemeToggle } from "@/components/theme-toggle";
import { RfqShareKit } from "@/components/rfq-share-kit";
import { useToast } from "@/hooks/use-toast";
import {
  calculateIllustrativeBoqSpread,
  captureUrlAttribution,
  HYDERABAD_ZONES,
  readStoredAttribution,
  type CivilProjectType,
  type LeadRole,
} from "@/lib/growth-marketing";
import {
  ArrowRight,
  Building2,
  Calculator,
  CheckCircle2,
  ClipboardList,
  Gavel,
  HardHat,
  MapPin,
  ShieldCheck,
  Users,
} from "lucide-react";

interface PublicRequirementItem {
  id: string;
  title: string;
  city?: string | null;
  state?: string | null;
  maxBudget?: number | null;
  lowestBid?: number | null;
  bidCount?: number | null;
  deadline?: string | null;
  categoryName?: string | null;
}

const FAQ_ITEMS = [
  {
    q: "Is there any fee to join the Hyderabad civil works pilot?",
    a: "No. During our manually supported Hyderabad & Telangana pilot, onboarding, BOQ digitization, and bidding are free for both buyers and GST-registered civil contractors.",
  },
  {
    q: "Does OmniBid hold construction funds or provide escrow right now?",
    a: "No. OmniBid currently operates as a structured BOQ reverse-auction and milestone tracking workflow. Buyers and contractors handle contract execution and payment terms directly until any formal payment-provider and regulatory clearances are completed.",
  },
  {
    q: "Can I invite civil contractors I already know to bid?",
    a: "Yes. After posting your civil scope or BOQ, you receive a ready-to-forward WhatsApp invite link so your known contractors can submit itemized quotes alongside local Hyderabad bidders on the same format.",
  },
  {
    q: "Which Hyderabad areas and civil scopes are covered first?",
    a: "We focus on residential RCC and masonry (G+2 to G+5), apartment RWA waterproofing and civil repairs, industrial shed flooring in Patancheru/Jeedimetla/Shamshabad, and compound wall or site grading works across Greater Hyderabad.",
  },
];

function serializeJsonLdSafe(data: unknown): string {
  return JSON.stringify(data)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026");
}

export default function HyderabadCivilWorksPage() {
  const [, setLocation] = useLocation();
  const { toast } = useToast();
  const [heroImgFailed, setHeroImgFailed] = useState(false);

  // Illustrative BOQ Estimator State
  const [projectType, setProjectType] = useState<CivilProjectType>("residential_rcc");
  const [budgetInr, setBudgetInr] = useState<number>(1_500_000);

  // Pilot Lead Capture Form State
  const [name, setName] = useState("");
  const [organization, setOrganization] = useState("");
  const [role, setRole] = useState<LeadRole>("buyer");
  const [zone, setZone] = useState<string>(HYDERABAD_ZONES[0]);
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [projectScope, setProjectScope] = useState("");
  const [estimatedValue, setEstimatedValue] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submittedLeadId, setSubmittedLeadId] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    captureUrlAttribution();
    document.title = "Hyderabad Civil Works Reverse Auctions | OmniBid India";
  }, []);

  const estimate = useMemo(
    () => calculateIllustrativeBoqSpread(projectType, budgetInr),
    [projectType, budgetInr]
  );

  const { data: openReqs = [], isLoading: reqsLoading } = useQuery<PublicRequirementItem[]>({
    queryKey: ["hyderabad-civil-open-requirements"],
    queryFn: async () => {
      const res = await fetch("/api/requirements?limit=12");
      if (!res.ok) return [];
      const payload = await res.json();
      const list: PublicRequirementItem[] = Array.isArray(payload?.requirements)
        ? payload.requirements
        : Array.isArray(payload)
          ? payload
          : [];
      return list.filter((item) => {
        const text = `${item.title || ""} ${item.city || ""} ${item.state || ""} ${item.categoryName || ""}`.toLowerCase();
        return (
          !text.includes("[demo]") &&
          (text.includes("hyderabad") ||
            text.includes("telangana") ||
            text.includes("civil") ||
            text.includes("construction") ||
            text.includes("rcc"))
        );
      });
    },
  });

  const faqJsonLd = useMemo(
    () =>
      serializeJsonLdSafe({
        "@context": "https://schema.org",
        "@type": "FAQPage",
        mainEntity: FAQ_ITEMS.map((item) => ({
          "@type": "Question",
          name: item.q,
          acceptedAnswer: {
            "@type": "Answer",
            text: item.a,
          },
        })),
      }),
    []
  );

  const handleLeadSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    const cleanPhone = phone.replace(/[\s-]/g, "");
    if (!/^(\+91)?[6-9]\d{9}$/.test(cleanPhone)) {
      setFormError("Enter a valid 10-digit Indian mobile number (e.g. 9848012345).");
      return;
    }
    if (name.trim().length < 2) {
      setFormError("Please enter your full name.");
      return;
    }
    if (projectScope.trim().length < 5) {
      setFormError("Briefly describe your civil works scope or contracting trade.");
      return;
    }

    const attr = readStoredAttribution();
    const numericEst = estimatedValue.trim() ? Number(estimatedValue.replace(/,/g, "")) : null;

    setSubmitting(true);
    try {
      const res = await fetch("/api/growth/leads/public", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: name.trim(),
          organization: organization.trim(),
          role,
          zone,
          phone: cleanPhone,
          email: email.trim(),
          projectScope: projectScope.trim(),
          estimatedValueInr:
            numericEst !== null && Number.isFinite(numericEst) && numericEst > 0
              ? Math.round(numericEst)
              : null,
          utmSource: attr?.utmSource ?? "hyderabad_landing",
          utmMedium: attr?.utmMedium ?? "organic",
          utmCampaign: attr?.utmCampaign ?? "hyd_civil_pilot",
        }),
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || "Could not submit your inquiry. Please verify your details.");
      }

      setSubmittedLeadId(data.leadId || "confirmed");
      toast({
        title: "Hyderabad pilot inquiry received",
        description: "We will follow up on WhatsApp or phone to help set up your BOQ or contractor profile.",
      });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Submission failed";
      setFormError(message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#F8FAFC] dark:bg-[#0F172A] text-slate-900 dark:text-slate-100 font-['DM_Sans',sans-serif]">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: faqJsonLd }}
      />

      {/* Top Navigation Bar — strict 3-zone contract */}
      <header className="sticky top-0 z-40 border-b border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-slate-900/95 backdrop-blur">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-8">
          <Link
            href="/"
            className="font-['Plus_Jakarta_Sans',sans-serif] text-lg font-bold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap shrink-0"
          >
            OmniBid India
          </Link>

          <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600 dark:text-slate-300">
            <a href="#how-it-works" className="hover:text-slate-900 dark:hover:text-white transition-colors whitespace-nowrap shrink-0">
              How It Works
            </a>
            <a href="#estimator" className="hover:text-slate-900 dark:hover:text-white transition-colors whitespace-nowrap shrink-0">
              BOQ Estimator
            </a>
            <a href="#open-boqs" className="hover:text-slate-900 dark:hover:text-white transition-colors whitespace-nowrap shrink-0">
              Open BOQs
            </a>
            <a href="#join-pilot" className="hover:text-slate-900 dark:hover:text-white transition-colors whitespace-nowrap shrink-0">
              Join Pilot
            </a>
          </nav>

          <div className="flex items-center gap-3 shrink-0">
            <ThemeToggle />
            <Button
              type="button"
              onClick={() => setLocation("/register?utm_source=hyd_landing&utm_campaign=hyd_civil_pilot")}
              className="bg-[#1E40AF] hover:bg-blue-900 text-white text-xs sm:text-sm font-semibold px-4 py-2 whitespace-nowrap shrink-0"
            >
              Post a Civil BOQ
            </Button>
          </div>
        </div>
      </header>

      {/* Hero Section */}
      <section className="border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-12 lg:py-16">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-stretch">
            <div className="lg:col-span-6 flex flex-col justify-between space-y-6">
              <div className="space-y-4">
                <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                  Hyderabad &amp; Telangana Metro · Civil Works &amp; Construction Contracting Pilot · Free Onboarding
                </p>

                <h1
                  className="font-['Plus_Jakarta_Sans',sans-serif] font-bold tracking-tight text-slate-900 dark:text-slate-50 leading-[1.12] [text-wrap:balance]"
                  style={{ fontSize: "clamp(2.25rem, 3.8vw, 3.35rem)" }}
                >
                  Compare itemized Hyderabad civil contractor bids without WhatsApp chaos.
                </h1>

                <p className="text-base text-slate-600 dark:text-slate-300 leading-relaxed max-w-xl">
                  Built for independent plot owners, apartment RWAs, architects, and industrial shed owners across Greater Hyderabad. Post one structured BOQ, invite your trusted local contractors plus Hyderabad bidders, and compare every rate transparently.
                </p>
              </div>

              <div className="space-y-4">
                <div className="flex flex-wrap items-center gap-3">
                  <a
                    href="#join-pilot"
                    className="inline-flex items-center justify-center rounded-lg bg-[#1E40AF] hover:bg-blue-900 text-white font-semibold px-6 py-3 text-sm transition-colors whitespace-nowrap"
                  >
                    Submit Your Civil Scope
                    <ArrowRight className="h-4 w-4 ml-2" />
                  </a>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => setLocation("/requirements?category=construction")}
                    className="px-5 py-3 h-auto text-sm font-medium border-slate-300 dark:border-slate-700 whitespace-nowrap"
                  >
                    Browse Active RFQs
                  </Button>
                </div>

                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500 dark:text-slate-400 pt-1">
                  <span>Zero pilot fees for buyers &amp; contractors</span>
                  <span aria-hidden="true">·</span>
                  <span>Manual BOQ digitization included</span>
                  <span aria-hidden="true">·</span>
                  <span>Bring your own known contractors</span>
                </div>
              </div>
            </div>

            <div className="lg:col-span-6">
              <div className="relative h-full min-h-[280px] sm:min-h-[340px] rounded-xl overflow-hidden border border-slate-200 dark:border-slate-800 bg-slate-100 dark:bg-slate-800">
                {!heroImgFailed ? (
                  <img
                    src="/images/hero_hyderabad_civil_works_1795729429174.jpg"
                    alt="Commercial reinforced concrete civil construction site in Hyderabad at golden hour"
                    referrerPolicy="no-referrer"
                    onError={() => setHeroImgFailed(true)}
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <div className="w-full h-full flex flex-col items-center justify-center p-8 text-center bg-gradient-to-br from-slate-800 to-slate-950 text-slate-200">
                    <Building2 className="h-12 w-12 text-amber-400 mb-3" />
                    <p className="font-['Plus_Jakarta_Sans',sans-serif] font-semibold text-lg">
                      Hyderabad &amp; Telangana Civil Works Pilot
                    </p>
                    <p className="text-xs text-slate-400 mt-1 max-w-sm">
                      RCC · Masonry · Waterproofing · Industrial Flooring · Compound Walls
                    </p>
                  </div>
                )}
                <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-slate-950/85 via-slate-950/45 to-transparent p-5 text-white">
                  <p className="text-xs text-slate-200">
                    Active pilot corridors: Gachibowli · Miyapur · Kokapet · Patancheru · Jeedimetla · Uppal · Shamshabad
                  </p>
                </div>
              </div>
            </div>
          </div>

          {/* Grounded 4-column Pilot Commitments Strip (below hero split) */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6 mt-10 pt-8 border-t border-slate-200 dark:border-slate-800">
            <div>
              <p className="font-mono tabular-nums text-lg font-semibold text-slate-900 dark:text-slate-100">
                ₹0 Pilot Cost
              </p>
              <p className="text-xs text-slate-600 dark:text-slate-400 mt-1">
                No lead-unlock charges or listing fees during the Hyderabad pilot.
              </p>
            </div>
            <div>
              <p className="font-mono tabular-nums text-lg font-semibold text-slate-900 dark:text-slate-100">
                48–72 Hours
              </p>
              <p className="text-xs text-slate-600 dark:text-slate-400 mt-1">
                Target bidding window for structured civil BOQs with anti-sniping rules.
              </p>
            </div>
            <div>
              <p className="font-mono tabular-nums text-lg font-semibold text-slate-900 dark:text-slate-100">
                Line-by-Line BOQ
              </p>
              <p className="text-xs text-slate-600 dark:text-slate-400 mt-1">
                Every contractor quotes on identical units (sq.ft., cu.m., MT) for fair comparison.
              </p>
            </div>
            <div>
              <p className="font-mono tabular-nums text-lg font-semibold text-slate-900 dark:text-slate-100">
                Direct Award
              </p>
              <p className="text-xs text-slate-600 dark:text-slate-400 mt-1">
                You verify contractor references, site visits, and payment terms directly.
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* 01–03 Mechanism Section */}
      <section id="how-it-works" className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-14">
        <div className="max-w-2xl mb-10">
          <p className="text-xs font-medium text-[#1E40AF] dark:text-blue-400 mb-2">
            Transparent Procurement Workflow
          </p>
          <h2 className="font-['Plus_Jakarta_Sans',sans-serif] text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-slate-50 [text-wrap:balance]">
            Built around how Hyderabad civil contracts actually get awarded
          </h2>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 flex flex-col justify-between">
            <div>
              <p className="font-mono text-xs text-slate-500 dark:text-slate-400 mb-2">01. Structured Scope</p>
              <h3 className="font-['Plus_Jakarta_Sans',sans-serif] text-lg font-semibold text-slate-900 dark:text-slate-100">
                Turn messy WhatsApp PDFs into one clean BOQ
              </h3>
              <p className="text-sm text-slate-600 dark:text-slate-300 mt-2 leading-relaxed">
                Send your architect Excel sheet, structural drawing summary, or RWA repair list. During the pilot, our founder team manually helps structure your line items, quantities, and minimum bid decrement so contractors quote apples-to-apples.
              </p>
            </div>
            <div className="mt-6 pt-4 border-t border-slate-100 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
              Covers RCC · Brickwork · Plastering · Waterproofing · Shed Flooring · Compound Walls
            </div>
          </div>

          <div className="lg:col-span-7 grid grid-cols-1 sm:grid-cols-2 gap-6">
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6">
              <p className="font-mono text-xs text-slate-500 dark:text-slate-400 mb-2">02. Open &amp; BYOC Bidding</p>
              <h3 className="font-['Plus_Jakarta_Sans',sans-serif] text-lg font-semibold text-slate-900 dark:text-slate-100">
                Bring your own contractors + local bidders
              </h3>
              <p className="text-sm text-slate-600 dark:text-slate-300 mt-2 leading-relaxed">
                Forward your requirement's 1-tap WhatsApp link to the 2 local contractors you already know, while registered Hyderabad contractors also submit sealed or reverse-auction quotes.
              </p>
            </div>

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6">
              <p className="font-mono text-xs text-slate-500 dark:text-slate-400 mb-2">03. Side-by-Side Award</p>
              <h3 className="font-['Plus_Jakarta_Sans',sans-serif] text-lg font-semibold text-slate-900 dark:text-slate-100">
                Compare total cost, timeline &amp; milestones
              </h3>
              <p className="text-sm text-slate-600 dark:text-slate-300 mt-2 leading-relaxed">
                Inspect every bid on one comparative matrix, review Telangana GST/TDS estimates with your CA, conduct a site visit with the shortlisted contractor, and award transparently.
              </p>
            </div>

            <div className="sm:col-span-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60 p-5 flex items-start gap-3">
              <ShieldCheck className="h-5 w-5 text-[#D97706] shrink-0 mt-0.5" />
              <div className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                <strong className="text-slate-900 dark:text-slate-100 font-semibold">Honest Pilot Notice:</strong>{" "}
                OmniBid India does not hold customer funds or claim regulated escrow services during this pilot. Payment milestones are tracked for documentation only; funds are settled directly between buyer and contractor per their written agreement.
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Illustrative Civil BOQ Comparison Estimator */}
      <section
        id="estimator"
        className="border-y border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 py-14"
      >
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
            <div className="lg:col-span-5 space-y-4">
              <div className="flex items-center gap-2 text-xs font-medium text-[#1E40AF] dark:text-blue-400">
                <Calculator className="h-4 w-4" />
                <span>Illustrative BOQ Planning Tool</span>
              </div>
              <h2 className="font-['Plus_Jakarta_Sans',sans-serif] text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-slate-50">
                Plan your civil bidding window &amp; quote spread
              </h2>
              <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                Explore how structured multi-bidder BOQ auctions are typically sized for Hyderabad civil works. Adjust project type and estimated scope budget to preview recommended auction settings.
              </p>

              <div className="space-y-4 pt-2">
                <div>
                  <Label className="text-xs font-medium text-slate-700 dark:text-slate-300">
                    Civil Works Category
                  </Label>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 mt-2">
                    {(
                      [
                        { id: "residential_rcc", label: "Residential RCC & Masonry" },
                        { id: "waterproofing_repair", label: "RWA Waterproofing & Repair" },
                        { id: "industrial_shed_civil", label: "Industrial Shed & Flooring" },
                        { id: "compound_wall_earthwork", label: "Compound Wall & Grading" },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setProjectType(opt.id)}
                        className={`text-left px-3.5 py-2.5 rounded-lg border text-xs font-medium transition-colors ${
                          projectType === opt.id
                            ? "border-[#1E40AF] bg-blue-50/70 dark:bg-blue-950/40 text-[#1E40AF] dark:text-blue-300"
                            : "border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/60"
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <div className="flex items-center justify-between">
                    <Label htmlFor="budget-slider" className="text-xs font-medium text-slate-700 dark:text-slate-300">
                      Estimated Reference Budget (INR)
                    </Label>
                    <span className="font-mono tabular-nums text-sm font-semibold text-slate-900 dark:text-slate-100">
                      ₹{estimate.referenceBudgetInr.toLocaleString("en-IN")}
                    </span>
                  </div>
                  <input
                    id="budget-slider"
                    type="range"
                    min={100000}
                    max={15000000}
                    step={50000}
                    value={budgetInr}
                    onChange={(e) => setBudgetInr(Number(e.target.value))}
                    className="w-full mt-2 accent-[#1E40AF] cursor-pointer"
                  />
                  <div className="flex justify-between text-[11px] font-mono tabular-nums text-slate-500 mt-1">
                    <span>₹1,00,000</span>
                    <span>₹50,00,000</span>
                    <span>₹1,50,00,000</span>
                  </div>
                </div>
              </div>
            </div>

            <div className="lg:col-span-7 rounded-xl border border-slate-200 dark:border-slate-800 bg-[#F8FAFC] dark:bg-slate-950 p-6 space-y-6">
              <div className="flex flex-wrap items-center justify-between gap-2 pb-4 border-b border-slate-200 dark:border-slate-800">
                <div>
                  <p className="text-xs text-slate-500 dark:text-slate-400">Selected Scope</p>
                  <p className="font-['Plus_Jakarta_Sans',sans-serif] font-semibold text-base text-slate-900 dark:text-slate-100">
                    {estimate.projectLabel}
                  </p>
                </div>
                <span className="text-xs text-slate-500 dark:text-slate-400">
                  Illustrative scenario only · Not a savings guarantee
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Illustrative Unstructured Quote Ceiling
                  </p>
                  <p className="font-mono tabular-nums text-xl font-bold text-slate-900 dark:text-slate-100 mt-1">
                    ₹{estimate.typicalUnstructuredHighInr.toLocaleString("en-IN")}
                  </p>
                </div>

                <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Illustrative Competitive Range
                  </p>
                  <p className="font-mono tabular-nums text-lg font-bold text-[#1E40AF] dark:text-blue-400 mt-1">
                    ₹{estimate.illustrativeCompetitiveLowInr.toLocaleString("en-IN")} – ₹
                    {estimate.illustrativeCompetitiveHighInr.toLocaleString("en-IN")}
                  </p>
                </div>

                <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Recommended Pilot Setup
                  </p>
                  <p className="font-mono tabular-nums text-lg font-bold text-slate-900 dark:text-slate-100 mt-1">
                    {estimate.recommendedBidderCount} Bidders · {estimate.suggestedBidWindowHours}h
                  </p>
                </div>
              </div>

              <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                Disclaimer: Actual contractor bids depend strictly on site soil/access conditions, steel and cement brand specifications, GST applicability, and local labor rates in your Hyderabad locality. OmniBid makes no guarantee of price reduction.
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* Live Hyderabad Open Civil BOQs */}
      <section id="open-boqs" className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-14">
        <div className="flex flex-wrap items-end justify-between gap-4 mb-8">
          <div>
            <p className="text-xs font-medium text-[#1E40AF] dark:text-blue-400 mb-1">
              Live Procurement Feed
            </p>
            <h2 className="font-['Plus_Jakarta_Sans',sans-serif] text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-50">
              Open Hyderabad &amp; civil works requirements
            </h2>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setLocation("/requirements")}
            className="whitespace-nowrap"
          >
            View All Requirements
          </Button>
        </div>

        {reqsLoading ? (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
            {[0, 1, 2].map((i) => (
              <div
                key={i}
                className="h-44 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 animate-pulse"
              />
            ))}
          </div>
        ) : openReqs.length === 0 ? (
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 text-center">
            <ClipboardList className="h-8 w-8 text-slate-400 mx-auto mb-3" />
            <h3 className="font-['Plus_Jakarta_Sans',sans-serif] text-base font-semibold text-slate-900 dark:text-slate-100">
              No live Hyderabad civil BOQs posted yet today
            </h3>
            <p className="text-sm text-slate-600 dark:text-slate-400 mt-1 max-w-md mx-auto">
              Be one of the first 5 Hyderabad pilot buyers—submit your scope below and we will help structure your BOQ manually at zero cost.
            </p>
            <a
              href="#join-pilot"
              className="inline-flex items-center justify-center mt-4 rounded-lg bg-[#1E40AF] hover:bg-blue-900 text-white text-xs font-semibold px-4 py-2.5"
            >
              Submit First Pilot BOQ
            </a>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
            {openReqs.slice(0, 6).map((item) => (
              <div
                key={item.id}
                className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 flex flex-col justify-between gap-4"
              >
                <div className="space-y-2">
                  <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                    <MapPin className="h-3.5 w-3.5 shrink-0" />
                    <span>{item.city || "Hyderabad"}, {item.state || "Telangana"}</span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums">{item.bidCount ?? 0} bids</span>
                  </div>

                  <Link
                    href={`/requirements/${item.id}`}
                    className="block font-['Plus_Jakarta_Sans',sans-serif] font-semibold text-base text-slate-900 dark:text-slate-100 hover:text-[#1E40AF] dark:hover:text-blue-400 transition-colors line-clamp-2"
                  >
                    {item.title}
                  </Link>

                  {typeof item.maxBudget === "number" && item.maxBudget > 0 && (
                    <p className="text-xs text-slate-600 dark:text-slate-400">
                      Ceiling:{" "}
                      <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">
                        ₹{Math.round(item.maxBudget).toLocaleString("en-IN")}
                      </span>
                    </p>
                  )}
                </div>

                <div className="flex items-center justify-between gap-2 pt-3 border-t border-slate-100 dark:border-slate-800">
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => setLocation(`/requirements/${item.id}`)}
                    className="px-2 text-xs font-semibold text-[#1E40AF] dark:text-blue-400"
                  >
                    Inspect BOQ
                    <ArrowRight className="h-3.5 w-3.5 ml-1" />
                  </Button>
                  <RfqShareKit
                    requirementId={item.id}
                    title={item.title}
                    city={item.city}
                    categoryName={item.categoryName}
                    maxBudgetInr={item.maxBudget}
                    deadlineIso={item.deadline}
                    triggerLabel="Share"
                    triggerVariant="outline"
                    triggerSize="sm"
                  />
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Pilot Lead & RFQ Capture Section */}
      <section
        id="join-pilot"
        className="border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 py-14"
      >
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-start">
            <div className="lg:col-span-5 space-y-5">
              <p className="text-xs font-medium text-[#1E40AF] dark:text-blue-400">
                Manually Supported Hyderabad Pilot
              </p>
              <h2 className="font-['Plus_Jakarta_Sans',sans-serif] text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-slate-50 [text-wrap:balance]">
                Join as a pilot buyer, civil contractor, architect, or material dealer
              </h2>
              <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                Leave your Hyderabad locality and scope below. Every entry goes directly to our founder outreach desk for personal verification and onboarding—zero automated spam.
              </p>

              <div className="space-y-3 pt-2 text-sm text-slate-700 dark:text-slate-300">
                <div className="flex items-start gap-2.5">
                  <HardHat className="h-4 w-4 text-[#1E40AF] dark:text-blue-400 shrink-0 mt-0.5" />
                  <span>
                    <strong className="font-semibold">Civil Contractors:</strong> Receive structured local BOQs in your preferred Hyderabad zones at ₹0 bidding cost.
                  </span>
                </div>
                <div className="flex items-start gap-2.5">
                  <Gavel className="h-4 w-4 text-[#1E40AF] dark:text-blue-400 shrink-0 mt-0.5" />
                  <span>
                    <strong className="font-semibold">Plot Owners &amp; RWAs:</strong> Get free manual BOQ digitization and invite 3–5 competing contractors.
                  </span>
                </div>
                <div className="flex items-start gap-2.5">
                  <Users className="h-4 w-4 text-[#1E40AF] dark:text-blue-400 shrink-0 mt-0.5" />
                  <span>
                    <strong className="font-semibold">Architects &amp; PMCs:</strong> Eliminate hours of normalizing inconsistent contractor quotes from WhatsApp.
                  </span>
                </div>
              </div>
            </div>

            <div className="lg:col-span-7">
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-[#F8FAFC] dark:bg-slate-950 p-6 sm:p-8">
                {submittedLeadId ? (
                  <div className="py-6 text-center space-y-4">
                    <CheckCircle2 className="h-10 w-10 text-emerald-600 mx-auto" />
                    <h3 className="font-['Plus_Jakarta_Sans',sans-serif] text-xl font-bold text-slate-900 dark:text-slate-100">
                      Inquiry Recorded for Hyderabad Pilot
                    </h3>
                    <p className="text-sm text-slate-600 dark:text-slate-300 max-w-md mx-auto">
                      Reference ID <span className="font-mono font-semibold">{submittedLeadId}</span>. You can also create your free account immediately to start posting or viewing civil requirements.
                    </p>
                    <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
                      <Button
                        type="button"
                        onClick={() =>
                          setLocation("/register?utm_source=hyd_landing_form&utm_campaign=hyd_civil_pilot")
                        }
                        className="bg-[#1E40AF] hover:bg-blue-900 text-white"
                      >
                        Create Free Account Now
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => {
                          setSubmittedLeadId(null);
                          setName("");
                          setOrganization("");
                          setPhone("");
                          setEmail("");
                          setProjectScope("");
                          setEstimatedValue("");
                        }}
                      >
                        Submit Another Inquiry
                      </Button>
                    </div>
                  </div>
                ) : (
                  <form onSubmit={handleLeadSubmit} className="space-y-4" noValidate>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div className="space-y-1.5">
                        <Label htmlFor="lead-name">Full Name *</Label>
                        <Input
                          id="lead-name"
                          value={name}
                          onChange={(e) => setName(e.target.value)}
                          placeholder="e.g. Srinivas Rao"
                          required
                        />
                      </div>
                      <div className="space-y-1.5">
                        <Label htmlFor="lead-org">Company / RWA / Firm (Optional)</Label>
                        <Input
                          id="lead-org"
                          value={organization}
                          onChange={(e) => setOrganization(e.target.value)}
                          placeholder="e.g. Deccan Infra Works"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div className="space-y-1.5">
                        <Label htmlFor="lead-role">Your Role *</Label>
                        <select
                          id="lead-role"
                          value={role}
                          onChange={(e) => setRole(e.target.value as LeadRole)}
                          className="w-full h-10 rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-3 text-sm"
                        >
                          <option value="buyer">Buyer / Plot Owner / RWA / Factory</option>
                          <option value="contractor">Civil Works Contractor</option>
                          <option value="architect_pmc">Architect / Structural Engineer / PMC</option>
                          <option value="material_dealer">Cement / Steel / RMC Dealer</option>
                        </select>
                      </div>

                      <div className="space-y-1.5">
                        <Label htmlFor="lead-zone">Hyderabad / Telangana Zone *</Label>
                        <select
                          id="lead-zone"
                          value={zone}
                          onChange={(e) => setZone(e.target.value)}
                          className="w-full h-10 rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-3 text-sm"
                        >
                          {HYDERABAD_ZONES.map((z) => (
                            <option key={z} value={z}>
                              {z}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div className="space-y-1.5">
                        <Label htmlFor="lead-phone">WhatsApp / Mobile Number *</Label>
                        <Input
                          id="lead-phone"
                          type="tel"
                          value={phone}
                          onChange={(e) => setPhone(e.target.value)}
                          placeholder="10-digit Indian mobile"
                          required
                        />
                      </div>
                      <div className="space-y-1.5">
                        <Label htmlFor="lead-email">Email (Optional)</Label>
                        <Input
                          id="lead-email"
                          type="email"
                          value={email}
                          onChange={(e) => setEmail(e.target.value)}
                          placeholder="name@company.in"
                        />
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <Label htmlFor="lead-est">Estimated Project Value in INR (Optional)</Label>
                      <Input
                        id="lead-est"
                        type="number"
                        min={0}
                        value={estimatedValue}
                        onChange={(e) => setEstimatedValue(e.target.value)}
                        placeholder="e.g. 1200000"
                      />
                    </div>

                    <div className="space-y-1.5">
                      <Label htmlFor="lead-scope">Civil Scope or Trade Specialty *</Label>
                      <Textarea
                        id="lead-scope"
                        rows={3}
                        value={projectScope}
                        onChange={(e) => setProjectScope(e.target.value)}
                        placeholder="e.g. G+2 RCC & brickwork in Miyapur (2,400 sq.ft.) or GST civil contractor handling waterproofing & industrial flooring"
                        required
                      />
                    </div>

                    {formError && (
                      <p className="text-xs font-medium text-red-600 dark:text-red-400">
                        {formError}
                      </p>
                    )}

                    <Button
                      type="submit"
                      disabled={submitting}
                      className="w-full bg-[#1E40AF] hover:bg-blue-900 text-white font-semibold py-2.5"
                    >
                      {submitting ? "Saving Inquiry..." : "Join Hyderabad Civil Works Pilot"}
                    </Button>
                  </form>
                )}
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Grounded FAQ Section */}
      <section className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-14">
        <h2 className="font-['Plus_Jakarta_Sans',sans-serif] text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-50 mb-6">
          Frequently asked questions about the Hyderabad pilot
        </h2>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          {FAQ_ITEMS.map((item) => (
            <div
              key={item.q}
              className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5"
            >
              <h3 className="font-['Plus_Jakarta_Sans',sans-serif] text-sm font-semibold text-slate-900 dark:text-slate-100">
                {item.q}
              </h3>
              <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-300 mt-2 leading-relaxed">
                {item.a}
              </p>
            </div>
          ))}
        </div>
      </section>

      {/* Quiet Footer */}
      <footer className="border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 text-xs text-slate-500 dark:text-slate-400">
          <div>
            <span className="font-['Plus_Jakarta_Sans',sans-serif] font-semibold text-slate-900 dark:text-slate-100">
              OmniBid India
            </span>
            <span className="mx-2">·</span>
            <span>Hyderabad &amp; Telangana Civil Works Pilot</span>
          </div>
          <div className="flex flex-wrap items-center gap-4">
            <Link href="/requirements" className="hover:text-slate-900 dark:hover:text-slate-200">
              Browse Auctions
            </Link>
            <Link href="/compliance" className="hover:text-slate-900 dark:hover:text-slate-200">
              State &amp; Tax Rules
            </Link>
            <Link href="/referral" className="hover:text-slate-900 dark:hover:text-slate-200">
              Pilot Referrals
            </Link>
            <Link href="/growth" className="hover:text-slate-900 dark:hover:text-slate-200">
              Founder Growth Hub
            </Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
