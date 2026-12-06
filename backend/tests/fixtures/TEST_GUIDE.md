# SmartSpend – Test Pack (6 files, synthetic data)

Sab data fake hai. Upload order: **1 → 6** (ek saath select karke bhi upload kar sakte ho).

| # | File | Format | Kya test karti hai |
|---|---|---|---|
| 1 | `1_hdfc_bank_dec_2026.pdf` | PDF, 2 pages | Withdrawal/Deposit alag columns, Indian number format (`1,25,000.00`), header doosre page par repeat, Opening/Closing balance rows, masked account `XXXXXXXX3317` |
| 2 | `2_icici_bank_dec_2026.xlsx` | Excel, 2 sheets | Cover sheet + "Transactions" sheet, real Excel dates aur numbers, alag column names (`Transaction Remarks`), same din same amount ke 2 Zomato rows (dono rehne chahiye), refund, month boundary (31 Dec / 1 Jan) |
| 3 | `3_sbi_card_dec_2026.pdf` | PDF | Card statement, amount ke saath `D` / `C` suffix, upar summary table, "TOTAL / MINIMUM AMOUNT DUE" rows, finance charge, return credit, bill payment received |
| 4 | `4_axis_bank_dec_2026.csv` | CSV | **Semicolon** delimiter, dates `03-Dec-26`, ek `Amount` + `Dr/Cr` column, preamble line, reversal (`REV/...`) |
| 5 | `5_payment_gateway_dec_2026.csv` | CSV | ISO timestamps, payment / refund / settlement, ek payment jo bank mein bhi hai |
| 6 | `6_icici_bank_overlap_15dec_to_15jan.csv` | CSV | File 2 ka **overlapping** export (15 Dec se). 8 rows already hain, sirf 2 nayi (Jan) judni chahiye |

## Expected result (sab 6 upload karne ke baad)

| Check | Expected |
|---|---|
| Total expenses | **₹80,475.00** |
| Total income | **₹1,29,540.00** (salary 82,000 + ICICI freelance 35,000 + freelance 12,000 + interest 540) |
| Transactions banne chahiye | 61 (24 + 13 + 10 + 8 + 4 + 2) |
| Approved / Pending | 55 / **6** |
| Transfers excluded (debit side) | ₹34,583.00 = card bill 11,583 + self transfer 15,000 + gateway settlement 8,000 |
| Monthly expense | Dec 2026 ₹79,495.00 · Jan 2027 ₹980.00 |

**Skipped rows (error nahi):** file 1 → 3 (opening, closing, repeated header) · file 3 → 2 (total due, minimum due) · file 6 → 8 (already ledger mein).

**Matches jo bante hain**
- Transfer ×3: HDFC "SBI CARD PAYMENT" ₹11,583 ↔ SBI "PAYMENT RECEIVED" · HDFC "TRANSFER TO ICICI" ₹15,000 ↔ ICICI "HDFC SELF TRANSFER" · Gateway settlement ₹8,000 ↔ HDFC "RAZORPAY SETTLEMENT".
- Refund ×4: ICICI Amazon ₹3,499 · SBI Myntra ₹3,899 · Axis PVR ₹1,350 (reversal) · Gateway Decathlon ₹3,250.
- Duplicate ×1 (suggested): Uber ₹275, ICICI aur gateway dono mein.

**Review queue mein 6 items:** QX TRADERS ₹1,999 (unknown merchant) · SPOTIFY ₹119 (unknown) · SPLITWISE ₹2,000 credit (unknown) · Uber ₹275 (possible duplicate) · DECATHLON SPORTS ₹3,250 aur uski RETURN ₹3,250 (unknown merchant, par refund se linked).

**Card ka proof:** SBI card ke purchases ₹15,482 − refund ₹3,899 = **₹11,583** net = bank ka bill payment. Spend sirf ek baar ginna chahiye.

**Category cross-check:** Rent 22,000 · Travel 15,970 · Food 14,030.40 · Cash 13,000 · Shopping 4,999 · Healthcare 4,190 · Utilities 3,338 · Entertainment 2,100 · Subscriptions 649 · Financial Charges 198.60.

## Extra tests (haath se karo)
1. **Same file dobara upload** (file 4 ya 2) → "duplicate", koi nayi transaction nahi.
2. **Rename karke upload** (copy ka naam badlo) → phir bhi duplicate (content hash).
3. **Duplicate resolve:** Uber ₹275 par "Confirm duplicate" → total same rehta hai. "Keep both" → total ₹275 badhta hai.
4. **Rule learning:** QX TRADERS ko "Shopping" karo → review se hat jana chahiye, total +₹1,999. Phir kisi aur QX row par same rule lagna chahiye.
5. **Spotify approve** → Others mein ₹119 jud jaye. **Splitwise** credit approve karo → income +₹2,000.
6. **Order badlo:** file 6 ko file 2 se pehle upload karo → totals wahi, bas "kaun si row skipped" badal jati hai. Gateway (5) ko ICICI (2) se pehle upload karo → Uber duplicate wali pending row badal jati hai, total wahi.
7. **Naya format:** file 4 ka header badal ke (`Posting Dt;Remarks;...`) upload karo → "No layout found" aana chahiye, config add karne par chal jani chahiye.
8. **Filters:** date range 01–15 Dec, account = SBI Card, category = Food, type = refund. Export CSV mein signed amount aur source row dikhna chahiye.
9. **Traceability:** koi bhi transaction kholo → original narration, raw row, file + page/row reference milna chahiye.
10. **Month boundary:** 31 Dec ki transactions Dec mein, ICICI Swiggy ₹410 (01 Jan 2027) Jan mein.

> Note: expected numbers upload order 1→6 ke saath verify kiye gaye hain. Dashboard sirf **approved** rows ginta hai, aur transfers/pending rows kabhi expense mein nahi aate.
