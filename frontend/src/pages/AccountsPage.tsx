import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Wallet, CreditCard, Banknote, Smartphone, Plus, Pencil, Power, RefreshCw, X, Landmark } from "lucide-react";
import { apiRequest } from "../lib/api";
import PageSkeleton from "../components/PageSkeleton";
import { toast } from "sonner";
import "../accounts.css";

type Account = {
  id: string; name: string; institutionName?: string | null; accountType: "BANK" | "CREDIT_CARD" | "CASH" | "WALLET" | "OTHER";
  accountNumberLast4?: string | null; currency: string; openingBalance: string; trackedBalance: number; isActive: boolean; createdAt: string;
};
type FormState = { name: string; institutionName: string; accountType: Account["accountType"]; accountNumberLast4: string; currency: string; openingBalance: string };
const blankForm = (): FormState => ({ name: "", institutionName: "", accountType: "BANK", accountNumberLast4: "", currency: "INR", openingBalance: "0" });
const money = (amount: number, currency = "INR") => new Intl.NumberFormat("en-IN", { style: "currency", currency, maximumFractionDigits: 2 }).format(amount);
const types = [
  { value: "BANK", label: "Bank account", icon: Landmark },
  { value: "CREDIT_CARD", label: "Credit card", icon: CreditCard },
  { value: "CASH", label: "Cash", icon: Banknote },
  { value: "WALLET", label: "Digital wallet", icon: Smartphone },
  { value: "OTHER", label: "Other", icon: Wallet },
] as const;

export default function AccountsPage() {
  const [accounts, setAccounts] = useState<Account[]>([]);

  // Include deactivated accounts by default so they remain visible with an Inactive status.
  const [showInactive, setShowInactive] = useState(true);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<Account | null>(null);
  const [form, setForm] = useState<FormState>(blankForm());
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true); setError("");
    try {
      const accountResult = await apiRequest<{ accounts: Account[] }>(`/accounts?activeOnly=${showInactive ? "false" : "true"}`);
      setAccounts(accountResult.data?.accounts ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Accounts load nahi ho paye.");
    } finally { setLoading(false); }
  }, [showInactive]);

  useEffect(() => { load(); }, [load]);

  const activeAccounts = accounts.filter((item) => item.isActive);
  const totalBalance = activeAccounts.reduce((sum, account) => sum + account.trackedBalance, 0);

  function openCreate() { setEditing(null); setForm(blankForm()); setNotice(""); setModalOpen(true); }
  function openEdit(account: Account) {
    setEditing(account);
    setForm({ name: account.name, institutionName: account.institutionName ?? "", accountType: account.accountType, accountNumberLast4: account.accountNumberLast4 ?? "", currency: account.currency, openingBalance: String(account.openingBalance) });
    setNotice(""); setModalOpen(true);
  }
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setSaving(true); setNotice("");
    const payload = { ...form, institutionName: form.institutionName || undefined, accountNumberLast4: form.accountNumberLast4 || undefined, openingBalance: Number(form.openingBalance) };
    try {
      if (editing) await apiRequest(`/accounts/${editing.id}`, { method: "PATCH", body: JSON.stringify(payload) });
      else await apiRequest("/accounts", { method: "POST", body: JSON.stringify(payload) });
      setModalOpen(false); toast.success(editing ? "Account updated successfully." : "Account added successfully."); await load();
    } catch (err) { toast.error(err instanceof Error ? err.message : "Could not save account."); }
    finally { setSaving(false); }
  }
  async function deactivate(account: Account) {
    if (!window.confirm(`Deactivate "${account.name}"? Existing transactions and statements will be kept.`)) return;
    try {
      await apiRequest(`/accounts/${account.id}`, { method: "DELETE" });
      toast.success("Account deactivated. Historical records are preserved."); await load();
    } catch (err) { toast.error(err instanceof Error ? err.message : "Could not deactivate account."); }
  }

  async function activate(account: Account) {
    if (!window.confirm(`Activate "${account.name}" again? It will be included in active account balances.`)) return;
    try {
      await apiRequest(`/accounts/${account.id}/activate`, { method: "POST" });
      toast.success("Account activated successfully."); await load();
    } catch (err) { toast.error(err instanceof Error ? err.message : "Could not activate account."); }
  }

  return <div className="accounts-page">
    <div className="accounts-heading">
      <div><span className="preview-kicker">YOUR MONEY SOURCES</span><h1>Accounts</h1><p>Manage bank accounts, cards, cash and digital wallets.</p></div>
      <button className="account-primary" type="button" onClick={openCreate}><Plus size={16} /> Add account</button>
    </div>

    <section className="accounts-overview">
      <div className="accounts-total-card"><span>Combined tracked balance</span><strong>{money(totalBalance)}</strong><small>{activeAccounts.length} active accounts</small><div className="accounts-total-icon"><Wallet size={20}/></div></div>
      <div className="accounts-count-card"><span>Bank accounts</span><strong>{activeAccounts.filter((a) => a.accountType === "BANK").length}</strong><small>Linked bank sources</small><Landmark size={19}/></div>
      <div className="accounts-count-card"><span>Credit cards</span><strong>{activeAccounts.filter((a) => a.accountType === "CREDIT_CARD").length}</strong><small>Tracked credit cards</small><CreditCard size={19}/></div>
    </section>

    {notice && <div className="account-notice">{notice}<button type="button" onClick={() => setNotice("")}><X size={14}/></button></div>}
    {error && <div className="account-error">{error}<button type="button" onClick={load}><RefreshCw size={13}/> Retry</button></div>}

    <div className="accounts-list-heading"><div><h2>All accounts</h2><p>Balances are calculated from opening balance and all recorded transactions.</p></div><label className="inactive-toggle"><input type="checkbox" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)}/> Show inactive</label></div>
    {loading ? <PageSkeleton variant="cards" rows={6} /> : accounts.length ? <div className="accounts-grid">
      {accounts.map((account) => {
        const type = types.find((item) => item.value === account.accountType) ?? types[4];
        const Icon = type.icon;
        return <article className={`account-card ${!account.isActive ? "account-inactive" : ""}`} key={account.id}>
          <div className="account-card-top"><span className={`account-type-symbol type-${account.accountType.toLowerCase()}`}><Icon size={19}/></span><span className={`account-status ${account.isActive ? "active" : "inactive"}`}>{account.isActive ? "Active" : "Inactive"}</span></div>
          <span className="account-card-type">{type.label}</span><h3>{account.name}</h3>
          <p>{account.institutionName || "Institution not specified"}{account.accountNumberLast4 ? ` · •••• ${account.accountNumberLast4}` : ""}</p>
          <div className="account-card-balance"><span>{account.accountType === "CREDIT_CARD" ? "Tracked card balance*" : "Tracked balance"}</span><strong>{money(account.trackedBalance, account.currency)}</strong></div>
          <div className="account-card-footer"><small>Opening: {money(Number(account.openingBalance), account.currency)}</small><div><button type="button" title="Edit account" onClick={() => openEdit(account)}><Pencil size={14}/></button>{account.isActive ? <button type="button" title="Deactivate account" onClick={() => deactivate(account)}><Power size={14}/></button> : <button type="button" title="Activate account" onClick={() => activate(account)}><Power size={14}/></button>}</div></div>
        </article>;
      })}
    </div> : <div className="accounts-empty"><Wallet size={25}/><strong>No accounts added yet</strong><span>Add your first bank account or credit card to start tracking money.</span><button type="button" className="account-primary" onClick={openCreate}><Plus size={15}/> Add your first account</button></div>}
    <p className="accounts-footnote">* Credit card balances are a simple tracked figure based on the opening balance and recorded transactions. Reconcile them with your latest card statement for accuracy. Transfers between your own accounts do not change combined balance.</p>

    {modalOpen && <div className="account-modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) setModalOpen(false); }}>
      <form className="account-modal" onSubmit={save}>
        <div className="account-modal-heading"><div><span className="preview-kicker">{editing ? "EDIT ACCOUNT" : "NEW ACCOUNT"}</span><h2>{editing ? "Update account" : "Add an account"}</h2></div><button type="button" onClick={() => setModalOpen(false)} aria-label="Close"><X size={18}/></button></div>
        {notice && <p className="account-modal-error">{notice}</p>}
        <div className="account-form-grid">
          <label>Account name<input required minLength={2} maxLength={80} value={form.name} onChange={(e) => setForm({...form,name:e.target.value})} placeholder="e.g. My Savings Account"/></label>
          <label>Bank / institution<input maxLength={100} value={form.institutionName} onChange={(e) => setForm({...form,institutionName:e.target.value})} placeholder="e.g. SBI, HDFC Bank"/></label>
          <label>Account type<select value={form.accountType} onChange={(e) => setForm({...form,accountType:e.target.value as FormState["accountType"]})}>{types.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</select></label>
          <label>Last 4 digits (optional)<input inputMode="numeric" maxLength={4} pattern="\d{4}" value={form.accountNumberLast4} onChange={(e) => setForm({...form,accountNumberLast4:e.target.value.replace(/\D/g,"").slice(0,4)})} placeholder="1234"/></label>
          <label>Opening balance<input type="number" step="0.01" required value={form.openingBalance} onChange={(e) => setForm({...form,openingBalance:e.target.value})}/><small>Balance on the date you start tracking.</small></label>
          <label>Currency<select value={form.currency} onChange={(e) => setForm({...form,currency:e.target.value})}><option value="INR">INR — Indian Rupee</option><option value="USD">USD — US Dollar</option><option value="EUR">EUR — Euro</option><option value="GBP">GBP — British Pound</option></select></label>
        </div>
        <div className="account-modal-footer"><button type="button" className="account-cancel" onClick={() => setModalOpen(false)}>Cancel</button><button type="submit" className="account-primary" disabled={saving}>{saving ? "Saving…" : editing ? "Save changes" : "Create account"}</button></div>
      </form>
    </div>}
  </div>;
}
