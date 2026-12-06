import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import {
  ArrowDownLeft, ArrowUpRight, ArrowLeftRight, Plus, Search, SlidersHorizontal,
  Pencil, Trash2, X, RefreshCw, CalendarDays, ReceiptText, Download, CheckSquare,
} from "lucide-react";
import { apiRequest } from "../lib/api";
import PageSkeleton from "../components/PageSkeleton";
import { toast } from "sonner";
import "../transactions.css";

type Account = { id: string; name: string; accountType: string; currency: string };
type Category = { id: string; name: string; type: "INCOME" | "EXPENSE" };
type Transaction = {
  id: string; type: "INCOME" | "EXPENSE" | "TRANSFER" | "REFUND" | "REVERSAL";
  amount: string; currency: string; description: string; transactionDate: string;
  merchant?: string | null; notes?: string | null;
  account: { id: string; name: string; accountType: string };
  category: { id: string; name: string; type: string } | null;
};
type TxResponse = { transactions: Transaction[]; summary: { transferTotal: number }; pagination: { page: number; limit: number; total: number; totalPages: number } };
type FormState = {
  accountId: string; destinationAccountId: string; categoryId: string; type: "INCOME" | "EXPENSE" | "TRANSFER" | "REFUND" | "REVERSAL";
  amount: string; description: string; transactionDate: string; merchant: string; notes: string;
};
const emptyForm = (): FormState => ({
  accountId: "", destinationAccountId: "", categoryId: "", type: "EXPENSE",
  amount: "", description: "", transactionDate: new Date().toISOString().slice(0, 10), merchant: "", notes: "",
});
const money = (value: string | number, currency = "INR") => new Intl.NumberFormat("en-IN", { style: "currency", currency, maximumFractionDigits: 2 }).format(Number(value || 0));
const dateText = (value: string) => new Intl.DateTimeFormat("en-IN", { day: "2-digit", month: "short", year: "numeric" }).format(new Date(value));

export default function TransactionsPage() {
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [pagination, setPagination] = useState({ page: 1, limit: 20, total: 0, totalPages: 0 });
  const [transferTotal, setTransferTotal] = useState(0);
  const [typeFilter, setTypeFilter] = useState("");
  const [accountFilter, setAccountFilter] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [bulkCategoryId, setBulkCategoryId] = useState("");
  const [bulkSaving, setBulkSaving] = useState(false);
  const [exportingFormat, setExportingFormat] = useState<"csv" | "xlsx" | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<Transaction | null>(null);
  const [form, setForm] = useState<FormState>(emptyForm());
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");

  const loadOptions = useCallback(async () => {
    const [accountResult, categoryResult] = await Promise.all([
      apiRequest<{ accounts: Account[] }>("/accounts"),
      apiRequest<{ categories: Category[] }>("/categories"),
    ]);
    setAccounts(accountResult.data?.accounts ?? []);
    setCategories(categoryResult.data?.categories ?? []);
  }, []);

  const buildFilterParams = useCallback((extra: Record<string, string> = {}) => {
    const params = new URLSearchParams(extra);
    if (typeFilter) params.set("type", typeFilter);
    if (accountFilter) params.set("accountId", accountFilter);
    if (categoryFilter) params.set("categoryId", categoryFilter);
    if (from) params.set("from", new Date(from + "T00:00:00").toISOString());
    if (to) params.set("to", new Date(to + "T23:59:59.999").toISOString());
    if (debouncedSearch.trim()) params.set("search", debouncedSearch.trim());
    return params;
  }, [typeFilter, accountFilter, categoryFilter, from, to, debouncedSearch]);

  const loadTransactions = useCallback(async (page = pagination.page) => {
    setLoading(true);
    setError("");
    const params = buildFilterParams({ page: String(page), limit: "20" });
    try {
      const result = await apiRequest<TxResponse>(`/transactions?${params.toString()}`);
      if (result.data) {
        setTransactions(result.data.transactions);
        setTransferTotal(result.data.summary?.transferTotal ?? 0);
        setPagination(result.data.pagination);
        setSelectedIds([]);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Transactions load nahi ho paye.");
    } finally {
      setLoading(false);
    }
  }, [pagination.page, buildFilterParams]);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedSearch(search), 250);
    return () => window.clearTimeout(timer);
  }, [search]);

  useEffect(() => { loadOptions().catch((err: unknown) => setError(err instanceof Error ? err.message : "Unable to load account and category options.")); }, [loadOptions]);
  useEffect(() => { loadTransactions(1); }, [typeFilter, accountFilter, categoryFilter, from, to, debouncedSearch]); // eslint-disable-line react-hooks/exhaustive-deps

  const visibleTransactions = useMemo(() => {
    const term = search.trim().toLowerCase();
    if (!term) return transactions;
    return transactions.filter((item) => [item.description, item.merchant ?? "", item.account.name, item.category?.name ?? ""].join(" ").toLowerCase().includes(term));
  }, [transactions, search]);

  const filteredTotals = useMemo(() => visibleTransactions.reduce((sum, item) => {
    const amount = Number(item.amount);
    if (item.type === "INCOME") sum.income += amount;
    if (item.type === "EXPENSE") sum.expense += amount;
    return sum;
  }, { income: 0, expense: 0 }), [visibleTransactions]);

  const isLocalSearchPending = search.trim() !== debouncedSearch.trim();
  const displayTotalCount = isLocalSearchPending ? visibleTransactions.length : pagination.total;
  const displayFromCount = displayTotalCount === 0 ? 0 : isLocalSearchPending ? 1 : (pagination.page - 1) * pagination.limit + 1;
  const displayToCount = isLocalSearchPending ? visibleTransactions.length : Math.min(pagination.page * pagination.limit, pagination.total);

  const selectableIds = useMemo(
    () => visibleTransactions.filter((item) => item.type !== "TRANSFER").map((item) => item.id),
    [visibleTransactions]
  );
  const allSelectableChecked = selectableIds.length > 0 && selectableIds.every((id) => selectedIds.includes(id));

  function toggleSelectAll() {
    if (allSelectableChecked) {
      setSelectedIds([]);
    } else {
      setSelectedIds(selectableIds);
    }
  }

  function toggleSelectRow(id: string) {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]));
  }

  async function applyBulkRecategorize() {
    if (!selectedIds.length) return;
    setBulkSaving(true);
    try {
      const result = await apiRequest<{ updatedCount: number }>("/transactions/bulk-category", {
        method: "PATCH",
        body: JSON.stringify({
          transactionIds: selectedIds,
          categoryId: bulkCategoryId || null,
        }),
      });
      toast.success(`Updated category for ${result.data?.updatedCount ?? selectedIds.length} transaction(s).`);
      setSelectedIds([]);
      await loadTransactions(pagination.page);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not update selected transactions.");
    } finally {
      setBulkSaving(false);
    }
  }

  async function exportTransactions(format: "csv" | "xlsx") {
    setExportingFormat(format);
    try {
      const params = buildFilterParams({ format });
      const token = localStorage.getItem("smartspend_token");
      const response = await fetch(`/api/transactions/export?${params.toString()}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!response.ok) throw new Error(`Export failed (${response.status}).`);
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `smartspend-transactions.${format}`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      toast.success(`Exported transactions as ${format.toUpperCase()}.`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not export transactions.");
    } finally {
      setExportingFormat(null);
    }
  }

  function openCreate() {
    setEditing(null);
    setForm({ ...emptyForm(), accountId: accounts[0]?.id ?? "" });
    setNotice("");
    setModalOpen(true);
  }
  function openEdit(item: Transaction) {
    if (item.type === "TRANSFER") return;
    setEditing(item);
    setForm({
      ...emptyForm(), accountId: item.account.id, categoryId: item.category?.id ?? "",
      type: item.type, amount: item.amount, description: item.description,
      transactionDate: new Date(item.transactionDate).toISOString().slice(0, 10),
      merchant: item.merchant ?? "", notes: item.notes ?? "",
    });
    setNotice("");
    setModalOpen(true);
  }
  async function submitForm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setNotice("");
    const payload: Record<string, unknown> = {
      accountId: form.accountId, type: form.type, amount: Number(form.amount),
      currency: accounts.find((item) => item.id === form.accountId)?.currency ?? "INR",
      description: form.description, transactionDate: new Date(form.transactionDate + "T12:00:00").toISOString(),
      merchant: form.merchant || null, notes: form.notes || null,
    };
    if (form.type === "TRANSFER") payload.destinationAccountId = form.destinationAccountId;
    else payload.categoryId = form.categoryId || null;
    try {
      if (editing) await apiRequest(`/transactions/${editing.id}`, { method: "PATCH", body: JSON.stringify({
        categoryId: form.categoryId || null, amount: Number(form.amount), description: form.description,
        transactionDate: new Date(form.transactionDate + "T12:00:00").toISOString(),
        merchant: form.merchant || null, notes: form.notes || null,
      }) });
      else await apiRequest("/transactions", { method: "POST", body: JSON.stringify(payload) });
      setModalOpen(false);
      await loadTransactions(1);
      toast.success(editing ? "Transaction updated." : "Transaction added.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not save transaction.");
    } finally {
      setSaving(false);
    }
  }
  async function deleteTransaction(item: Transaction) {
    const message = item.type === "TRANSFER"
      ? "This is a linked transfer. Both sides of the transfer will be deleted. Continue?"
      : "Delete this transaction? This action cannot be undone.";
    if (!window.confirm(message)) return;
    try {
      await apiRequest(`/transactions/${item.id}`, { method: "DELETE" });
      await loadTransactions(pagination.page);
      toast.success("Transaction deleted.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not delete transaction.");
    }
  }

  return (
    <div className="transactions-page">
      <div className="transactions-heading">
        <div><span className="preview-kicker">MONEY MOVEMENT</span><h1>Transactions</h1><p>Track and manage every income, expense and transfer.</p></div>
        <div className="tx-heading-actions">
          <button className="tx-secondary-btn" type="button" disabled={exportingFormat !== null} onClick={() => void exportTransactions("csv")}>
            <Download size={14} /> {exportingFormat === "csv" ? "Exporting…" : "Export CSV"}
          </button>
          <button className="tx-secondary-btn" type="button" disabled={exportingFormat !== null} onClick={() => void exportTransactions("xlsx")}>
            <Download size={14} /> {exportingFormat === "xlsx" ? "Exporting…" : "Export Excel"}
          </button>
          <button className="transaction-primary-btn" onClick={openCreate} type="button"><Plus size={16} /> Add transaction</button>
        </div>
      </div>

      <div className="transaction-summary">
        <div><span>Income on this page</span><strong className="tx-income">{money(filteredTotals.income)}</strong></div>
        <div><span>Expenses on this page</span><strong className="tx-expense">{money(filteredTotals.expense)}</strong></div>
        <div><span>Transfers (unique)</span><strong className="tx-neutral">{money(transferTotal)}</strong></div>
        <div><span>Ledger entries</span><strong>{displayTotalCount}</strong></div>
      </div>

      {error && <div className="tx-error" role="alert">{error}<button type="button" onClick={() => loadTransactions(1)}><RefreshCw size={13} /> Retry</button></div>}

      <section className="transactions-panel">
        <div className="transactions-toolbar">
          <div className="tx-search"><Search size={15} /><input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search description, merchant or account..." /></div>
          <div className="tx-filters"><SlidersHorizontal size={15} />
            <select value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)} aria-label="Filter transaction type">
              <option value="">All types</option><option value="INCOME">Income</option><option value="EXPENSE">Expense</option><option value="TRANSFER">Transfer</option><option value="REFUND">Refund</option><option value="REVERSAL">Reversal</option>
            </select>
            <select value={accountFilter} onChange={(e) => setAccountFilter(e.target.value)} aria-label="Filter account">
              <option value="">All accounts</option>{accounts.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
            <select value={categoryFilter} onChange={(e) => setCategoryFilter(e.target.value)} aria-label="Filter category">
              <option value="">All categories</option>
              <option value="UNCATEGORIZED">Uncategorized</option>
              {categories.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          </div>
        </div>
        <div className="tx-date-filters"><label><CalendarDays size={13} /> From <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label><label>To <input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label></div>

        {selectedIds.length > 0 && (
          <div className="tx-bulk-bar">
            <strong><CheckSquare size={14} style={{ verticalAlign: "-2px", marginRight: 6 }} />{selectedIds.length} selected</strong>
            <div className="tx-bulk-controls">
              <select value={bulkCategoryId} onChange={(e) => setBulkCategoryId(e.target.value)} aria-label="Bulk category">
                <option value="">Uncategorized</option>
                {categories.map((item) => <option key={item.id} value={item.id}>{item.name} ({item.type === "INCOME" ? "Income" : "Expense"})</option>)}
              </select>
              <button className="transaction-primary-btn" type="button" disabled={bulkSaving} onClick={() => void applyBulkRecategorize()}>
                {bulkSaving ? "Updating…" : "Bulk recategorize"}
              </button>
              <button className="tx-secondary-btn" type="button" disabled={bulkSaving} onClick={() => setSelectedIds([])}>Clear</button>
            </div>
          </div>
        )}

        {loading ? <PageSkeleton variant="table" rows={7} /> : visibleTransactions.length ? (
          <div className="tx-table-wrap"><table className="tx-table"><thead><tr><th className="tx-checkbox-col"><input type="checkbox" aria-label="Select all transactions on this page" checked={allSelectableChecked} disabled={!selectableIds.length} onChange={toggleSelectAll} /></th><th>DESCRIPTION</th><th>ACCOUNT</th><th>CATEGORY</th><th>DATE</th><th>AMOUNT</th><th /></tr></thead>
            <tbody>{visibleTransactions.map((item) => {
              const positive = item.type === "INCOME" || item.type === "REFUND" || item.type === "REVERSAL";
              const isTransfer = item.type === "TRANSFER";
              return <tr key={item.id}>
                <td className="tx-checkbox-col">
                  <input
                    type="checkbox"
                    aria-label={`Select ${item.description}`}
                    checked={selectedIds.includes(item.id)}
                    disabled={isTransfer}
                    title={isTransfer ? "Transfers cannot be recategorized" : "Select for bulk action"}
                    onChange={() => toggleSelectRow(item.id)}
                  />
                </td>
                <td><div className="tx-description"><span className={positive ? "tx-type-icon positive" : isTransfer ? "tx-type-icon transfer" : "tx-type-icon negative"}>{positive ? <ArrowDownLeft size={15} /> : isTransfer ? <ArrowLeftRight size={15} /> : <ArrowUpRight size={15} />}</span><span><strong>{item.description}</strong><small>{item.merchant || item.type}</small></span></div></td>
                <td>{item.account.name}</td><td>{item.category?.name ?? (isTransfer ? "Internal transfer" : "—")}</td><td>{dateText(item.transactionDate)}</td>
                <td className={positive ? "tx-income" : isTransfer ? "tx-neutral" : "tx-expense"}>{positive ? "+" : isTransfer ? "↔ " : "−"}{money(item.amount, item.currency)}</td>
                <td><div className="tx-row-actions"><button type="button" title={isTransfer ? "Linked transfers cannot be edited individually" : "Edit transaction"} disabled={isTransfer} onClick={() => openEdit(item)}><Pencil size={14} /></button><button type="button" title="Delete transaction" onClick={() => deleteTransaction(item)}><Trash2 size={14} /></button></div></td>
              </tr>;
            })}</tbody></table></div>
        ) : <div className="tx-empty"><ReceiptText size={23} /><strong>No transactions found</strong><span>Try changing filters or add your first transaction.</span></div>}

        <div className="tx-pagination"><span>Showing {displayFromCount}–{displayToCount} of {displayTotalCount}</span><div><button type="button" disabled={pagination.page <= 1 || loading} onClick={() => loadTransactions(pagination.page - 1)}>Previous</button><span>Page {pagination.page} / {Math.max(1, pagination.totalPages)}</span><button type="button" disabled={pagination.page >= pagination.totalPages || loading} onClick={() => loadTransactions(pagination.page + 1)}>Next</button></div></div>
      </section>

      {modalOpen && <div className="tx-modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) setModalOpen(false); }}>
        <form className="tx-modal" onSubmit={submitForm}>
          <div className="tx-modal-heading"><div><span className="preview-kicker">{editing ? "UPDATE RECORD" : "NEW RECORD"}</span><h2>{editing ? "Edit transaction" : "Add transaction"}</h2></div><button type="button" onClick={() => setModalOpen(false)} aria-label="Close"><X size={18} /></button></div>
          {notice && <p className="tx-modal-error">{notice}</p>}
          <div className="tx-form-grid">
            <label>Transaction type<select value={form.type} disabled={!!editing} onChange={(e) => setForm({ ...form, type: e.target.value as FormState["type"], categoryId: "" })}><option value="EXPENSE">Expense</option><option value="INCOME">Income</option><option value="TRANSFER">Transfer</option><option value="REFUND">Refund</option><option value="REVERSAL">Reversal</option></select></label>
            <label>Amount (₹)<input type="number" min="0.01" step="0.01" required value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} placeholder="0.00" /></label>
            <label>{form.type === "TRANSFER" ? "From account" : "Account"}<select required value={form.accountId} onChange={(e) => setForm({ ...form, accountId: e.target.value })}><option value="">Select account</option>{accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select></label>
            {form.type === "TRANSFER" ? <label>To account<select required value={form.destinationAccountId} onChange={(e) => setForm({ ...form, destinationAccountId: e.target.value })}><option value="">Select destination</option>{accounts.filter((a) => a.id !== form.accountId).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select></label> : <label>Category<select value={form.categoryId} onChange={(e) => setForm({ ...form, categoryId: e.target.value })}><option value="">Uncategorized</option>{categories.filter((c) => c.type === (form.type === "INCOME" ? "INCOME" : "EXPENSE")).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>}
            <label>Description<input required maxLength={500} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} placeholder="e.g. Grocery shopping" /></label>
            <label>Date<input type="date" required value={form.transactionDate} onChange={(e) => setForm({ ...form, transactionDate: e.target.value })} /></label>
            <label>Merchant (optional)<input maxLength={150} value={form.merchant} onChange={(e) => setForm({ ...form, merchant: e.target.value })} placeholder="Merchant name" /></label>
            <label className="tx-full-field">Notes (optional)<textarea rows={2} maxLength={2000} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} placeholder="Add a note..." /></label>
          </div>
          <div className="tx-modal-footer"><button className="tx-cancel-btn" type="button" onClick={() => setModalOpen(false)}>Cancel</button><button className="transaction-primary-btn" type="submit" disabled={saving || !accounts.length}>{saving ? "Saving…" : editing ? "Save changes" : "Add transaction"}</button></div>
          {!accounts.length && <p className="tx-modal-error">Add an account before recording transactions.</p>}
        </form>
      </div>}
    </div>
  );
}
