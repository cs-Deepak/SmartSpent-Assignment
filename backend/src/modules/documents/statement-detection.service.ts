import path from "node:path";
import type { Account } from "../../generated/prisma/client.js";
import { extractStatement, extractStatementMetadataText } from "./statement-parser.js";

export type StatementDateFormat = "DMY" | "MDY" | "YMD";
export interface StatementDetection {
  institution: string | null; accountId: string | null; accountLast4: string | null;
  dateFormat: StatementDateFormat | null; confidence: number;
  status: "AUTO_MATCHED" | "NEEDS_CONFIRMATION" | "UNRECOGNIZED"; reasons: string[];
}
const INSTITUTIONS = [
  { name: "HDFC Bank", aliases: /\bHDFC(?:\s+BANK)?\b/i },
  { name: "ICICI Bank", aliases: /\bICICI(?:\s+BANK)?\b/i },
  { name: "SBI Card", aliases: /\bSBI\s+CARD\b/i },
  { name: "State Bank of India", aliases: /\bSTATE BANK OF INDIA\b/i },
  { name: "Axis Bank", aliases: /\bAXIS(?:\s+BANK)?\b/i },
  { name: "Kotak Mahindra Bank", aliases: /\bKOTAK(?:\s+MAHINDRA)?(?:\s+BANK)?\b/i },
  { name: "Punjab National Bank", aliases: /\b(?:PUNJAB NATIONAL BANK|PNB)\b/i },
  { name: "Payment Gateway", aliases: /\b(?:RAZORPAY|CASHFREE|PAYU|STRIPE|PAYMENT GATEWAY)\b/i },
];
export function detectDateFormat(rows: Array<Record<string, unknown>>): { format: StatementDateFormat | null; confidence: number } {
  const key = Object.keys(rows[0] ?? {}).find((v) => /^(date|transaction date|txn date|posting date|value date|created at)$/i.test(v.trim()));
  if (!key) return { format: null, confidence: 0 };
  let dmy=0, mdy=0, ymd=0, ambiguous=0, nativeDateValues=0;
  for (const row of rows.slice(0,200)) {
    const value = row[key];
    if (value instanceof Date || typeof value === "number") { nativeDateValues++; continue; }
    const raw=String(value ?? "").trim();
    if (/^\d{1,2}[-\s][A-Za-z]{3,9}[-\s]\d{2,4}$/.test(raw)) { dmy++; continue; }
    if (raw.length >= 11 && raw[4] === "-" && raw[7] === "-" && raw[10] === "T") { ymd++; continue; }
    const m=/^(\d{1,4})[/.\-](\d{1,2})[/.\-](\d{1,4})$/.exec(raw); if(!m) continue;
    if(m[1]!.length===4) ymd++; else if(Number(m[1])>12 && Number(m[2])<=12) dmy++; else if(Number(m[2])>12 && Number(m[1])<=12) mdy++; else ambiguous++;
  }
  const evidenceTotal = dmy + mdy + ymd;
  if (!evidenceTotal) return nativeDateValues === rows.slice(0, 200).length && nativeDateValues > 0
    ? { format: "DMY", confidence: 0.9 }
    : { format: null, confidence: 0 };
  const best = [{ format: "DMY" as const, count: dmy }, { format: "MDY" as const, count: mdy }, { format: "YMD" as const, count: ymd }]
    .sort((a, b) => b.count - a.count)[0]!;
  const confidence = best.count / evidenceTotal;
  const evidenceCoverage = evidenceTotal / (evidenceTotal + ambiguous);
  if (evidenceTotal < 2 || confidence < 0.8 || evidenceCoverage < 0.1) return { format: null, confidence: 0 };
  return { format: best.format, confidence: Math.min(0.99, confidence) };
}
export async function detectStatement(filePath: string, accounts: Pick<Account,"id"|"name"|"institutionName"|"accountType"|"accountNumberLast4">[], originalName?: string): Promise<StatementDetection> {
  const content=await extractStatementMetadataText(filePath);
  const filenameLabel=(originalName ?? path.basename(filePath)).replace(/[_-]+/g," ");
  const institution=INSTITUTIONS.find((x)=>x.aliases.test(filenameLabel))?.name
    ?? INSTITUTIONS.find((x)=>x.aliases.test(content.slice(0,20000)))?.name ?? null;
  const label=`${filenameLabel}\n${content.slice(0,20000)}`;
  const extracted=await extractStatement(filePath); const date=detectDateFormat(extracted.rows);
  const suffix=/(?:account(?:\s*(?:number|no\.?))?|a\/c|card(?:\s*(?:number|no\.?))?)\s*(?:ending\s*(?:in|with))?\s*[:#-]?\s*(?:\d{0,4}[x*]{2,8}|[x*]{2,8})?(\d{4})\b/i.exec(label)?.[1] ?? null;
  const matches=institution ? accounts.filter(a=>`${a.institutionName??""} ${a.name}`.toLowerCase().includes(institution.toLowerCase())) : [];
  const exact=suffix ? matches.find(a=>a.accountNumberLast4===suffix) : undefined;
  const accountId=exact?.id ?? (matches.length===1 && suffix && matches[0]!.accountNumberLast4===suffix ? matches[0]!.id : null);
  const reasons:string[]=[];
  if(!institution) reasons.push("Bank/provider could not be identified from filename or readable statement text.");
  if(institution && !matches.length) reasons.push(`No saved account matches ${institution}.`);
  if(matches.length && !suffix) reasons.push("Account suffix is unavailable; confirm the account manually.");
  if(suffix && !exact) reasons.push("Account suffix does not match a saved account.");
  if(!date.format || date.confidence<0.8) reasons.push("Date format is ambiguous; select it before processing.");
  const confidence=Math.min(0.99,(institution?0.4:0)+(accountId?0.4:0)+(date.format?date.confidence*0.2:0));
  const status=accountId && date.format && confidence>=0.8 ? "AUTO_MATCHED" : institution||date.format ? "NEEDS_CONFIRMATION" : "UNRECOGNIZED";
  return {institution,accountId,accountLast4:suffix,dateFormat:date.format,confidence,status,reasons};
}

