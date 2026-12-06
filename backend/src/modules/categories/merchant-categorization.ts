export type MerchantCategoryRule = {
  categoryName: string;
  aliases: readonly string[];
};

// Conservative deterministic rules: unmatched merchants are left for review.
export const MERCHANT_CATEGORY_RULES: readonly MerchantCategoryRule[] = [
  { categoryName: "Food & Dining", aliases: ["SWIGGY", "ZOMATO", "DOMINOS", "DOMINO'S", "MCDONALDS", "MCDONALD'S", "KFC", "PIZZA HUT"] },
  { categoryName: "Groceries", aliases: ["BIGBASKET", "BB NOW", "BLINKIT", "ZEPTO", "DMART"] },
  { categoryName: "Shopping", aliases: ["AMAZON", "AMAZON INDIA", "AMZN RETAIL", "FLIPKART", "MYNTRA", "AJIO", "MEESHO"] },
  { categoryName: "Transportation", aliases: ["UBER", "OLA", "RAPIDO"] },
  { categoryName: "Entertainment", aliases: ["PVR CINEMAS", "PVR", "BOOKMYSHOW", "AMAZON PRIME VIDEO", "HOTSTAR", "DISNEY PLUS HOTSTAR", "PRIME VIDEO"] },
  { categoryName: "Subscriptions", aliases: ["NETFLIX"] },
  { categoryName: "Fuel", aliases: ["INDIAN OIL", "INDIANOIL", "IOCL", "HPCL", "BHARAT PETROLEUM", "BPCL"] },
  { categoryName: "Healthcare", aliases: ["PHARMACY", "APOLLO PHARMACY", "DR REDDYS", "MEDPLUS", "NETMEDS", "TATA 1MG", "1MG"] },
  { categoryName: "Rent", aliases: ["HOUSE RENT", "RENT PAYMENT"] },
  { categoryName: "Cash", aliases: ["ATM WDL", "ATM WITHDRAWAL", "ATM CASH"] },
  { categoryName: "Utilities", aliases: ["BESCOM", "JIO FIBER", "JIO RECHARGE", "ELECTRICITY BILL", "BROADBAND"] },
  { categoryName: "Travel", aliases: ["MAKEMYTRIP", "MAKE MY TRIP", "FLIGHT BOOKING", "AIR INDIA", "INDIGO AIRLINES"] },
  { categoryName: "Financial Charges", aliases: ["SMS ALERT CHARGES", "FINANCE CHARGE", "BANK CHARGES"] },
];

export function normalizeMerchantDescription(value: string): string {
  return value.normalize("NFKC").toUpperCase().replace(/[^A-Z0-9]+/g, " ").trim().replace(/\s+/g, " ");
}

export function identifyKnownMerchant(description: string): string | null {
  const normalized = normalizeMerchantDescription(description);
  if (!normalized) return null;
  const aliases = MERCHANT_CATEGORY_RULES.flatMap((rule) => rule.aliases.map(normalizeMerchantDescription))
    .sort((a, b) => b.length - a.length);
  return aliases.find((alias) =>
    normalized === alias ||
    normalized.startsWith(`${alias} `) ||
    normalized.includes(` ${alias} `) ||
    normalized.endsWith(` ${alias}`),
  ) ?? null;
}

function matchesAlias(normalizedDescription: string, alias: string): boolean {
  const normalizedAlias = normalizeMerchantDescription(alias);
  if (!normalizedAlias) return false;
  return (
    normalizedDescription === normalizedAlias ||
    normalizedDescription.startsWith(`${normalizedAlias} `) ||
    normalizedDescription.includes(` ${normalizedAlias} `) ||
    normalizedDescription.endsWith(` ${normalizedAlias}`)
  );
}

/** Suggests a category name for a transaction description, prioritizing user-defined rules over built-in rules. */
export function suggestMerchantCategory(
  description: string,
  customRules: readonly MerchantCategoryRule[] = []
): string | null {
  const normalized = normalizeMerchantDescription(description);
  if (!normalized) return null;

  for (const rule of customRules) {
    for (const alias of rule.aliases) {
      if (matchesAlias(normalized, alias)) {
        return rule.categoryName;
      }
    }
  }

  if (normalized === "AMAZON PRIME VIDEO" || normalized.startsWith("AMAZON PRIME VIDEO ")) return "Entertainment";
  for (const rule of MERCHANT_CATEGORY_RULES) {
    for (const alias of rule.aliases) {
      if (matchesAlias(normalized, alias)) {
        return rule.categoryName;
      }
    }
  }
  return null;
}
