import { useState } from "react";
import { useLocation } from "wouter";
import { RequirementCard } from "@/components/requirement-card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { RequirementsListSkeleton } from "@/components/loading-skeletons";
import { useListCategories, useListRequirements } from "@omnibid/api-client-react";
import { getCategoryIcon } from "@/lib/category-icons";
import { useAuth } from "@/lib/auth";
import {
  ArrowDownRight,
  ArrowRight,
  ChevronRight,
  Gavel,
  MapPin,
  Plus,
  Search,
  Shield,
  TrendingDown,
  Zap,
} from "lucide-react";
import { useI18n } from "@/lib/i18n";
import { ThemeToggle } from "@/components/theme-toggle";
import { ReverseAuctionFaq } from "@/components/reverse-auction-faq";

export default function Home() {
  const [, setLocation] = useLocation();
  const { user } = useAuth();
  const { t } = useI18n();
  const [search, setSearch] = useState("");

  const { data: categories } = useListCategories();
  const { data: feedData, isLoading: feedLoading } = useListRequirements({ limit: 8 });
  const categoryList = Array.isArray(categories) ? categories : [];
  const requirementsList = Array.isArray(feedData?.requirements) ? feedData.requirements : [];

  const heroFeaturedAuctions = [...requirementsList]
    .sort((a, b) => {
      const aHasDrop = a.lowestBid && a.lowestBid < a.maxBudget ? 1 : 0;
      const bHasDrop = b.lowestBid && b.lowestBid < b.maxBudget ? 1 : 0;
      if (aHasDrop !== bHasDrop) return bHasDrop - aHasDrop;
      return (b.bidCount ?? 0) - (a.bidCount ?? 0);
    })
    .slice(0, 3);

  const openAuctionCount = feedData?.total ?? requirementsList.length;

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    setLocation(`/requirements?search=${encodeURIComponent(search)}`);
  };

  return (
    <div className="min-h-screen bg-background">
      {/* Hero */}
      <div className="bg-gradient-to-br from-primary via-primary/95 to-primary/85 text-white">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-6 pb-10 md:pt-8 md:pb-14">
          {/* Top Navigation Bar */}
          <div className="flex items-center justify-between gap-4 mb-8 md:mb-10">
            <button
              type="button"
              onClick={() => setLocation("/")}
              className="flex items-center gap-2.5 text-left focus:outline-none"
            >
              <Gavel className="h-7 w-7 text-amber-300 shrink-0" />
              <span className="text-xl sm:text-2xl font-bold tracking-tight">OmniBid India</span>
            </button>

            <div className="flex items-center gap-2 sm:gap-3">
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setLocation("/hyderabad-civil-works")}
                className="hidden sm:inline-flex text-amber-200 hover:text-white hover:bg-white/10 font-medium whitespace-nowrap"
                data-testid="button-home-hyderabad-pilot"
              >
                Hyderabad Pilot
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setLocation("/requirements")}
                className="hidden sm:inline-flex text-white/90 hover:text-white hover:bg-white/10 font-medium whitespace-nowrap"
              >
                Browse Auctions
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setLocation("/compliance")}
                className="hidden md:inline-flex text-white/90 hover:text-white hover:bg-white/10 font-medium whitespace-nowrap"
                data-testid="button-home-tax-rules"
              >
                State &amp; Tax Rules
              </Button>
              {user ? (
                <>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() =>
                      setLocation(
                        user.role === "provider" ||
                          user.role === "solo_provider" ||
                          user.role === "agency_provider"
                          ? "/dashboard/provider"
                          : "/dashboard/buyer"
                      )
                    }
                    className="text-white/90 hover:text-white hover:bg-white/10 font-medium"
                  >
                    Dashboard
                  </Button>
                  <Button
                    size="sm"
                    onClick={() => setLocation("/requirements/new")}
                    className="bg-amber-400 hover:bg-amber-300 text-slate-950 font-semibold shadow-sm whitespace-nowrap"
                  >
                    <Plus className="h-3.5 w-3.5 mr-1" />
                    Post Requirement
                  </Button>
                </>
              ) : (
                <>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setLocation("/login")}
                    className="text-white/90 hover:text-white hover:bg-white/10 font-medium"
                  >
                    Sign In
                  </Button>
                  <Button
                    size="sm"
                    onClick={() => setLocation("/register")}
                    className="bg-amber-400 hover:bg-amber-300 text-slate-950 font-semibold shadow-sm whitespace-nowrap"
                  >
                    Get Started
                  </Button>
                </>
              )}
              <ThemeToggle className="text-white hover:bg-white/15 hover:text-white" />
            </div>
          </div>

          {/* Two-Column Hero Content */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-10 items-center">
            {/* Left Column: Value Proposition, Search & Actions */}
            <div className="lg:col-span-7">
              <p className="text-xs font-medium uppercase tracking-widest text-amber-300/95 mb-3">
                Bharat B2B Reverse-Auction Marketplace
              </p>
              <h1 className="text-3xl sm:text-4xl lg:text-5xl font-bold leading-[1.1] tracking-tight mb-4">
                Post your problem.
                <br />
                <span className="text-amber-300">Watch prices drop.</span>
              </h1>
              <p className="text-white/85 text-base md:text-lg mb-6 max-w-xl leading-relaxed">
                {t("tagline")} — compare competitive quotes from providers in a transparent downward bidding workflow.
              </p>

              <form onSubmit={handleSearch} className="flex gap-2 max-w-xl">
                <div className="relative flex-1">
                  <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-white/60" />
                  <Input
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="What do you need help with? (e.g. Civil Works, Steel Beams, IT Services)"
                    className="pl-10 h-11 bg-white/12 border-white/25 text-white placeholder:text-white/65 focus-visible:ring-white/40"
                    data-testid="input-search"
                  />
                </div>
                <Button
                  type="submit"
                  variant="secondary"
                  className="h-11 px-5 font-semibold shadow-md shrink-0"
                  data-testid="button-search"
                >
                  Search
                </Button>
              </form>

              <div className="flex flex-wrap items-center gap-3 mt-5">
                <Button
                  type="button"
                  onClick={() => setLocation(user ? "/requirements/new" : "/register")}
                  className="bg-white text-primary hover:bg-white/90 font-semibold shadow-sm"
                  data-testid="button-hero-post-requirement"
                >
                  Post a Requirement
                  <ArrowRight className="h-4 w-4 ml-1.5" />
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setLocation("/requirements")}
                  className="border-white/30 bg-white/5 text-white hover:bg-white/15 hover:text-white"
                  data-testid="button-hero-browse-auctions"
                >
                  Explore Live Auctions
                </Button>
              </div>
            </div>

            {/* Right Column: Live Reverse Auction Board (Real Data) */}
            <div className="lg:col-span-5">
              <div
                className="rounded-2xl border border-white/15 bg-slate-950/30 backdrop-blur-md p-4 sm:p-5 shadow-xl shadow-slate-950/15"
                data-testid="hero-live-auctions-panel"
              >
                <div className="flex items-center justify-between gap-2 pb-3 mb-3 border-b border-white/15">
                  <div>
                    <h2 className="text-sm font-semibold text-white tracking-tight">
                      Live Reverse Auction Board
                    </h2>
                    <p className="text-xs text-white/70 tabular-nums mt-0.5">
                      {feedLoading
                        ? "Loading active requirements..."
                        : `${openAuctionCount} ${openAuctionCount === 1 ? "active requirement" : "active requirements"} · Real-time quotes`}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setLocation("/requirements")}
                    className="text-xs font-medium text-amber-300 hover:text-amber-200 inline-flex items-center gap-0.5 shrink-0"
                  >
                    All
                    <ChevronRight className="h-3.5 w-3.5" />
                  </button>
                </div>

                {feedLoading ? (
                  <div className="space-y-2.5">
                    {[1, 2, 3].map((i) => (
                      <div
                        key={i}
                        className="rounded-xl border border-white/10 bg-white/5 p-3 animate-pulse space-y-2"
                      >
                        <div className="h-3.5 w-3/4 rounded bg-white/15" />
                        <div className="flex items-center justify-between">
                          <div className="h-3 w-1/3 rounded bg-white/10" />
                          <div className="h-3.5 w-20 rounded bg-white/15" />
                        </div>
                      </div>
                    ))}
                  </div>
                ) : heroFeaturedAuctions.length > 0 ? (
                  <div className="space-y-2.5">
                    {heroFeaturedAuctions.map((req) => {
                      const hasLowest =
                        typeof req.lowestBid === "number" && req.lowestBid > 0;
                      const dropPct =
                        hasLowest && req.maxBudget > 0 && req.lowestBid! < req.maxBudget
                          ? ((req.maxBudget - req.lowestBid!) / req.maxBudget) * 100
                          : 0;
                      const barWidthPct =
                        hasLowest && req.maxBudget > 0
                          ? Math.max(12, Math.min(100, (req.lowestBid! / req.maxBudget) * 100))
                          : 100;

                      return (
                        <button
                          key={req.id}
                          type="button"
                          onClick={() => setLocation(`/requirements/${req.id}`)}
                          className="w-full text-left rounded-xl border border-white/12 bg-white/[0.06] hover:bg-white/[0.12] hover:border-white/25 transition-all p-3 group"
                        >
                          <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0 flex-1">
                              <p className="text-sm font-medium text-white truncate group-hover:text-amber-200 transition-colors">
                                {req.title}
                              </p>
                              <div className="flex items-center gap-2 text-[11px] text-white/70 mt-1 tabular-nums">
                                <span className="inline-flex items-center gap-0.5 truncate">
                                  <MapPin className="h-3 w-3 shrink-0 text-white/55" />
                                  {req.city}
                                </span>
                                <span>·</span>
                                <span>
                                  {req.bidCount} {req.bidCount === 1 ? "bid" : "bids"}
                                </span>
                              </div>
                            </div>

                            <div className="text-right shrink-0 tabular-nums">
                              {hasLowest ? (
                                <>
                                  <div className="text-sm font-bold text-emerald-300">
                                    ₹{req.lowestBid!.toLocaleString("en-IN")}
                                  </div>
                                  <div className="text-[11px] text-white/60 flex items-center justify-end gap-1">
                                    <span className="line-through">
                                      ₹{req.maxBudget.toLocaleString("en-IN")}
                                    </span>
                                    {dropPct > 0 && (
                                      <span className="text-emerald-300 font-semibold inline-flex items-center">
                                        <ArrowDownRight className="h-3 w-3" />
                                        {dropPct.toFixed(0)}%
                                      </span>
                                    )}
                                  </div>
                                </>
                              ) : (
                                <>
                                  <div className="text-sm font-semibold text-white">
                                    ₹{req.maxBudget.toLocaleString("en-IN")}
                                  </div>
                                  <div className="text-[11px] text-amber-200/85">
                                    Max budget
                                  </div>
                                </>
                              )}
                            </div>
                          </div>

                          {/* Downward bid ratio bar */}
                          <div className="mt-2.5 h-1.5 w-full rounded-full bg-white/10 overflow-hidden">
                            <div
                              className={`h-full rounded-full transition-all ${
                                dropPct > 0 ? "bg-emerald-400" : "bg-amber-300/70"
                              }`}
                              style={{ width: `${barWidthPct}%` }}
                            />
                          </div>
                        </button>
                      );
                    })}
                  </div>
                ) : (
                  <div className="rounded-xl border border-white/10 bg-white/5 p-4 space-y-3">
                    <p className="text-xs font-medium text-white/90">
                      How downward bidding works:
                    </p>
                    <ol className="space-y-2 text-xs text-white/75">
                      <li className="flex items-start gap-2">
                        <span className="font-mono text-amber-300 font-semibold">01.</span>
                        <span>Set your scope, location, and ceiling budget.</span>
                      </li>
                      <li className="flex items-start gap-2">
                        <span className="font-mono text-amber-300 font-semibold">02.</span>
                        <span>Competing providers submit lower quotes before the deadline.</span>
                      </li>
                      <li className="flex items-start gap-2">
                        <span className="font-mono text-amber-300 font-semibold">03.</span>
                        <span>Compare L1 bids, ratings, and timelines, then award the job.</span>
                      </li>
                    </ol>
                    <Button
                      size="sm"
                      onClick={() => setLocation(user ? "/requirements/new" : "/register")}
                      className="w-full bg-amber-400 hover:bg-amber-300 text-slate-950 font-semibold"
                    >
                      Post the First Requirement
                    </Button>
                  </div>
                )}

                <div className="mt-3 pt-3 border-t border-white/15 flex items-center justify-between gap-2 text-[11px] text-white/75">
                  <span>Click any auction to inspect its live bid trend</span>
                  <button
                    type="button"
                    onClick={() => setLocation(user ? "/requirements/new" : "/register")}
                    className="font-semibold text-white hover:text-amber-300 transition-colors whitespace-nowrap"
                  >
                    + Post yours
                  </button>
                </div>
              </div>
            </div>
          </div>

          {/* Bottom Trust & Workflow Strip */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mt-8 pt-6 border-t border-white/15 text-xs text-white/90">
            <div className="flex items-center gap-2">
              <TrendingDown className="h-4 w-4 text-emerald-300 shrink-0" />
              <span>Prices fall as providers compete</span>
            </div>
            <div className="flex items-center gap-2">
              <Shield className="h-4 w-4 text-amber-300 shrink-0" />
              <span>Milestone payment workflow</span>
            </div>
            <div className="flex items-center gap-2">
              <Zap className="h-4 w-4 text-cyan-300 shrink-0" />
              <span>Live Reverse Auction Ticker</span>
            </div>
            <div className="flex items-center gap-2">
              <Shield className="h-4 w-4 text-purple-300 shrink-0" />
              <span>Structured quote comparison</span>
            </div>
          </div>
        </div>
      </div>

      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        {/* Categories */}
        <section className="mb-10">
          <h2 className="text-lg font-bold mb-4">Browse by Category</h2>
          <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-7 gap-3">
            {categoryList.map((cat) => {
              const Icon = getCategoryIcon(cat.iconName);
              return (
                <button
                  key={cat.id}
                  onClick={() => setLocation(`/requirements?categoryId=${cat.id}`)}
                  className="flex flex-col items-center gap-2 p-3 rounded-xl border border-border bg-card hover:border-primary/40 hover:bg-primary/5 transition-all group"
                  data-testid={`button-category-${cat.slug}`}
                >
                  <div className="w-10 h-10 rounded-lg bg-primary/10 flex items-center justify-center group-hover:bg-primary/20 transition-colors">
                    <Icon className="h-5 w-5 text-primary" />
                  </div>
                  <span className="text-xs font-medium text-center leading-tight">{cat.name}</span>
                </button>
              );
            })}
          </div>
        </section>

        {/* Live Feed */}
        <section className="mb-8">
          <div className="flex items-center justify-between mb-4">
            <div className="flex items-center gap-2">
              <h2 className="text-lg font-bold">Live Requirements</h2>
              <Badge variant="secondary" className="text-xs">
                <span className="w-1.5 h-1.5 rounded-full bg-green-500 inline-block mr-1 animate-pulse" />
                Live
              </Badge>
            </div>
            <Button variant="ghost" size="sm" onClick={() => setLocation("/requirements")} data-testid="button-view-all">
              View all <ChevronRight className="h-3.5 w-3.5 ml-1" />
            </Button>
          </div>

          {feedLoading ? (
            <RequirementsListSkeleton count={6} columns={2} />
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {requirementsList.map((req) => (
                <RequirementCard key={req.id} requirement={req} />
              ))}
            </div>
          )}

          {!feedLoading && requirementsList.length === 0 && (
            <div className="text-center py-12 text-muted-foreground">
              <Gavel className="h-10 w-10 mx-auto mb-3 opacity-30" />
              <p className="font-medium">No open requirements yet</p>
              <p className="text-sm mt-1">Be the first to post a problem</p>
              <Button className="mt-4" onClick={() => setLocation(user ? "/requirements/new" : "/register")} data-testid="button-post-first">
                Post a Problem
              </Button>
            </div>
          )}
        </section>

        {/* How it works */}
        <section className="rounded-2xl bg-card border border-border p-6 md:p-8">
          <h2 className="text-lg font-bold mb-6 text-center">How OmniBid Works</h2>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            {[
              { step: "1", title: "Post Your Problem", desc: "Describe what you need with your budget and deadline. Takes 2 minutes." },
              { step: "2", title: "Providers Compete", desc: "Verified service providers bid to win your project. Prices go DOWN as they compete." },
              { step: "3", title: "Pick the Best Bid", desc: "Choose by price, rating, or speed. Accept the winner and get connected instantly." },
            ].map((item) => (
              <div key={item.step} className="flex flex-col items-center text-center">
                <div className="w-10 h-10 rounded-full bg-primary text-white font-bold text-lg flex items-center justify-center mb-3">
                  {item.step}
                </div>
                <h3 className="font-semibold mb-1">{item.title}</h3>
                <p className="text-sm text-muted-foreground">{item.desc}</p>
              </div>
            ))}
          </div>
          {!user && (
            <div className="flex justify-center mt-6">
              <Button onClick={() => setLocation("/register")} className="font-semibold" data-testid="button-get-started">
                Get Started Free <ArrowRight className="h-4 w-4 ml-1" />
              </Button>
            </div>
          )}
        </section>

        <ReverseAuctionFaq />
      </div>
    </div>
  );
}
