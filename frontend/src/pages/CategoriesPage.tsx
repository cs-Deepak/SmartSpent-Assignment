import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { Plus, Pencil, Trash2, Tags, TrendingUp, TrendingDown, Search, X, RefreshCw, LockKeyhole } from "lucide-react";
import { apiRequest } from "../lib/api";
import PageSkeleton from "../components/PageSkeleton";
import { toast } from "sonner";
import "../categories.css";

type Category = { id: string; name: string; type: "INCOME" | "EXPENSE"; isDefault: boolean; _count?: { transactions: number } };
type CategoryRule = { id: string; keyword: string; categoryId: string; category: { id: string; name: string; type: "INCOME" | "EXPENSE" } };
export default function CategoriesPage() {
  const [items, setItems] = useState<Category[]>([]);
  const [rules, setRules] = useState<CategoryRule[]>([]);
  const [ruleKeyword, setRuleKeyword] = useState("");
  const [ruleCategoryId, setRuleCategoryId] = useState("");
  const [savingRule, setSavingRule] = useState(false);
  const [filter, setFilter] = useState<"ALL" | "INCOME" | "EXPENSE">("ALL");
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [modal, setModal] = useState(false);
  const [editing, setEditing] = useState<Category | null>(null);
  const [name, setName] = useState("");
  const [type, setType] = useState<"INCOME" | "EXPENSE">("EXPENSE");
  const [saving, setSaving] = useState(false);
  const [autoCategorizePreview, setAutoCategorizePreview] = useState<{
    scannedCount: number;
    eligibleCount: number;
    unmatchedCount: number;
    limitReached: boolean;
    byCategory: Array<{ categoryId: string; categoryName: string; count: number }>;
  } | null>(null);
  const [autoCategorizing, setAutoCategorizing] = useState(false);

  const load = useCallback(async () => {
    setLoading(true); setError("");
    try {
      const [catResult, rulesResult] = await Promise.all([
        apiRequest<{ categories: Category[] }>("/categories"),
        apiRequest<{ rules: CategoryRule[] }>("/categories/rules"),
      ]);
      const loadedCategories = catResult.data?.categories ?? [];
      setItems(loadedCategories);
      setRules(rulesResult.data?.rules ?? []);
      setRuleCategoryId((prev) => prev || loadedCategories.find((c) => c.type === "EXPENSE")?.id || loadedCategories[0]?.id || "");
    }
    catch (e) { setError(e instanceof Error ? e.message : "Categories could not be loaded."); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const visible = useMemo(() => items.filter((item) => (filter === "ALL" || item.type === filter) && item.name.toLowerCase().includes(search.trim().toLowerCase())), [items, filter, search]);
  const incomeCount = items.filter((item) => item.type === "INCOME").length;
  const expenseCount = items.filter((item) => item.type === "EXPENSE").length;
  function openNew() { setEditing(null); setName(""); setType("EXPENSE"); setModal(true); setNotice(""); }
  function openEdit(item: Category) { setEditing(item); setName(item.name); setType(item.type); setModal(true); setNotice(""); }
  async function save(e: FormEvent) {
    e.preventDefault(); setSaving(true); setNotice("");
    try {
      const payload = { name: name.trim(), type };
      if (editing) await apiRequest(`/categories/${editing.id}`, { method: "PATCH", body: JSON.stringify(payload) });
      else await apiRequest("/categories", { method: "POST", body: JSON.stringify(payload) });
      setModal(false); toast.success(editing ? "Category updated." : "Category created."); await load();
    } catch (e) { toast.error(e instanceof Error ? e.message : "Could not save category."); }
    finally { setSaving(false); }
  }
  async function remove(item: Category) {
    if (!window.confirm(`Delete category "${item.name}"? This is allowed only if no transactions use it.`)) return;
    try { await apiRequest(`/categories/${item.id}`, { method: "DELETE" }); toast.success("Category deleted."); await load(); }
    catch (e) { setError(e instanceof Error ? e.message : "Could not delete category."); }
  }

  async function previewAutoCategorization() {
    setAutoCategorizing(true);
    try {
      const result = await apiRequest<NonNullable<typeof autoCategorizePreview>>("/categories/auto-categorize/preview", { method: "POST", body: JSON.stringify({}) });
      setAutoCategorizePreview(result.data ?? null);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not preview automatic categorization.");
    } finally {
      setAutoCategorizing(false);
    }
  }

  async function addRule(e: FormEvent) {
    e.preventDefault();
    if (!ruleKeyword.trim() || !ruleCategoryId) return;
    setSavingRule(true);
    try {
      await apiRequest("/categories/rules", {
        method: "POST",
        body: JSON.stringify({ keyword: ruleKeyword.trim(), categoryId: ruleCategoryId }),
      });
      setRuleKeyword("");
      toast.success("Categorization rule added.");
      await load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not add categorization rule.");
    } finally {
      setSavingRule(false);
    }
  }

  async function removeRule(rule: CategoryRule) {
    try {
      await apiRequest(`/categories/rules/${rule.id}`, { method: "DELETE" });
      toast.success("Categorization rule deleted.");
      await load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not delete categorization rule.");
    }
  }

  async function applyAutoCategorization() {
    if (!autoCategorizePreview?.eligibleCount) return;
    setAutoCategorizing(true);
    try {
      const result = await apiRequest<{ updatedCount: number; unmatchedCount: number; limitReached: boolean }>("/categories/auto-categorize/apply", {
        method: "POST",
        body: JSON.stringify({ confirm: true }),
      });
      toast.success(`Categorized ${result.data?.updatedCount ?? 0} expenses. ${result.data?.unmatchedCount ?? 0} remain uncategorized for review.${result.data?.limitReached ? " Run again to process the next batch." : ""}`);
      setAutoCategorizePreview(null);
      await load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not apply automatic categorization.");
    } finally {
      setAutoCategorizing(false);
    }
  }

  return <div className="categories-page">
    <header className="categories-heading"><div><span className="preview-kicker">ORGANISE YOUR MONEY</span><h1>Categories</h1><p>Organise income and expenses with categories that make sense to you.</p></div><div className="category-heading-actions"><button className="category-primary" onClick={() => void previewAutoCategorization()} disabled={autoCategorizing}><Tags size={16}/> {autoCategorizing ? "Checking…" : "Auto-categorize"}</button><button className="category-primary" onClick={openNew}><Plus size={16}/> Add category</button></div></header>
    <div className="category-stats">
      <div><span>Total categories</span><strong>{items.length}</strong><Tags size={19}/></div>
      <div><span>Income categories</span><strong>{incomeCount}</strong><TrendingUp size={19}/></div>
      <div><span>Expense categories</span><strong>{expenseCount}</strong><TrendingDown size={19}/></div>
    </div>
    {notice && <div className="category-notice">{notice}<button onClick={() => setNotice("")}><X size={14}/></button></div>}
    {error && <div className="category-error">{error}<button onClick={() => void load()}><RefreshCw size={13}/> Retry</button></div>}
    <section className="category-panel">
      <div className="category-toolbar"><div className="category-tabs">{(["ALL","INCOME","EXPENSE"] as const).map((value) => <button key={value} className={filter === value ? "active" : ""} onClick={() => setFilter(value)}>{value === "ALL" ? "All categories" : value === "INCOME" ? "Income" : "Expenses"}</button>)}</div><label className="category-search"><Search size={15}/><input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search categories"/></label></div>
      {loading ? <PageSkeleton variant="cards" rows={8} /> : visible.length ? <div className="category-grid">{visible.map((item) => <article className="category-card" key={item.id}><span className={item.type === "INCOME" ? "category-icon income" : "category-icon expense"}>{item.type === "INCOME" ? <TrendingUp size={17}/> : <TrendingDown size={17}/>}</span><div className="category-info"><strong>{item.name}</strong><small>{item.type === "INCOME" ? "Income" : "Expense"} · {item.isDefault ? "Default category" : "Custom category"}</small></div><span className="category-used">{item._count?.transactions ?? 0} used</span><div className="category-actions">{item.isDefault ? <span title="System category is protected"><LockKeyhole size={14}/></span> : <><button title="Edit category" onClick={() => openEdit(item)}><Pencil size={14}/></button><button title="Delete category" onClick={() => void remove(item)}><Trash2 size={14}/></button></>}</div></article>)}</div> : <div className="category-empty"><Tags size={24}/><strong>No categories found</strong><span>Try another search or add a category.</span></div>}
    </section>
    <section className="category-rules-panel">
      <div className="category-rules-header">
        <div>
          <span className="preview-kicker">REUSABLE MERCHANT RULES</span>
          <h2>Custom Auto-Categorization Rules</h2>
          <p>Map merchant names or narration keywords to categories. Custom rules run before built-in rules during Auto-categorize and statement imports.</p>
        </div>
      </div>
      <form className="category-rule-form" onSubmit={addRule}>
        <input
          required
          minLength={2}
          maxLength={60}
          value={ruleKeyword}
          onChange={(e) => setRuleKeyword(e.target.value)}
          placeholder="Merchant or keyword (e.g. STARBUCKS, BLINKIT, ACT FIBERNET)"
        />
        <select value={ruleCategoryId} onChange={(e) => setRuleCategoryId(e.target.value)} required>
          {items.filter((c) => c.type === "EXPENSE").map((c) => (
            <option key={c.id} value={c.id}>{c.name}</option>
          ))}
        </select>
        <button type="submit" className="category-primary" disabled={savingRule || !ruleKeyword.trim()}>
          <Plus size={15}/> {savingRule ? "Adding…" : "Add rule"}
        </button>
      </form>
      {rules.length > 0 ? (
        <div className="category-rule-list">
          {rules.map((rule) => (
            <div className="category-rule-row" key={rule.id}>
              <span className="category-rule-keyword">{rule.keyword}</span>
              <span className="category-rule-target">→ <strong>{rule.category.name}</strong></span>
              <div className="category-actions">
                <button type="button" title="Delete rule" onClick={() => void removeRule(rule)}><Trash2 size={14}/></button>
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="category-empty" style={{ minHeight: "100px" }}>
          <span>No custom rules yet. Add a merchant keyword above to teach SmartSpend how to categorize it.</span>
        </div>
      )}
    </section>
    <p className="category-footnote">Default categories are protected. A custom category linked to existing transactions cannot be deleted; rename it instead to preserve your records.</p>
    {autoCategorizePreview && <div className="category-modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget && !autoCategorizing) setAutoCategorizePreview(null); }}><section className="category-modal"><div className="category-modal-heading"><div><span className="preview-kicker">REVIEW SUGGESTIONS</span><h2>Automatic categorization</h2></div><button type="button" disabled={autoCategorizing} onClick={() => setAutoCategorizePreview(null)}><X size={18}/></button></div><p>We will update only uncategorized EXPENSE transactions. Income, refunds, reversals, transfers and already categorized transactions will remain untouched.</p>{autoCategorizePreview.limitReached && <p className="category-modal-error">Preview is limited to 10,000 transactions per batch. Apply this batch, then run again to process remaining records.</p>}<div className="category-stats"><div><span>Scanned</span><strong>{autoCategorizePreview.scannedCount}</strong></div><div><span>Can categorize</span><strong>{autoCategorizePreview.eligibleCount}</strong></div><div><span>Need manual review</span><strong>{autoCategorizePreview.unmatchedCount}</strong></div></div>{autoCategorizePreview.byCategory.length > 0 ? <div className="category-grid">{autoCategorizePreview.byCategory.map((item) => <article className="category-card" key={item.categoryId}><div className="category-info"><strong>{item.categoryName}</strong><small>{item.count} transaction(s)</small></div></article>)}</div> : <p>No transactions match the safe merchant rules. Nothing will be changed.</p>}<div className="category-modal-footer"><button type="button" className="category-cancel" disabled={autoCategorizing} onClick={() => setAutoCategorizePreview(null)}>Cancel</button><button type="button" className="category-primary" disabled={autoCategorizing || autoCategorizePreview.eligibleCount === 0} onClick={() => void applyAutoCategorization()}>{autoCategorizing ? "Applying…" : `Apply to ${autoCategorizePreview.eligibleCount} transactions`}</button></div></section></div>}
    {modal && <div className="category-modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) setModal(false); }}><form className="category-modal" onSubmit={save}><div className="category-modal-heading"><div><span className="preview-kicker">{editing ? "EDIT CATEGORY" : "NEW CATEGORY"}</span><h2>{editing ? "Update category" : "Create category"}</h2></div><button type="button" onClick={() => setModal(false)}><X size={18}/></button></div>{notice && <p className="category-modal-error">{notice}</p>}<label>Category name<input required minLength={2} maxLength={40} value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Grocery, Freelance"/></label><label>Category type<select value={type} onChange={(e) => setType(e.target.value as "INCOME" | "EXPENSE")}><option value="EXPENSE">Expense</option><option value="INCOME">Income</option></select></label><div className="category-modal-footer"><button type="button" className="category-cancel" onClick={() => setModal(false)}>Cancel</button><button type="submit" className="category-primary" disabled={saving}>{saving ? "Saving…" : editing ? "Save changes" : "Create category"}</button></div></form></div>}
  </div>;
}
