import test from "node:test";
import assert from "node:assert/strict";
import { identifyKnownMerchant, normalizeMerchantDescription, suggestMerchantCategory } from "./merchant-categorization.js";

test("categorizes known food, shopping, transport, entertainment, fuel and pharmacy merchants", () => {
  assert.equal(suggestMerchantCategory("SWIGGY"), "Food & Dining");
  assert.equal(suggestMerchantCategory("POS ZOMATO ORDER"), "Food & Dining");
  assert.equal(suggestMerchantCategory("AMAZON"), "Shopping");
  assert.equal(suggestMerchantCategory("FLIPKART INTERNET PRIVATE LIMITED"), "Shopping");
  assert.equal(suggestMerchantCategory("UBER TRIP"), "Transportation");
  assert.equal(suggestMerchantCategory("NETFLIX.COM"), "Subscriptions");
  assert.equal(suggestMerchantCategory("INDIAN OIL CORPORATION"), "Fuel");
  assert.equal(suggestMerchantCategory("APOLLO PHARMACY"), "Healthcare");
  assert.equal(suggestMerchantCategory("UPI/BIGBASKET GROCERY"), "Groceries");
  assert.equal(suggestMerchantCategory("HOUSE RENT DEC"), "Rent");
  assert.equal(suggestMerchantCategory("ATM WDL KORAMANGALA"), "Cash");
  assert.equal(suggestMerchantCategory("BESCOM ELECTRICITY BILL"), "Utilities");
  assert.equal(suggestMerchantCategory("MAKEMYTRIP FLIGHT DEL-BLR"), "Travel");
  assert.equal(suggestMerchantCategory("PVR CINEMAS BOOKMYSHOW"), "Entertainment");
  assert.equal(suggestMerchantCategory("NETFLIX SUBSCRIPTION"), "Subscriptions");
  assert.equal(suggestMerchantCategory("SMS ALERT CHARGES INCL GST"), "Financial Charges");
});

test("normalizes punctuation and unicode compatibility characters safely", () => {
  assert.equal(normalizeMerchantDescription("  Netflix.Com  "), "NETFLIX COM");
  assert.equal(normalizeMerchantDescription("UPI   UBER   INDIA"), "UPI UBER INDIA");
  assert.equal(suggestMerchantCategory("ZOMATO*ORDER-123"), "Food & Dining");
});

test("does not classify unknown or partial-word lookalikes", () => {
  assert.equal(suggestMerchantCategory("LOCAL STORE"), null);
  assert.equal(suggestMerchantCategory("NOTSWIGGY"), null);
  assert.equal(suggestMerchantCategory(""), null);
  assert.equal(suggestMerchantCategory("SPOTIFY INDIA"), null);
  assert.equal(identifyKnownMerchant("UPI/UBER INDIA/275"), "UBER");
  assert.equal(identifyKnownMerchant("UBER INDIA"), "UBER");
});

test("prioritizes explicit user-defined merchant rules", () => {
  assert.equal(
    suggestMerchantCategory("UBER INDIA TRIP", [{ categoryName: "Travel", aliases: ["UBER"] }]),
    "Travel",
  );
});

test("handles Amazon Prime Video before the general Amazon shopping rule", () => {
  assert.equal(suggestMerchantCategory("AMAZON PRIME VIDEO"), "Entertainment");
  assert.equal(suggestMerchantCategory("AMAZON MARKETPLACE"), "Shopping");
});

test("does not infer categories for generic payment and bank transfer descriptions", () => {
  assert.equal(suggestMerchantCategory("UPI PAYMENT"), null);
  assert.equal(suggestMerchantCategory("CREDIT CARD BILL PAYMENT"), null);
  assert.equal(suggestMerchantCategory("NEFT TRANSFER"), null);
});
