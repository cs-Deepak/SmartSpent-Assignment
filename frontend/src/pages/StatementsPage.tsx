import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { AlertCircle, CheckCircle2, Clock3, CloudUpload, FileSpreadsheet, FileText, LoaderCircle, RefreshCw, ShieldCheck, Upload, X } from "lucide-react";
import { apiRequest } from "../lib/api";

type Account = { id: string; name: string; institutionName?: string | null; accountType: string };
type Statement = {
  id: string; originalName: string; fileSize: string;
  detectedInstitution?: string | null; detectedAccountLast4?: string | null; detectedDateFormat?: string | null; detectionConfidence?: string | number | null; detectionStatus?: string; detectionDetails?: { reasons?: string[] } | null;
  status: "UPLOADED" | "PROCESSING" | "REVIEW_REQUIRED" | "COMPLETED" | "FAILED";
  errorMessage?: string | null; uploadedAt: string; totalRows: number;
  acceptedRows: number; rejectedRows: number; duplicateRows: number;
  balanceReconciliationStatus?: string | null; balanceMismatchCount: number;
  account?: { id: string; name: string; accountType: string } | null;
};
type ImportRow = {
  id: string; rowNumber: number; normalizedDate?: string | null; amount?: string | null;
  transactionType?: string | null; description?: string | null; status: string; errorCode?: string | null; errorMessage?: string | null;
};
const labels: Record<string, string> = { UPLOADED: "Uploaded", PROCESSING: "Processing", REVIEW_REQUIRED: "Needs review", COMPLETED: "Imported", FAILED: "Failed", PENDING: "Pending", ACCEPTED: "Approved", REJECTED: "Rejected", DUPLICATE: "Duplicate", IMPORTED: "Imported" };
const bytes = (n: string) => { const v = Number(n); return v < 1048576 ? (v / 1024).toFixed(1) + " KB" : (v / 1048576).toFixed(2) + " MB"; };
const rupees = (n?: string | null) => n ? "₹" + Number(n).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : "—";
const institutionAliases: Record<string, string[]> = {
  "HDFC Bank": ["hdfc"],
  "ICICI Bank": ["icici"],
  "SBI Card": ["sbi card"],
  "State Bank of India": ["state bank of india", "sbi"],
  "Axis Bank": ["axis"],
  "Kotak Mahindra Bank": ["kotak"],
  "Punjab National Bank": ["punjab national bank", "pnb"],
};
function accountsForStatement(statement: Statement, accounts: Account[]) {
  const aliases = institutionAliases[statement.detectedInstitution ?? ""] ?? [];
  if (!aliases.length) return accounts;
  const matches = accounts.filter((account) => {
    const identity = `${account.institutionName ?? ""} ${account.name}`.toLocaleLowerCase("en-IN");
    return aliases.some((alias) => identity.includes(alias));
  });
  return matches;
}

export default function StatementsPage() {
  const input = useRef<HTMLInputElement>(null);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [statements, setStatements] = useState<Statement[]>([]);

  const [statementOverrides, setStatementOverrides] = useState<Record<string, { accountId?: string; dateFormat?: string }>>({});

  const [files, setFiles] = useState<File[]>([]);
  const [uploadProgress, setUploadProgress] = useState({ completed: 0, total: 0 });
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [dragging, setDragging] = useState(false);
  const [active, setActive] = useState<Statement | null>(null);
  const [rows, setRows] = useState<ImportRow[]>([]);
  const [rowsLoading, setRowsLoading] = useState(false);
  const [filter, setFilter] = useState("ALL");
  const [edit, setEdit] = useState<ImportRow | null>(null);
  const [editDate, setEditDate] = useState("");
  const [editAmount, setEditAmount] = useState("");
  const [editType, setEditType] = useState("EXPENSE");
  const [editDescription, setEditDescription] = useState("");
  const [ackOpen, setAckOpen] = useState(false);
  const [ackReason, setAckReason] = useState("");

  const refresh = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    try {
      const results = await Promise.all([apiRequest<{ accounts: Account[] }>("/accounts"), apiRequest<{ statements: Statement[] }>("/statements?limit=50")]);
      const list = results[0].data?.accounts ?? [];
      setAccounts(list);
      setStatements(results[1].data?.statements ?? []);

      setError("");
    } catch (e) { setError(e instanceof Error ? e.message : "Could not load statements."); }
    finally { if (!quiet) setLoading(false); }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => {
    if (!statements.some((s) => s.status === "PROCESSING")) return;
    const timer = window.setInterval(() => void refresh(true), 4000);
    return () => window.clearInterval(timer);
  }, [statements, refresh]);

  const stats = useMemo(() => ({
    total: statements.length,
    processing: statements.filter((s) => s.status === "PROCESSING").length,
    review: statements.filter((s) => s.status === "REVIEW_REQUIRED").length,
    imported: statements.filter((s) => s.status === "COMPLETED").length,
  }), [statements]);

  function chooseFiles(candidates: FileList | File[]) {
    if (uploading) return;
    setError(""); setNotice("");
    const incoming = Array.from(candidates);
    if (!incoming.length) return;
    const accepted: File[] = [];
    const rejected: string[] = [];
    for (const candidate of incoming) {
      const ext = candidate.name.split(".").pop()?.toLowerCase();
      if (!["csv", "xls", "xlsx", "pdf"].includes(ext ?? "")) {
        rejected.push(candidate.name + ": unsupported file type");
        continue;
      }
      if (candidate.size > 15 * 1024 * 1024) {
        rejected.push(candidate.name + ": exceeds 15 MB");
        continue;
      }
      accepted.push(candidate);
    }
    const combined = [...files];
    for (const candidate of accepted) {
      const exists = combined.some((item) => item.name === candidate.name && item.size === candidate.size && item.lastModified === candidate.lastModified);
      if (!exists && combined.length < 10) combined.push(candidate);
      else if (!exists) rejected.push(candidate.name + ": maximum 10 files per batch");
    }
    setFiles(combined);
    if (rejected.length) setError(rejected.join("; "));
  }

  async function upload(event: FormEvent) {
    event.preventDefault();
    if (!files.length) { setError("Choose at least one statement file first."); return; }
    setUploading(true); setError(""); setNotice("");
    setUploadProgress({ completed: 0, total: files.length });
    const failures: string[] = [];
    const failedFiles: File[] = [];
    const batchFiles = [...files];
    let succeeded = 0;
    for (let index = 0; index < batchFiles.length; index += 1) {
      const currentFile = batchFiles[index];
      try {
        const body = new FormData();
        body.append("statement", currentFile);

        await apiRequest<{ statement: Statement }>("/statements/upload", { method: "POST", body });
        succeeded += 1;
      } catch (e) {
        failedFiles.push(currentFile);
        failures.push(currentFile.name + ": " + (e instanceof Error ? e.message : "Upload failed."));
      } finally {
        setUploadProgress({ completed: index + 1, total: batchFiles.length });
      }
    }
    setUploading(false);
    setFiles(failedFiles);
    if (!failedFiles.length && input.current) input.current.value = "";
    if (succeeded) {
      setNotice(succeeded + " of " + batchFiles.length + " statement file(s) uploaded successfully.");
      await refresh(true);
    }
    if (failures.length) setError(failures.join("\n"));
    if (!succeeded && !failures.length) setError("No files were uploaded.");
  }

  async function process(statement: Statement) {
    const selectedAccountId = statementOverrides[statement.id]?.accountId ?? statement.account?.id ?? "";
    const selectedDateFormat = statementOverrides[statement.id]?.dateFormat ?? statement.detectedDateFormat ?? "";
    if (!selectedAccountId) { setError("Select the correct account for " + statement.originalName + " before processing."); return; }
    if (!selectedDateFormat) { setError("Confirm the date format for " + statement.originalName + " before processing."); return; }
    setBusy(statement.id); setError(""); setNotice("");
    try {
      const result = await apiRequest("/statements/" + statement.id + "/process", { method: "POST", body: JSON.stringify({ accountId: selectedAccountId, dateFormat: selectedDateFormat }) });
      setNotice(result.message ?? "Statement queued for processing."); await refresh(true);
    } catch (e) { setError(e instanceof Error ? e.message : "Processing could not start."); }
    finally { setBusy(""); }
  }

  async function review(statement: Statement) {
    setActive(statement); setRows([]); setRowsLoading(true); setFilter("ALL");
    try {
      const results = await Promise.all([
        apiRequest<{ rows: ImportRow[] }>("/statements/" + statement.id + "/rows?limit=100"),
        apiRequest<{ statement: Statement }>("/statements/" + statement.id),
      ]);
      setRows(results[0].data?.rows ?? []);
      if (results[1].data?.statement) setActive(results[1].data.statement);
    } catch (e) { setError(e instanceof Error ? e.message : "Could not load rows."); }
    finally { setRowsLoading(false); }
  }

  function beginEdit(row: ImportRow) {
    setEdit(row);
    setEditDate(row.normalizedDate ? new Date(row.normalizedDate).toISOString().slice(0, 10) : "");
    setEditAmount(row.amount ?? "");
    setEditType(row.transactionType ?? "EXPENSE");
    setEditDescription(row.description ?? "");
  }

  async function saveEdit(event: FormEvent) {
    event.preventDefault();
    if (!active || !edit) return;
    setBusy(edit.id); setError("");
    try {
      await apiRequest("/statements/" + active.id + "/rows/" + edit.id, { method: "PATCH", body: JSON.stringify({ transactionDate: new Date(editDate + "T12:00:00").toISOString(), amount: Number(editAmount), transactionType: editType, description: editDescription }) });
      setEdit(null); await review(active); await refresh(true); setNotice("Statement row updated.");
    } catch (e) { setError(e instanceof Error ? e.message : "Could not update row."); }
    finally { setBusy(""); }
  }

  async function resolvePossibleDuplicate(row: ImportRow, decision: "DUPLICATE" | "KEEP") {
    if (!active) return;
    setBusy(row.id); setError(""); setNotice("");
    try {
      const result = await apiRequest("/statements/" + active.id + "/rows/" + row.id + "/resolve-duplicate", {
        method: "PATCH",
        body: JSON.stringify({ decision }),
      });
      setNotice(result.message ?? (decision === "DUPLICATE" ? "Duplicate confirmed." : "Transaction approved."));
      await review(active);
      await refresh(true);
    } catch (e) { setError(e instanceof Error ? e.message : "Could not resolve this possible duplicate."); }
    finally { setBusy(""); }
  }

  async function acknowledge(event: FormEvent) {
    event.preventDefault();
    if (!active || ackReason.trim().length < 10) return;
    setBusy(active.id); setError("");
    try {
      await apiRequest("/statements/" + active.id + "/confirm-balance", { method: "POST", body: JSON.stringify({ acknowledgeMismatch: true, reason: ackReason.trim() }) });
      setAckOpen(false); setAckReason(""); setActive({ ...active, balanceReconciliationStatus: "OVERRIDDEN" }); await refresh(true);
      setNotice("Balance mismatch acknowledgement saved.");
    } catch (e) { setError(e instanceof Error ? e.message : "Could not acknowledge mismatch."); }
    finally { setBusy(""); }
  }

  async function importRows() {
    if (!active) return;
    setBusy(active.id); setError(""); setNotice("");
    try {
      const result = await apiRequest("/statements/" + active.id + "/import", { method: "POST", body: JSON.stringify({}) });
      setNotice(result.message ?? "Approved rows imported."); setActive(null); await refresh(true);
    } catch (e) { setError(e instanceof Error ? e.message : "Import failed."); }
    finally { setBusy(""); }
  }

  const filteredRows = rows.filter((r) => filter === "ALL" || r.status === filter);
  const mismatch = active?.balanceReconciliationStatus === "MISMATCH";

  return <div className="statements-page">
    <header className="statements-heading">
      <div><span className="preview-kicker">DOCUMENT CENTRE</span><h1>Statements</h1><p>Upload, review and import your bank or credit-card transactions.</p></div>
      <button className="secondary-action" onClick={() => void refresh()}><RefreshCw size={15} /> Refresh</button>
    </header>

    <div className="statement-stats">
      <div className="statement-stat"><span>Total statements</span><strong>{stats.total}</strong><FileText /></div>
      <div className="statement-stat"><span>Processing</span><strong>{stats.processing}</strong><Clock3 /></div>
      <div className="statement-stat"><span>Needs review</span><strong>{stats.review}</strong><AlertCircle /></div>
      <div className="statement-stat"><span>Imported</span><strong>{stats.imported}</strong><CheckCircle2 /></div>
    </div>

    {error && <div className="statement-alert error"><AlertCircle size={17} />{error}<button onClick={() => setError("")}><X size={15} /></button></div>}
    {notice && <div className="statement-alert success"><CheckCircle2 size={17} />{notice}<button onClick={() => setNotice("")}><X size={15} /></button></div>}

    <div className="statement-content-grid">
      <section className="statement-panel upload-panel">
        <div className="panel-heading"><div><h2>Upload statement</h2><p>Add multiple files. SmartSpend detects each bank and date format independently.</p></div><span className="panel-icon"><CloudUpload size={19} /></span></div>
        <form onSubmit={upload}>
          <div className={"statement-dropzone" + (dragging ? " dragging" : "")}
            onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => { e.preventDefault(); setDragging(false); chooseFiles(e.dataTransfer.files); }}>
            <input ref={input} type="file" accept=".csv,.xls,.xlsx,.pdf" multiple disabled={uploading} onChange={(e) => { if (e.target.files) chooseFiles(e.target.files); e.currentTarget.value = ""; }} />
            <span className="upload-cloud-icon"><Upload size={23} /></span>
            <strong>Drag and drop multiple files here</strong><span className="dropzone-muted">or</span>
            <button type="button" className="browse-button" disabled={uploading} onClick={() => input.current?.click()}>Browse files</button>
            <small>CSV, XLS, XLSX or PDF · Up to 10 files · 15 MB each</small>
          </div>
          {files.length > 0 && <div className="selected-files-list">
            <div className="selected-files-heading"><strong>{files.length} file(s) selected</strong><button type="button" disabled={uploading} onClick={() => setFiles([])}>Clear all</button></div>
            {files.map((selectedFile, index) => <div className="selected-file" key={selectedFile.name + selectedFile.size + selectedFile.lastModified}><FileSpreadsheet size={19} /><div><strong>{selectedFile.name}</strong><small>{bytes(String(selectedFile.size))}</small></div><button type="button" disabled={uploading} aria-label={"Remove " + selectedFile.name} onClick={() => setFiles((current) => current.filter((_, itemIndex) => itemIndex !== index))}><X size={16} /></button></div>)}
            {uploading && <small className="upload-progress-text">Uploading {uploadProgress.completed} of {uploadProgress.total} files…</small>}
          </div>}
          <div className="inline-hint"><ShieldCheck size={15} /> Each file is detected independently. If its account or date format cannot be confirmed, choose those details on that file's row before processing.</div>
          {!accounts.length && <div className="inline-hint"><AlertCircle size={15} /> Add at least one account before uploading statements.</div>}
          <button className="upload-submit" type="submit" disabled={uploading || !files.length || !accounts.length}>{uploading ? <><LoaderCircle className="spin" size={17} /> Uploading {uploadProgress.completed}/{uploadProgress.total}...</> : <><Upload size={16} /> Upload {files.length ? files.length + " statements" : "statements"}</>}</button>
        </form>
        <div className="upload-security"><ShieldCheck size={15} /> Your files are private. Duplicate files are detected automatically.</div>
      </section>

      <section className="statement-panel guide-panel">
        <div className="panel-heading"><div><h2>How it works</h2><p>Your statement stays under your control.</p></div></div>
        <div className="workflow-list">
          <div className="workflow-step"><span>01</span><div><strong>Upload your file</strong><p>Confirm account and date only when automatic detection needs your help.</p></div></div>
          <div className="workflow-step"><span>02</span><div><strong>Process transactions</strong><p>SmartSpend extracts and checks transaction rows in the background.</p></div></div>
          <div className="workflow-step"><span>03</span><div><strong>Review and correct</strong><p>Check dates, amounts, duplicates and running-balance warnings.</p></div></div>
          <div className="workflow-step"><span>04</span><div><strong>Import when ready</strong><p>Only approved rows are added to your transaction history.</p></div></div>
        </div>
        <div className="guide-note"><ShieldCheck size={17} /><span>Nothing is added to transactions until you review and import it.</span></div>
      </section>
    </div>

    <section className="statement-panel history-panel">
      <div className="panel-heading history-heading"><div><h2>Statement history</h2><p>Track processing status and revisit statements.</p></div><span className="history-count">{statements.length} files</span></div>
      <div className="statement-table-wrap"><table className="statement-table"><thead><tr><th>FILE</th><th>ACCOUNT</th><th>UPLOADED</th><th>ROWS</th><th>STATUS</th><th /></tr></thead><tbody>
        {loading ? <tr><td colSpan={6} className="table-empty"><LoaderCircle className="spin" /> Loading statements...</td></tr> :
          !statements.length ? <tr><td colSpan={6} className="table-empty"><FileText size={22} /><strong>No statements yet</strong><span>Upload your first bank statement above.</span></td></tr> :
          statements.map((s) => <tr key={s.id}>
            <td><div className="statement-file-cell"><span className="file-type-icon">{s.originalName.toLowerCase().endsWith(".pdf") ? <FileText size={18} /> : <FileSpreadsheet size={18} />}</span><div><strong>{s.originalName}</strong><small>{bytes(s.fileSize)}</small>{s.status === "FAILED" && s.errorMessage && <small className="statement-failure-reason" title={s.errorMessage}>{s.errorMessage}</small>}</div></div></td>
            <td>
              {(s.status === "UPLOADED" || s.status === "FAILED") ? <div className="statement-setup-cell">
                <div className="statement-detected-provider">
                  <strong>{s.detectedInstitution ?? "Bank/provider not detected"}</strong>
                  {s.detectedAccountLast4 && <small>Account ending ···· {s.detectedAccountLast4}</small>}
                  <span className={"detection-badge " + (s.detectionStatus === "AUTO_MATCHED" ? "is-matched" : "needs-confirmation")}>{s.detectionStatus === "AUTO_MATCHED" ? "Auto-detected" : "Confirmation needed"}</span>
                </div>
                <label className="statement-select-field"><span>Account to use</span>
                  <select aria-label={`Account for ${s.originalName}`} value={statementOverrides[s.id]?.accountId ?? (s.detectionStatus === "AUTO_MATCHED" ? s.account?.id ?? "" : "")} onChange={(e) => setStatementOverrides((old) => ({ ...old, [s.id]: { ...old[s.id], accountId: e.target.value } }))}>
                    <option value="">Choose a saved account</option>
                    {accountsForStatement(s, accounts).map((a) => <option key={a.id} value={a.id}>{a.name} · {a.accountType.replaceAll("_", " ")}</option>)}
                  </select>
                </label>
                {s.detectedInstitution && institutionAliases[s.detectedInstitution] && accountsForStatement(s, accounts).length === 0 && <small className="statement-account-warning">No saved account matches {s.detectedInstitution}. Add the correct account before processing.</small>}
                <label className="statement-select-field"><span>Statement date format</span>
                  <select aria-label={`Date format for ${s.originalName}`} value={statementOverrides[s.id]?.dateFormat ?? s.detectedDateFormat ?? ""} onChange={(e) => setStatementOverrides((old) => ({ ...old, [s.id]: { ...old[s.id], dateFormat: e.target.value } }))}>
                    <option value="">Choose date format</option><option value="DMY">DD/MM/YYYY (India)</option><option value="MDY">MM/DD/YYYY</option><option value="YMD">YYYY-MM-DD</option>
                  </select>
                </label>
                {s.detectionDetails?.reasons?.map((reason, i) => <small className="statement-failure-reason" key={i}>{reason}</small>)}
              </div> : <div className="statement-account-summary">
                <strong>{s.account?.name ?? s.detectedInstitution ?? "Not detected"}</strong>
                {s.detectedAccountLast4 && <small>···· {s.detectedAccountLast4}</small>}
              </div>}
            </td><td>{new Date(s.uploadedAt).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" })}</td>
            <td>{s.totalRows || "—"}</td><td><span className={"status-pill status-" + s.status.toLowerCase()}>{s.status === "PROCESSING" && <LoaderCircle className="spin" size={12} />}{labels[s.status]}</span></td>
            <td>{s.status === "UPLOADED" || s.status === "FAILED" ? <button className="small-primary" disabled={busy === s.id} onClick={() => void process(s)}>{busy === s.id ? "Starting..." : "Process"}</button> : s.status === "REVIEW_REQUIRED" ? <button className="small-primary" onClick={() => void review(s)}>Review</button> : s.status === "COMPLETED" ? <span className="completed-action">✓ Imported</span> : <span className="muted-action">In progress</span>}</td>
          </tr>)}
      </tbody></table></div>
    </section>

    {active && <div className="review-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) setActive(null); }}>
      <section className="review-drawer" role="dialog" aria-modal="true" aria-label="Statement review">
        <div className="review-header"><div><span className="preview-kicker">STATEMENT REVIEW</span><h2>{active.originalName}</h2><p>{active.account?.name ?? "Account"} · {active.totalRows} extracted rows</p></div><button className="icon-close" onClick={() => setActive(null)}><X size={19} /></button></div>
        <div className="review-summary"><div><span>Approved</span><strong>{active.acceptedRows}</strong></div><div><span>Rejected</span><strong>{active.rejectedRows}</strong></div><div><span>Duplicates</span><strong>{active.duplicateRows}</strong></div><div><span>Balance check</span><strong>{active.balanceReconciliationStatus ?? "Pending"}</strong></div></div>
        {mismatch && <div className="mismatch-banner"><AlertCircle size={18} /><div><strong>Running balance mismatch detected</strong><p>Review rows. Import remains blocked until you acknowledge this mismatch.</p></div><button onClick={() => setAckOpen(true)}>Acknowledge</button></div>}
        <div className="review-toolbar"><strong>Extracted transactions</strong><select value={filter} onChange={(e) => setFilter(e.target.value)}><option value="ALL">All rows</option><option value="PENDING">Pending</option><option value="ACCEPTED">Approved</option><option value="REJECTED">Rejected</option><option value="DUPLICATE">Duplicates</option><option value="IMPORTED">Imported</option></select></div>
        {rowsLoading ? <div className="review-loading"><LoaderCircle className="spin" /> Loading rows...</div> : <div className="review-table-wrap"><table className="review-table"><thead><tr><th>DATE</th><th>DESCRIPTION</th><th>TYPE</th><th>AMOUNT</th><th>STATUS</th><th /></tr></thead><tbody>
          {!filteredRows.length ? <tr><td colSpan={6} className="table-empty">No rows in this filter.</td></tr> : filteredRows.map((r) => <tr key={r.id}><td>{r.normalizedDate ? new Date(r.normalizedDate).toLocaleDateString("en-IN") : "—"}</td><td><strong>{r.description ?? "—"}</strong>{r.errorMessage && <small className="row-error">{r.errorMessage}</small>}</td><td>{r.transactionType ?? "—"}</td><td>{rupees(r.amount)}</td><td><span className={"status-pill status-" + r.status.toLowerCase()}>{labels[r.status] ?? r.status}</span></td><td>{r.errorCode === "POSSIBLE_DUPLICATE" ? <div className="row-resolve-actions"><button className="row-edit-button" disabled={busy === r.id} onClick={() => void resolvePossibleDuplicate(r, "DUPLICATE")}>Confirm duplicate</button><button className="row-edit-button" disabled={busy === r.id} onClick={() => void resolvePossibleDuplicate(r, "KEEP")}>Keep both</button></div> : ["PENDING", "ACCEPTED", "REJECTED"].includes(r.status) && <button className="row-edit-button" onClick={() => beginEdit(r)}>Edit</button>}</td></tr>)}
        </tbody></table></div>}
        <div className="review-footer"><span>Only approved rows are imported. Pending rows stay out of transaction history.</span><button className="upload-submit review-import" disabled={busy === active.id || mismatch || active.acceptedRows === 0} onClick={() => void importRows()}>{busy === active.id ? "Importing..." : "Import approved rows"}</button></div>
      </section>
    </div>}

    {edit && <div className="modal-backdrop"><form className="edit-row-modal" onSubmit={saveEdit}>
      <div className="modal-heading"><div><span className="preview-kicker">CORRECT TRANSACTION</span><h3>Edit statement row</h3></div><button type="button" className="icon-close" onClick={() => setEdit(null)}><X size={18} /></button></div>
      <label>Date<input type="date" value={editDate} onChange={(e) => setEditDate(e.target.value)} required /></label>
      <label>Description<input value={editDescription} onChange={(e) => setEditDescription(e.target.value)} maxLength={500} required /></label>
      <div className="edit-two-cols"><label>Amount (INR)<input type="number" min="0.01" step="0.01" value={editAmount} onChange={(e) => setEditAmount(e.target.value)} required /></label><label>Type<select value={editType} onChange={(e) => setEditType(e.target.value)}><option>EXPENSE</option><option>INCOME</option><option>TRANSFER</option><option>REFUND</option><option>REVERSAL</option></select></label></div>
      <button className="upload-submit" type="submit" disabled={busy === edit.id}>{busy === edit.id ? "Saving..." : "Save correction"}</button>
    </form></div>}

    {ackOpen && <div className="modal-backdrop"><form className="edit-row-modal" onSubmit={acknowledge}>
      <div className="modal-heading"><div><span className="preview-kicker">BALANCE OVERRIDE</span><h3>Acknowledge mismatch</h3></div><button type="button" className="icon-close" onClick={() => setAckOpen(false)}><X size={18} /></button></div>
      <p className="modal-description">Confirm that you reviewed the balance mismatch. This acknowledgement is saved in the audit details.</p>
      <label>Reason for acknowledgement<textarea value={ackReason} onChange={(e) => setAckReason(e.target.value)} minLength={10} maxLength={500} rows={4} placeholder="Explain why you are accepting this mismatch..." required /></label>
      <button className="upload-submit" type="submit" disabled={busy === active?.id || ackReason.trim().length < 10}>{busy === active?.id ? "Saving..." : "Confirm acknowledgement"}</button>
    </form></div>}
  </div>;
}




