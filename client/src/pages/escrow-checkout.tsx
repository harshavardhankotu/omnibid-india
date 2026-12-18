import { useState } from "react";
import { useRoute, useLocation } from "wouter";
import { useQuery } from "@tanstack/react-query";
import Layout from "@/components/layout";
import { Card, CardHeader, CardTitle, CardDescription, CardContent, CardFooter } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/lib/auth";
import { calculateUnifiedTaxAndEscrow } from "@/lib/gstin-tds";
import { ShieldCheck, Lock, AlertCircle, FileText, CheckCircle2 } from "lucide-react";

declare global {
  interface Window {
    Razorpay: any;
  }
}

export default function EscrowCheckoutPage() {
  const [, params] = useRoute("/escrow/checkout/:bidId");
  const bidId = params?.bidId;
  const [, setLocation] = useLocation();
  const { toast } = useToast();
  const { user } = useAuth();

  const [isProcessing, setIsProcessing] = useState(false);
  const [paymentSuccess, setPaymentSuccess] = useState(false);

  const { data: bidData, isLoading, error: loadError } = useQuery<any>({
    queryKey: ["escrow-checkout-bid", bidId],
    enabled: !!bidId,
    queryFn: async () => {
      const token = typeof window !== "undefined" ? localStorage.getItem("omnibid_token") : null;
      const res = await fetch(`/api/bids/${bidId}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body?.error || `Unable to load bid (${res.status})`);
      }
      return res.json();
    },
  });

  const baseBidAmount = bidData ? parseFloat(bidData.bidAmount || bidData.bid_amount || "0") : 0;
  const breakdown = calculateUnifiedTaxAndEscrow({
    bidAmountInr: baseBidAmount,
    sector: "Construction",
    vendorEntityType: "company",
  });
  const platformFee = breakdown.platformFeePaise / 100;
  const gstAmount = Math.round(baseBidAmount * 0.18 * 100) / 100;
  const tdsDeduction = breakdown.tds.tdsAmountInr;
  const totalPayableByBuyer = breakdown.buyerOrderAmountWithoutFeeGstPaise / 100;

  const handleRazorpayCheckout = async () => {
    const token = localStorage.getItem("omnibid_token");
    if (!token) {
      toast({
        title: "Sign in required",
        description: "Please sign in as the requirement buyer to initiate sandbox checkout.",
        variant: "destructive",
      });
      return;
    }

    try {
      setIsProcessing(true);
      const requirementId = bidData?.requirementId || bidData?.requirement_id;
      if (!requirementId || !bidId) {
        throw new Error("Bid or requirement details are still loading.");
      }

      const res = await fetch("/api/escrow/order", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ requirementId, bidId }),
      });

      const orderData = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(orderData?.error || "Payment gateway is unavailable in this pilot environment.");
      }

      if (!window.Razorpay) {
        throw new Error("Razorpay Checkout SDK is not loaded. Use sandbox credentials or settle directly per your signed agreement.");
      }

      const options = {
        key: import.meta.env.VITE_RAZORPAY_KEY_ID || "",
        amount: orderData.totalAmountPaise,
        currency: "INR",
        name: "OmniBid India (Sandbox)",
        description: `Milestone Checkout for Bid #${bidId?.slice(0, 8)}`,
        order_id: orderData.orderId,
        handler: async function (response: any) {
          try {
            const verifyRes = await fetch("/api/escrow/verify", {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${token}`,
              },
              body: JSON.stringify({
                requirementId,
                bidId,
                razorpayOrderId: response.razorpay_order_id,
                razorpayPaymentId: response.razorpay_payment_id,
                signature: response.razorpay_signature,
              }),
            });

            if (!verifyRes.ok) {
              const verifyErr = await verifyRes.json().catch(() => ({}));
              throw new Error(verifyErr?.error || "Payment signature verification failed.");
            }

            setPaymentSuccess(true);
            toast({
              title: "Sandbox Payment Verified",
              description: "Test transaction verified and recorded on-platform.",
            });
          } catch (verifyErr: any) {
            toast({
              title: "Payment Verification Failed",
              description: verifyErr?.message || "Please check transaction logs or contact support.",
              variant: "destructive",
            });
          } finally {
            setIsProcessing(false);
          }
        },
        modal: {
          ondismiss: () => setIsProcessing(false),
        },
        prefill: {
          name: user?.name || "",
          email: user?.email || "",
        },
        theme: {
          color: "#0F172A",
        },
      };

      const rzp = new window.Razorpay(options);
      rzp.open();
    } catch (err: any) {
      toast({
        title: "Checkout Unavailable",
        description: err?.message || "Failed to launch payment gateway",
        variant: "destructive",
      });
      setIsProcessing(false);
    }
  };

  return (
    <Layout>
      <div className="container mx-auto px-4 py-12 max-w-3xl">
        <Card className="border-2 shadow-lg">
          <CardHeader className="bg-muted/30 border-b pb-6">
            <div className="flex items-center justify-between gap-2 mb-2">
              <Badge variant="outline" className="gap-1 bg-amber-50 text-amber-800 border-amber-300 dark:bg-amber-950/30 dark:text-amber-300 dark:border-amber-800">
                <ShieldCheck className="h-3.5 w-3.5" /> Pilot Sandbox Settlement Preview
              </Badge>
              <span className="text-xs text-muted-foreground flex items-center gap-1">
                <Lock className="h-3.5 w-3.5 text-muted-foreground" /> TLS Protected
              </span>
            </div>
            <CardTitle className="text-2xl font-black">Milestone Settlement &amp; Tax Preview</CardTitle>
            <CardDescription>
              Review indicative GST/TDS totals or exercise Razorpay test-mode checkout. During the Hyderabad pilot, funds settle directly between buyer and contractor per written contract.
            </CardDescription>
          </CardHeader>

          <CardContent className="space-y-6 pt-6">
            {isLoading ? (
              <div className="py-8 text-center text-sm text-muted-foreground">
                Loading bid settlement preview...
              </div>
            ) : loadError ? (
              <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-5 text-sm space-y-2">
                <div className="font-semibold text-destructive flex items-center gap-2">
                  <AlertCircle className="h-4 w-4 shrink-0" />
                  Unable to load bid details
                </div>
                <p className="text-muted-foreground">
                  {loadError instanceof Error ? loadError.message : "Sign in as the buyer or bidding contractor to inspect this settlement preview."}
                </p>
              </div>
            ) : paymentSuccess ? (
              <div className="text-center py-8 space-y-4">
                <div className="inline-flex p-3 rounded-full bg-emerald-100 text-emerald-600 dark:bg-emerald-950/40 dark:text-emerald-400 mb-2">
                  <CheckCircle2 className="h-10 w-10" />
                </div>
                <h2 className="text-2xl font-bold text-foreground">Sandbox Payment Recorded</h2>
                <p className="text-muted-foreground text-sm max-w-md mx-auto">
                  ₹{totalPayableByBuyer.toLocaleString("en-IN")} was verified in sandbox mode. Proceed to milestone tracking and work proof sign-off.
                </p>
                <div className="pt-4 flex justify-center gap-4">
                  <Button variant="outline" onClick={() => window.print()}>
                    <FileText className="h-4 w-4 mr-2" /> Print Settlement Summary
                  </Button>
                  <Button onClick={() => setLocation("/marketplace")}>Return to Marketplace</Button>
                </div>
              </div>
            ) : (
              <>
                <div className="bg-card border rounded-xl p-5 space-y-3">
                  <h4 className="text-xs font-bold uppercase tracking-wider text-muted-foreground mb-3">
                    Indicative Works Contract Breakdown (Confirm with CA)
                  </h4>

                  <div className="flex justify-between text-sm">
                    <span className="text-muted-foreground">Agreed Contractor Bid Value:</span>
                    <span className="font-semibold text-foreground">₹{baseBidAmount.toLocaleString("en-IN")}</span>
                  </div>

                  <div className="flex justify-between text-sm">
                    <span className="text-muted-foreground">Platform Facilitation Fee (2% Indicative):</span>
                    <span className="font-semibold text-foreground">₹{platformFee.toLocaleString("en-IN")}</span>
                  </div>

                  <div className="flex justify-between text-sm">
                    <span className="text-muted-foreground">Works Contract GST Estimate (18% SAC 9954/9983):</span>
                    <span className="text-muted-foreground">₹{gstAmount.toLocaleString("en-IN")} (Per invoice)</span>
                  </div>

                  {tdsDeduction > 0 && (
                    <div className="flex justify-between text-sm text-amber-700 bg-amber-50 p-2 rounded border border-amber-200 dark:text-amber-300 dark:bg-amber-950/30 dark:border-amber-800">
                      <span>Indicative TDS (Sec 194C/J — {breakdown.tds.tdsRate * 100}%):</span>
                      <span className="font-semibold">- ₹{tdsDeduction.toLocaleString("en-IN")}</span>
                    </div>
                  )}

                  <div className="border-t pt-3 flex justify-between items-center text-lg font-extrabold text-foreground">
                    <span>Total Sandbox Order Amount:</span>
                    <span className="text-primary text-xl">₹{totalPayableByBuyer.toLocaleString("en-IN")}</span>
                  </div>
                </div>

                <div className="flex items-start gap-3 bg-muted/40 p-4 rounded-xl border text-xs text-muted-foreground">
                  <AlertCircle className="h-4 w-4 text-primary shrink-0 mt-0.5" />
                  <div>
                    <strong>Pilot Notice:</strong> Live escrow custody is not enabled during this pilot. Gateway checkout runs strictly in Razorpay test/sandbox mode when keys are configured; if unconfigured, track approvals directly on the Requirement Detail milestone checklist.
                  </div>
                </div>
              </>
            )}
          </CardContent>

          {!paymentSuccess && (
            <CardFooter className="bg-muted/20 border-t flex flex-col sm:flex-row justify-between gap-4 py-4">
              <Button variant="ghost" onClick={() => window.history.back()} disabled={isProcessing}>
                Cancel
              </Button>
              <Button
                size="lg"
                className="w-full sm:w-auto font-bold px-8 shadow-md"
                onClick={handleRazorpayCheckout}
                disabled={isProcessing || isLoading || Boolean(loadError) || !bidData}
              >
                {isProcessing ? "Connecting Sandbox Gateway..." : `Test Sandbox Checkout (₹${totalPayableByBuyer.toLocaleString("en-IN")})`}
              </Button>
            </CardFooter>
          )}
        </Card>
      </div>
    </Layout>
  );
}
