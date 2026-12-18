import React, { createContext, useContext, useState, useEffect } from "react";

export type SupportedLanguage = "en" | "hi" | "te";

interface I18nContextType {
  language: SupportedLanguage;
  setLanguage: (lang: SupportedLanguage) => void;
  t: (key: string) => string;
}

const TRANSLATIONS: Record<SupportedLanguage, Record<string, string>> = {
  en: {
    browse: "Browse",
    post_problem: "Post Problem",
    analytics: "Analytics",
    market: "Market",
    login: "Login",
    join_free: "Join Free",
    logout: "Logout",
    tagline: "Bharat's Reverse-Auction Procurement Marketplace",
    escrow_guarantee: "Structured BOQ & Milestone Payment Tracking",
    zero_dispute: "Structured Dispute Review · GST Rule 46 Drafts",
    l1_leader: "L1 Lowest Compliant Bid",
    place_bid: "Place Reverse Bid",
    two_envelope: "Two-Envelope Technical & Financial Sealed Bidding",
    milestone_payout: "Milestone-Linked Payment Workflow",
    verified_contractor: "PAN & GSTIN Reviewed Contractor",
    unlock_buyer_contact: "Unlock Direct Buyer Contact (₹99)",
    pro_upgrade: "Upgrade to Pro Contractor (₹999/mo)",
    fund_escrow: "Fund Escrow & Award L1 Bid",
    tds_deduction: "Section 194C TDS",
    platform_fee: "OmniBid 2% Platform Fee",
    net_payout: "Net Contractor Settlement",
  },
  hi: {
    browse: "ब्राउज़ करें",
    post_problem: "समस्या पोस्ट करें",
    analytics: "एनालिटिक्स",
    market: "बाज़ार",
    login: "लॉग इन",
    join_free: "मुफ़्त जुड़ें",
    logout: "लॉग आउट",
    tagline: "भारत का रिवर्स-ऑक्शन प्रोक्योरमेंट मार्केटप्लेस",
    escrow_guarantee: "माइलस्टोन-आधारित BOQ और भुगतान ट्रैकिंग",
    zero_dispute: "संरचित विवाद समीक्षा · जीएसटी नियम 46 ड्राफ्ट",
    l1_leader: "L1 न्यूनतम सत्यापित बोली",
    place_bid: "रिवर्स बोली लगाएं",
    two_envelope: "दो-लिफाफा तकनीकी और वित्तीय सीलबंद बोली",
    milestone_payout: "माइलस्टोन-आधारित भुगतान वर्कफ़्लो",
    verified_contractor: "पैन और जीएसटीआईएन समीक्षित ठेकेदार",
    unlock_buyer_contact: "सीधा खरीदार संपर्क अनलॉक करें (₹99)",
    pro_upgrade: "प्रो ठेकेदार में अपग्रेड करें (₹999/माह)",
    fund_escrow: "एस्क्रो फंड करें और L1 बोली स्वीकृत करें",
    tds_deduction: "धारा 194C टीडीएस",
    platform_fee: "ओम्नीबिड 2% प्लेटफॉर्म शुल्क",
    net_payout: "शुद्ध ठेकेदार भुगतान",
  },
  te: {
    browse: "బ్రౌజ్ చేయండి",
    post_problem: "సమస్య పోస్ట్ చేయండి",
    analytics: "విశ్లేషణలు",
    market: "మార్కెట్",
    login: "లాగిన్",
    join_free: "ఉచితంగా చేరండి",
    logout: "లాగ్ అవుట్",
    tagline: "భారత రివర్స్-వేలం సేకరణ మార్కెట్‌ప్లేస్",
    escrow_guarantee: "మైలురాళ్ల ఆధారిత BOQ మరియు చెల్లింపు ట్రాకింగ్",
    zero_dispute: "వివాద సమీక్ష ప్రక్రియ · జీఎస్టీ రూల్ 46 డ్రాఫ్ట్",
    l1_leader: "L1 అతి తక్కువ ఆమోదిత వేలం",
    place_bid: "రివర్స్ వేలం వేయండి",
    two_envelope: "రెండు-కవర్ల సాంకేతిక & ఆర్థిక సీల్డ్ బిడ్డింగ్",
    milestone_payout: "మైలురాళ్ల ఆధారిత చెల్లింపు వర్క్‌ఫ్లో",
    verified_contractor: "పాన్ & జీఎస్టీఐఎన్ సమీక్షిత కాంట్రాక్టర్",
    unlock_buyer_contact: "ప్రత్యక్ష కొనుగోలుదారు పరిచయాన్ని అన్‌లాక్ చేయండి (₹99)",
    pro_upgrade: "ప్రో కాంట్రాక్టర్‌గా అప్‌గ్రేడ్ అవ్వండి (₹999/నెలకు)",
    fund_escrow: "ఎస్క్రో నిధులు సమకూర్చి L1 బిడ్‌ను కేటాయించండి",
    tds_deduction: "సెక్షన్ 194C టిడిఎస్",
    platform_fee: "ఓమ్నీబిడ్ 2% ప్లాట్‌ఫారమ్ రుసుము",
    net_payout: "నికర కాంట్రాక్టర్ పరిష్కారం",
  },
};

const I18nContext = createContext<I18nContextType>({
  language: "en",
  setLanguage: () => {},
  t: (key: string) => key,
});

export const I18nProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [language, setLanguageState] = useState<SupportedLanguage>(() => {
    const saved = localStorage.getItem("omnibid_lang") as SupportedLanguage;
    return saved === "hi" || saved === "te" ? saved : "en";
  });

  const setLanguage = (lang: SupportedLanguage) => {
    setLanguageState(lang);
    localStorage.setItem("omnibid_lang", lang);
  };

  const t = (key: string): string => {
    return TRANSLATIONS[language]?.[key] || TRANSLATIONS.en[key] || key;
  };

  return (
    <I18nContext.Provider value={{ language, setLanguage, t }}>
      {children}
    </I18nContext.Provider>
  );
};

export const useI18n = () => useContext(I18nContext);
