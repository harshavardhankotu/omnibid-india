import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import Layout from "@/components/layout";
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Slider } from "@/components/ui/slider";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { RequirementsListSkeleton } from "@/components/loading-skeletons";
import { AlertCircle, ArrowRight, Briefcase, Clock, Filter, MapPin, Search, ShieldCheck } from "lucide-react";

interface RequirementItem {
  id: string;
  title: string;
  categoryName?: string;
  city?: string;
  state?: string;
  maxBudget?: number | string;
  budget?: number | string;
  deadlineHours?: number;
  status: string;
  bidCount?: number;
  bidsCount?: number;
  customData?: Record<string, any>;
  createdAt: string;
}

const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");

export default function MarketplacePage() {
  const [selectedSector, setSelectedSector] = useState<string>("all");
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [maxBudget, setMaxBudget] = useState<number>(2000000);

  const {
    data: requirements = [],
    isLoading,
    isError,
    refetch,
  } = useQuery<RequirementItem[]>({
    queryKey: ["marketplace-requirements"],
    queryFn: async () => {
      const token = typeof window !== "undefined" ? localStorage.getItem("omnibid_token") : null;
      const res = await fetch(`${BASE}/api/requirements?limit=50`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) {
        throw new Error(`Failed to load contracts (${res.status})`);
      }
      const json = await res.json();
      if (Array.isArray(json)) return json;
      return Array.isArray(json?.requirements) ? json.requirements : [];
    },
  });

  const filteredRequirements = requirements.filter((item) => {
    const categoryText = (item.categoryName || "").toLowerCase();
    const sectorMatch =
      selectedSector === "all" ||
      (selectedSector === "IT" && (categoryText.includes("it") || categoryText.includes("tech") || categoryText.includes("software"))) ||
      (selectedSector === "Construction" && (categoryText.includes("civil") || categoryText.includes("construct") || categoryText.includes("steel") || categoryText.includes("cement") || categoryText.includes("electric"))) ||
      (selectedSector === "Logistics" && (categoryText.includes("logis") || categoryText.includes("transport") || categoryText.includes("freight"))) ||
      (selectedSector === "Legal" && (categoryText.includes("legal") || categoryText.includes("consult")));
    const matchesSearch =
      !searchQuery.trim() ||
      item.title.toLowerCase().includes(searchQuery.toLowerCase()) ||
      categoryText.includes(searchQuery.toLowerCase()) ||
      (item.city || "").toLowerCase().includes(searchQuery.toLowerCase());
    const budgetNum = Number(item.maxBudget ?? item.budget ?? 0);
    const matchesBudget = !budgetNum || budgetNum <= maxBudget;
    return sectorMatch && matchesSearch && matchesBudget;
  });

  return (
    <Layout>
      <div className="container mx-auto px-4 py-8 max-w-7xl">
        {/* Header */}
        <div className="mb-8">
          <div className="flex flex-wrap items-center gap-2 mb-2">
            <Badge variant="outline" className="bg-primary/10 text-primary border-primary/20">
              India B2B Procurement Directory
            </Badge>
            <Badge variant="secondary" className="text-xs">
              Milestone-Linked BOQ &amp; Proof Tracking
            </Badge>
          </div>
          <h1 className="text-3xl font-extrabold tracking-tight text-foreground">
            B2B Contract &amp; Procurement Marketplace
          </h1>
          <p className="text-muted-foreground text-sm mt-1">
            Browse active buyer requirements across Civil Works, IT, Logistics, and Legal retainers.
          </p>
        </div>

        {/* Sector Tabs */}
        <Tabs defaultValue="all" value={selectedSector} onValueChange={setSelectedSector} className="mb-6">
          <TabsList className="grid grid-cols-5 w-full max-w-2xl bg-muted/80 p-1">
            <TabsTrigger value="all">All Sectors</TabsTrigger>
            <TabsTrigger value="Construction">Civil Works</TabsTrigger>
            <TabsTrigger value="IT">IT &amp; Tech</TabsTrigger>
            <TabsTrigger value="Logistics">Logistics</TabsTrigger>
            <TabsTrigger value="Legal">Legal</TabsTrigger>
          </TabsList>
        </Tabs>

        {/* Filters & Search Row */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-8 bg-card border rounded-xl p-4 shadow-sm">
          <div className="relative">
            <Search className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
            <Input
              aria-label="Search marketplace contracts"
              placeholder="Search by title, city, or package..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="pl-9"
            />
          </div>

          <div className="space-y-2">
            <div className="flex justify-between text-xs text-muted-foreground">
              <span className="flex items-center gap-1"><Filter className="h-3 w-3" /> Max Budget Filter:</span>
              <span className="font-semibold text-foreground">₹{maxBudget.toLocaleString("en-IN")}</span>
            </div>
            <Slider
              aria-label="Maximum budget filter"
              min={50000}
              max={5000000}
              step={50000}
              value={[maxBudget]}
              onValueChange={(val) => setMaxBudget(val[0])}
            />
          </div>

          <div className="flex items-center justify-end">
            <span className="text-xs text-muted-foreground">
              Showing <strong>{filteredRequirements.length}</strong> active contracts
            </span>
          </div>
        </div>

        {/* Requirements Grid */}
        {isLoading ? (
          <RequirementsListSkeleton count={6} columns={3} variant="detailed" className="gap-6" />
        ) : isError ? (
          <div className="text-center py-14 border rounded-xl bg-card space-y-3">
            <AlertCircle className="mx-auto h-10 w-10 text-destructive" />
            <h3 className="text-lg font-medium text-foreground">Unable to load marketplace contracts</h3>
            <p className="text-sm text-muted-foreground">Check your connection or database availability and try again.</p>
            <Button variant="outline" size="sm" onClick={() => refetch()}>
              Retry
            </Button>
          </div>
        ) : filteredRequirements.length === 0 ? (
          <div className="text-center py-16 border rounded-xl bg-card">
            <Briefcase className="mx-auto h-12 w-12 text-muted-foreground opacity-50 mb-3" />
            <h3 className="text-lg font-medium text-foreground">No matching contracts found</h3>
            <p className="text-sm text-muted-foreground mt-1">Try adjusting your sector filter or increasing the budget ceiling.</p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {filteredRequirements.map((req) => {
              const budgetValue = Number(req.maxBudget ?? req.budget ?? 0);
              const quoteCount = req.bidCount ?? req.bidsCount ?? 0;
              return (
                <Card key={req.id} className="hover:shadow-md transition-shadow border flex flex-col justify-between">
                  <CardHeader>
                    <div className="flex items-center justify-between gap-2 mb-2">
                      <Badge variant="outline" className="font-medium text-xs">
                        {req.categoryName || "General"}
                      </Badge>
                      <span className="text-xs text-muted-foreground flex items-center gap-1">
                        <Clock className="h-3 w-3" /> {req.deadlineHours ? `${req.deadlineHours}h window` : "Active"}
                      </span>
                    </div>
                    <CardTitle className="text-base font-bold line-clamp-2 hover:text-primary transition-colors">
                      {req.title}
                    </CardTitle>
                    <CardDescription className="text-xs flex items-center gap-2">
                      <span className="capitalize font-semibold text-foreground">{req.status.replace(/_/g, " ")}</span>
                      {req.city && (
                        <span className="inline-flex items-center gap-0.5 text-muted-foreground">
                          <MapPin className="h-3 w-3" /> {req.city}
                        </span>
                      )}
                      <span>· {quoteCount} {quoteCount === 1 ? "quote" : "quotes"}</span>
                    </CardDescription>
                  </CardHeader>

                  <CardContent className="space-y-4">
                    {Array.isArray(req.customData?.__boqItems) && req.customData.__boqItems.length > 0 && (
                      <div className="bg-muted/50 rounded-lg p-2.5 text-xs space-y-1">
                        <div className="font-semibold text-muted-foreground flex items-center gap-1">
                          <ShieldCheck className="h-3.5 w-3.5 text-primary" /> BOQ Line Items: {req.customData.__boqItems.length}
                        </div>
                      </div>
                    )}

                    <div className="pt-2 border-t flex items-center justify-between">
                      <div>
                        <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Ceiling Budget</div>
                        <div className="text-lg font-extrabold text-foreground">
                          ₹{budgetValue.toLocaleString("en-IN")}
                        </div>
                      </div>
                      <Link href={`/requirements/${req.id}`}>
                        <Button size="sm" className="gap-1 shadow-sm">
                          View &amp; Quote <ArrowRight className="h-3.5 w-3.5" />
                        </Button>
                      </Link>
                    </div>
                  </CardContent>
                </Card>
              );
            })}
          </div>
        )}
      </div>
    </Layout>
  );
}
