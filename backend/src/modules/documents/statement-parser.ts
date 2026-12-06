import { readFile } from "node:fs/promises";
import path from "node:path";
import { parse as parseCsv } from "csv-parse/sync";
import * as XLSX from "xlsx";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { createCanvas, DOMMatrix, ImageData, Path2D } from "@napi-rs/canvas";
import { createWorker } from "tesseract.js";

export type RawStatementRow = Record<string, unknown>;

const MAX_ROWS = 50_000;
const HEADER_SCAN_LIMIT = 30;

const pdfGlobals = globalThis as unknown as Record<string, unknown>;
pdfGlobals.DOMMatrix ??= DOMMatrix;
pdfGlobals.ImageData ??= ImageData;
pdfGlobals.Path2D ??= Path2D;

const HEADER_ALIASES = {
  date: ["date", "transaction date", "txn date", "posting date", "value date", "trans date", "created at"],
  description: ["description", "narration", "particulars", "details", "transaction details", "remarks", "notes"],
  debit: ["debit", "withdrawal", "withdrawals", "dr", "paid out", "money out"],
  credit: ["credit", "deposit", "deposits", "cr", "paid in", "money in"],
  amount: ["amount", "transaction amount", "txn amount"],
  balance: ["balance", "closing balance", "running balance", "available balance"],
};

export interface ExtractedStatement {
  format: "CSV" | "XLS" | "XLSX" | "PDF";
  rows: RawStatementRow[];
  sourceRowCount: number;
  warnings: string[];
}

function normalizeHeader(value: unknown): string {
  return String(value ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[₹]/g, " ")
    .replace(/\s*\(inr\s*\)\s*/gi, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

function findHeaderIndex(rows: unknown[][]): number {
  const scan = rows.slice(0, HEADER_SCAN_LIMIT);
  let bestIndex = -1;
  let bestScore = 0;

  scan.forEach((row, index) => {
    const headers = row.map(normalizeHeader);
    const hasDate = headers.some((h) => HEADER_ALIASES.date.includes(h) || /^(txn|trans|transaction|posting|value) date$/.test(h));
    const hasDescription = headers.some((h) => HEADER_ALIASES.description.includes(h) || /^(transaction )?(description|narration|particulars|details|remarks)$/.test(h));
    const hasMoney = headers.some((h) =>
      [...HEADER_ALIASES.debit, ...HEADER_ALIASES.credit, ...HEADER_ALIASES.amount].includes(h) ||
      /^(debit|withdrawal|withdraw|dr|credit|deposit|cr|amount)( amount| amt)?$/.test(h),
    );
    const score = Number(hasDate) + Number(hasDescription) + Number(hasMoney);
    if (score > bestScore) {
      bestScore = score;
      bestIndex = index;
    }
  });

  if (bestScore < 3) {
    throw new Error("Could not identify a reliable transaction header. Please use a statement with Date, Description and Debit/Credit or Amount columns.");
  }
  return bestIndex;
}

function rowsToObjects(rows: unknown[][]): RawStatementRow[] {
  const headerIndex = findHeaderIndex(rows);
  const headers = rows[headerIndex].map((value, index) => {
    const name = String(value ?? "").trim();
    return name || `Column ${index + 1}`;
  });

  const result: RawStatementRow[] = [];
  for (let index = headerIndex + 1; index < rows.length; index += 1) {
    const values = rows[index];
    if (!values || values.every((value) => String(value ?? "").trim() === "")) continue;
    const record: RawStatementRow = {};
    headers.forEach((header, columnIndex) => {
      record[header] = values[columnIndex] ?? "";
    });
    result.push(record);
    if (result.length > MAX_ROWS) {
      throw new Error(`Statement exceeds the maximum of ${MAX_ROWS.toLocaleString()} transaction rows.`);
    }
  }

  if (result.length === 0) throw new Error("No transaction rows were found below the header.");
  return result;
}

async function parseCsvFile(filePath: string): Promise<RawStatementRow[]> {
  const buffer = await readFile(filePath);
  let text: string;
  if (buffer[0] === 0xff && buffer[1] === 0xfe) {
    text = new TextDecoder("utf-16le", { fatal: true }).decode(buffer.subarray(2));
  } else if (buffer[0] === 0xfe && buffer[1] === 0xff) {
    text = new TextDecoder("utf-16be", { fatal: true }).decode(buffer.subarray(2));
  } else {
    if (buffer.includes(0)) throw new Error("CSV file contains binary data and cannot be read as text.");
    try { text = new TextDecoder("utf-8", { fatal: true }).decode(buffer); }
    catch { text = new TextDecoder("windows-1252").decode(buffer); }
  }
  let lastError: unknown;
  for (const delimiter of [",", ";", "\t", "|"]) {
    try {
      const rows = parseCsv(text, {
        bom: true,
        delimiter,
        skip_empty_lines: true,
        relax_column_count: true,
        trim: true,
        max_record_size: 1_000_000,
        to: MAX_ROWS + HEADER_SCAN_LIMIT + 1,
      }) as unknown[][];
      return rowsToObjects(rows);
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError instanceof Error ? lastError : new Error("Unable to parse CSV statement.");

}

async function parseExcelFile(filePath: string): Promise<RawStatementRow[]> {
  const buffer = await readFile(filePath);
  const workbook = XLSX.read(buffer, {
    type: "buffer",
    cellDates: false,
    raw: true,
    bookVBA: false,
    bookFiles: false,
    sheetRows: MAX_ROWS + HEADER_SCAN_LIMIT + 1,
    WTF: true,
  });

  for (const sheetName of workbook.SheetNames) {
    const sheet = workbook.Sheets[sheetName];
    if (!sheet) continue;
    const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
      header: 1,
      raw: true,
      defval: "",
      blankrows: false,
      range: 0,
    });
    try {
      return rowsToObjects(rows);
    } catch {
      // Try the next worksheet; a workbook may contain cover pages or summaries.
    }
  }

  throw new Error("No worksheet with a recognizable transaction table was found in the workbook.");
}

interface PdfTextItem {
  str?: string;
  transform?: number[];
  width?: number;
}

function parseOcrTable(text: string): RawStatementRow[] {
  const lines = text.split(/\r?\n/).map((line) => line.trimEnd()).filter((line) => line.trim());
  const headerIndex = lines.findIndex((line) => {
    const normalized = normalizeHeader(line);
    return /date/.test(normalized) &&
      /(description|narration|particular|details)/.test(normalized) &&
      /(debit|withdraw|credit|deposit|amount)/.test(normalized);
  });
  if (headerIndex < 0) {
    throw new Error("OCR could read the scanned PDF, but could not reliably identify its transaction-table columns.");
  }

  const headerLine = lines[headerIndex];
  const columns: Array<{ start: number; key: string }> = [];
  for (const token of headerLine.matchAll(/\S+/g)) {
    const value = normalizeHeader(token[0]);
    let key = "";
    if (value === "date" || value === "txn date" || value === "transaction date") key = "Date";
    else if (/narration|particular|description|details|remarks/.test(value)) key = "Description";
    else if (/debit|withdraw|paid out/.test(value)) key = "Debit";
    else if (/credit|deposit|paid in/.test(value)) key = "Credit";
    else if (/^balanc/.test(value)) key = "Balance";
    else if (/^type$|^dr cr$|^transaction type$/.test(value)) key = "Type";
    else if (/^reference$|^ref( no)?$/.test(value)) key = "Reference";
    else if (/^card$|^card number$/.test(value)) key = "Card";
    else if (/^currency$/.test(value)) key = "Currency";
    else if (/amount/.test(value)) key = "Amount";
    if (key && !columns.some((column) => column.key === key)) {
      columns.push({ start: token.index ?? 0, key });
    }
  }
  columns.sort((a, b) => a.start - b.start);
  if (!columns.some((column) => column.key === "Date") ||
      !columns.some((column) => column.key === "Description") ||
      !columns.some((column) => ["Debit", "Credit", "Amount"].includes(column.key))) {
    throw new Error("OCR could not determine all required transaction columns.");
  }

  const rows: RawStatementRow[] = [];
  const datePattern = /(?:\d{1,2}[/-]\d{1,2}[/-]\d{2,4}|\d{4}-\d{2}-\d{2}|\d{1,2}\s+[A-Za-z]{3,9}\s+\d{4})/;
  const moneyPattern = /-?\(?[₹$€£]?\s*\d[\d,]*\.\d{1,2}\)?/g;
  for (const line of lines.slice(headerIndex + 1)) {
    const dateMatch = datePattern.exec(line);
    if (!dateMatch) continue;
    const amounts = [...line.matchAll(moneyPattern)];
    if (amounts.length === 0) continue;
    const descriptionEnd = amounts[0].index ?? line.length;
    const description = line.slice(dateMatch.index + dateMatch[0].length, descriptionEnd).trim();
    if (!description) continue;

    const row: RawStatementRow = { Date: dateMatch[0], Description: description, _requiresManualReview: true };
    for (const amountMatch of amounts) {
      const position = amountMatch.index ?? 0;
      const moneyColumns = columns.filter((candidate) => ["Debit", "Credit", "Balance", "Amount"].includes(candidate.key));
      const column = moneyColumns.reduce((closest, candidate) =>
        Math.abs(candidate.start - position) <= Math.abs(closest.start - position) ? candidate : closest,
      );
      if (["Debit", "Credit", "Balance", "Amount"].includes(column.key)) {
        const previous = String(row[column.key] ?? "").trim();
        row[column.key] = previous ? `${previous} ${amountMatch[0].trim()}` : amountMatch[0].trim();
      }
    }

    if (row.Debit || row.Credit || row.Amount) {
      rows.push(row);
      if (rows.length > MAX_ROWS) throw new Error(`Statement exceeds the maximum of ${MAX_ROWS.toLocaleString()} transaction rows.`);
    }
  }
  if (rows.length === 0) {
    throw new Error("OCR did not produce any reliably structured transaction rows. This PDF may require a bank-specific layout parser.");
  }
  return rows;
}

async function parsePdfWithOcr(filePath: string, pageCount: number): Promise<RawStatementRow[]> {
  const maxOcrPages = 30;
  if (pageCount > maxOcrPages) {
    throw new Error(`This scanned PDF has ${pageCount} pages. Automatic OCR is limited to ${maxOcrPages} pages per statement; please split the PDF or use a text-based export.`);
  }

  const loadingTask = getDocument({
    data: new Uint8Array(await readFile(filePath)),
    useSystemFonts: true,
  });
  const pdf = await loadingTask.promise;
  const worker = await createWorker("eng", 1, {
    cachePath: process.env.TESSERACT_CACHE_PATH ?? path.resolve(process.cwd(), "uploads", "ocr-cache"),
    ...(process.env.TESSERACT_LANG_PATH ? { langPath: process.env.TESSERACT_LANG_PATH } : {}),
  });
  try {
    await worker.setParameters({ preserve_interword_spaces: "1", user_defined_dpi: "300" });
    const pageTexts: string[] = [];
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
      const page = await pdf.getPage(pageNumber);
      const baseViewport = page.getViewport({ scale: 1 });
      const maxPixels = 20_000_000;
      const safeScale = Math.min(1.7, Math.sqrt(maxPixels / (baseViewport.width * baseViewport.height)));
      if (safeScale < 0.5) {
        throw new Error(`PDF page ${pageNumber} is too large to OCR safely. Export it at a lower page size or use a digital statement file.`);
      }
      const viewport = page.getViewport({ scale: safeScale });
      const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
      const context = canvas.getContext("2d");
      await page.render({
        canvas: canvas as unknown as HTMLCanvasElement,
        canvasContext: context as unknown as CanvasRenderingContext2D,
        viewport,
      }).promise;
      const recognized = await worker.recognize(canvas.toBuffer("image/png"));
      if (recognized.data.confidence < 55) {
        throw new Error(`OCR confidence was too low on PDF page ${pageNumber} (${Math.round(recognized.data.confidence)}%). Please use a clearer scan or a digital statement export.`);
      }
      pageTexts.push(recognized.data.text);
      page.cleanup();
    }
    return parseOcrTable(pageTexts.join("\n"));
  } finally {
    await worker.terminate();
    await loadingTask.destroy();
  }
}

async function parsePdfFile(filePath: string): Promise<RawStatementRow[]> {
  const loadingTask = getDocument({
    data: new Uint8Array(await readFile(filePath)),
    useSystemFonts: true,
  });

  const pdf = await loadingTask.promise;
  try {
    if (pdf.numPages > 250) throw new Error("PDF exceeds the 250-page processing limit.");

    type PdfLine = { y: number; items: Array<{ x: number; text: string }> };
    type PdfColumn = { x: number; key: string };
    let activeColumns: PdfColumn[] = [];
    let headerFound = false;
    const result: RawStatementRow[] = [];

    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
      const page = await pdf.getPage(pageNumber);
      const content = await page.getTextContent();
      const lineMap = new Map<number, PdfLine>();

      for (const rawItem of content.items) {
        const item = rawItem as PdfTextItem;
        const text = String(item.str ?? "").trim();
        if (!text) continue;
        const x = Number(item.transform?.[4] ?? 0);
        const y = Number(item.transform?.[5] ?? 0);
        const yKey = Math.round(y / 2) * 2;
        let line = lineMap.get(yKey);
        if (!line) {
          line = { y: yKey, items: [] };
          lineMap.set(yKey, line);
        }
        line.items.push({ x, text });
      }

      const pageLines = [...lineMap.values()].sort((a, b) => b.y - a.y);
      let readingRows = headerFound;

      for (const line of pageLines) {
        const items = line.items.sort((a, b) => a.x - b.x);
        const combined = items.map((item) => item.text).join(" ").toLowerCase();

        const candidateColumns: PdfColumn[] = [];
        for (const item of items) {
          const label = normalizeHeader(item.text);
          let key = "";
          if (/^(date|txn date|trans date|transaction date|posting date|value date|value dt|tran date|tran dt)$/.test(label)) key = "Date";
          else if (/narration|particular|description|transaction details|remarks|details/.test(label)) key = "Description";
          else if (/debit|withdraw|paid out|money out/.test(label)) key = "Debit";
          else if (/credit|deposit|paid in|money in/.test(label)) key = "Credit";
          else if (/balance/.test(label)) key = "Balance";
          else if (/^amount|txn amount|transaction amount/.test(label)) key = "Amount";
          else if (/^type$|^dr cr$|^transaction type$/.test(label)) key = "Type";
          else if (/^reference$|^ref( no)?$|^reference no$/.test(label)) key = "Reference";
          else if (/^card$|^card number$/.test(label)) key = "Card";
          else if (/^currency$/.test(label)) key = "Currency";
          if (key && !candidateColumns.some((column) => column.key === key)) {
            candidateColumns.push({ x: item.x, key });
          }
        }

        const hasDate = candidateColumns.some((column) => column.key === "Date");
        const hasDescription = candidateColumns.some((column) => column.key === "Description");
        const hasMoney = candidateColumns.some((column) => ["Debit", "Credit", "Amount"].includes(column.key));

        if (hasDate && hasDescription && hasMoney) {
          activeColumns = candidateColumns.sort((a, b) => a.x - b.x);
          headerFound = true;
          readingRows = true;
          continue;
        }
        if (!readingRows || activeColumns.length === 0) continue;
        if (/opening balance|closing balance|page total|grand total|statement summary|continued on next page/.test(combined)) continue;

        const cells = new Map<string, string[]>();
        for (const item of items) {
          let column = activeColumns[0];
          for (const candidate of activeColumns) {
            if (candidate.x <= item.x + 3) column = candidate;
            else break;
          }
          const values = cells.get(column.key) ?? [];
          values.push(item.text);
          cells.set(column.key, values);
        }

        const row: RawStatementRow = {};
        for (const [key, values] of cells) row[key] = values.join(" ").trim();
        const dateValue = String(row.Date ?? "").trim();
        const descriptionValue = String(row.Description ?? "").trim();
        if (!dateValue || !/(?:\d{1,2}[/-]\d{1,2}[/-]\d{2,4}|\d{4}-\d{2}-\d{2}|\d{1,2}\s+[A-Za-z]{3,9}\s+\d{4})/.test(dateValue)) continue;
        if (!descriptionValue) continue;
        result.push(row);
        if (result.length > MAX_ROWS) {
          throw new Error(`Statement exceeds the maximum of ${MAX_ROWS.toLocaleString()} transaction rows.`);
        }
      }
      page.cleanup();
    }

    if (!headerFound || result.length === 0) {
      return await parsePdfWithOcr(filePath, pdf.numPages);
    }
    return result;
  } finally {
    await loadingTask.destroy();
  }
}

export async function extractStatementMetadataText(filePath: string): Promise<string> {
  const extension = path.extname(filePath).toLowerCase();
  const buffer = await readFile(filePath);
  if (extension === ".csv") {
    if (buffer[0] === 0xff && buffer[1] === 0xfe) return new TextDecoder("utf-16le").decode(buffer.subarray(2));
    if (buffer[0] === 0xfe && buffer[1] === 0xff) return new TextDecoder("utf-16be").decode(buffer.subarray(2));
    try { return new TextDecoder("utf-8", { fatal: true }).decode(buffer); }
    catch { return new TextDecoder("windows-1252").decode(buffer); }
  }
  if (extension === ".xlsx" || extension === ".xls") {
    const workbook = XLSX.read(buffer, { type: "buffer", cellDates: false, raw: true, bookVBA: false, bookFiles: false, sheetRows: 100 });
    return workbook.SheetNames.map((name) => {
      const sheet = workbook.Sheets[name];
      return sheet ? XLSX.utils.sheet_to_csv(sheet) : "";
    }).join("\n").slice(0, 50_000);
  }
  if (extension === ".pdf") {
    const loadingTask = getDocument({ data: new Uint8Array(buffer), useSystemFonts: true });
    const pdf = await loadingTask.promise;
    try {
      const pages: string[] = [];
      for (let pageNumber = 1; pageNumber <= Math.min(pdf.numPages, 3); pageNumber += 1) {
        const page = await pdf.getPage(pageNumber);
        const content = await page.getTextContent();
        pages.push(content.items.map((item) => String((item as PdfTextItem).str ?? "")).join(" "));
        page.cleanup();
      }
      return pages.join("\n").slice(0, 50_000);
    } finally {
      await loadingTask.destroy();
    }
  }
  return "";
}

export async function extractStatement(filePath: string): Promise<ExtractedStatement> {
  const extension = path.extname(filePath).toLowerCase();
  let format: ExtractedStatement["format"];
  let rows: RawStatementRow[];

  if (extension === ".csv") {
    format = "CSV";
    rows = await parseCsvFile(filePath);
  } else if (extension === ".xlsx" || extension === ".xls") {
    format = extension === ".xlsx" ? "XLSX" : "XLS";
    rows = await parseExcelFile(filePath);
  } else if (extension === ".pdf") {
    format = "PDF";
    rows = await parsePdfFile(filePath);
  } else {
    throw new Error("Unsupported statement format.");
  }

  return {
    format,
    rows,
    sourceRowCount: rows.length,
    warnings: format === "PDF"
      ? [
          rows.some((row) => row._requiresManualReview === true)
            ? "Scanned PDF OCR was used. Every OCR row is held for manual verification and cannot be imported until corrected or approved."
            : "PDF extraction is layout-dependent. Review the extracted transactions and statement totals before importing.",
        ]
      : [],
  };
}




