import { useEffect, useMemo, useState } from "react";
import {
  ArrowDownRight, ArrowUpRight, ArrowUpLeft, ArrowLeftRight, Wallet, CreditCard,
  ReceiptText, RefreshCw, TrendingUp, PiggyBank, CalendarDays,
} from "lucide-react";
import { apiRequest } from "../lib/api";
import PageSkeleton from "../components/PageSkeleton";
import "../dashboard.css";
import "../dashboard-account-balance.css";

type Account = { id: string; name: string; accountType: string; currency: string; openingBalance: string; trackedBalance: number };
type CategorySpend = { categoryId: string | null; name: string; amount: number };
type TrendPoint = { month: string; income: number; expense: number };
type Transaction = {
  id: string; type: "INCOME" | "EXPENSE" | "TRANSFER" | "REFUND" | "REVERSAL";
  amount: string; currency: string; description: string; transactionDate: string;
  account: { id: string; name: string; accountType: string };
  category: { id: string; name: string; type: string } | null;
};
type DashboardData = {
  period: { from: string; to: string };
  summary: {
    totalBalance: number; monthlyIncome: number; monthlyExpense: number;
    netSavings: number; refundAndReversalTotal: number; transfers: number; accountCount: number; transactionCount: number;
  };
  accounts: Account[];
  spendingByCategory: CategorySpend[];
  monthlyTrend: TrendPoint[];
  recentTransactions: Transaction[];
};

const currency = (value: number | string) => new Intl.NumberFormat("en-IN", {
  style: "currency", currency: "INR", maximumFractionDigits: 0,
}).format(Number(value || 0));
const dateLabel = (value: string) => new Intl.DateTimeFormat("en-IN", { day: "2-digit", month: "short", year: "numeric" }).format(new Date(value));
const periodOptions = [
  { label: "Last 6 months", value: "last6Months" },
  { label: "This month", value: "month" },
  { label: "Last month", value: "lastMonth" },
  { label: "All time", value: "allTime" },
];

function getRange(period: string) {
  const now = new Date();
  if (period === "lastMonth") {
    return { from: new Date(now.getFullYear(), now.getMonth() - 1, 1), to: new Date(now.getFullYear(), now.getMonth(), 1) };
  }
  if (period === "allTime") {
    return { from: new Date(2000, 0, 1), to: new Date(now.getFullYear(), now.getMonth() + 1, 1) };
  }
  if (period === "last6Months") {
    return { from: new Date(now.getFullYear(), now.getMonth() - 5, 1), to: new Date(now.getFullYear(), now.getMonth() + 1, 1) };
  }
  return { from: new Date(now.getFullYear(), now.getMonth(), 1), to: new Date(now.getFullYear(), now.getMonth() + 1, 1) };
}

export default function DashboardPage() {
  const [period, setPeriod] = useState("last6Months");
  const [data, setData] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);

  const range = useMemo(() => getRange(period), [period]);
  const query = useMemo(() => {
    const params = new URLSearchParams({ from: range.from.toISOString(), to: range.to.toISOString() });
    return params.toString();
  }, [range]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");
    apiRequest<DashboardData>(`/analytics/dashboard?${query}`)
      .then((result) => { if (active && result.data) setData(result.data); })
      .catch((err: unknown) => { if (active) setError(err instanceof Error ? err.message : "Dashboard load nahi ho paya."); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [query, reload]);

  const maxTrend = Math.max(1, ...(data?.monthlyTrend ?? []).flatMap((item) => [item.income, item.expense]));
  const maxCategory = Math.max(1, ...(data?.spendingByCategory ?? []).map((item) => item.amount));

  return (
    <div className="dashboard-page">
      <div className="dashboard-heading">
        <div>
          <span className="preview-kicker">YOUR FINANCIAL OVERVIEW</span>
          <h1>Dashboard</h1>
          <p>Here’s what’s happening with your money.</p>
        </div>
        <label className="dashboard-period"><CalendarDays size={16} />
          <select value={period} onChange={(event) => setPeriod(event.target.value)} aria-label="Dashboard date range">
            {periodOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
        </label>
      </div>

      {error && <div className="dashboard-error" role="alert"><span>{error}</span><button type="button" onClick={() => setReload((value) => value + 1)}> <RefreshCw size={14} /> Retry</button></div>}
      {loading && !data ? (
        <PageSkeleton variant="dashboard" />
      ) : (
        <>
          <section className="dashboard-stat-grid" aria-label="Financial summary">
            <article className="dashboard-stat-card balance-stat">
              <div className="dashboard-stat-top"><span>Total tracked balance</span><span className="stat-icon"><Wallet size={18} /></span></div>
              <strong>{currency(data?.summary.totalBalance ?? 0)}</strong>
              <small>Across {data?.summary.accountCount ?? 0} active accounts</small>
            </article>
            <article className="dashboard-stat-card">
              <div className="dashboard-stat-top"><span>Income</span><span className="stat-icon income-icon"><ArrowDownRight size={18} /></span></div>
              <strong>{currency(data?.summary.monthlyIncome ?? 0)}</strong>
              <small>For selected period</small>
            </article>
            <article className="dashboard-stat-card">
              <div className="dashboard-stat-top"><span>Expenses</span><span className="stat-icon expense-icon"><ArrowUpRight size={18} /></span></div>
              <strong>{currency(data?.summary.monthlyExpense ?? 0)}</strong>
              <small>Transfers excluded</small>
            </article>
            <article className="dashboard-stat-card">
              <div className="dashboard-stat-top"><span>Transfers</span><span className="stat-icon"><ArrowLeftRight size={18} /></span></div>
              <strong>{currency(data?.summary.transfers ?? 0)}</strong>
              <small>Each linked transfer counted once</small>
            </article>
            <article className="dashboard-stat-card">
              <div className="dashboard-stat-top"><span>Net savings</span><span className="stat-icon savings-icon"><PiggyBank size={18} /></span></div>
              <strong className={(data?.summary.netSavings ?? 0) < 0 ? "negative-value" : ""}>{currency(data?.summary.netSavings ?? 0)}</strong>
              <small>Income − expenses + refunds</small>
            </article>
          </section>

          <section className="dashboard-main-grid">
            <article className="dashboard-panel trend-panel">
              <div className="dashboard-panel-heading"><div><h2>Cash flow</h2><p>Income and expenses · last 6 months</p></div><span className="panel-icon"><TrendingUp size={17} /></span></div>
              <div className="trend-legend"><span><i className="legend-income" /> Income</span><span><i className="legend-expense" /> Expenses</span></div>
              <div className="trend-chart">
                {data?.monthlyTrend.map((item) => (
                  <div className="trend-month" key={item.month}>
                    <div className="trend-bars">
                      <div className="trend-bar income-bar" style={{ height: `${Math.max(3, item.income / maxTrend * 100)}%` }} title={`Income: ${currency(item.income)}`} />
                      <div className="trend-bar expense-bar" style={{ height: `${Math.max(3, item.expense / maxTrend * 100)}%` }} title={`Expenses: ${currency(item.expense)}`} />
                    </div>
                    <span>{item.month}</span>
                  </div>
                ))}
                {!data?.monthlyTrend.length && <p className="dashboard-empty">No monthly activity yet.</p>}
              </div>
            </article>

            <article className="dashboard-panel category-panel">
              <div className="dashboard-panel-heading"><div><h2>Spending breakdown</h2><p>Top expense categories</p></div><span className="panel-icon"><CreditCard size={17} /></span></div>
              {data?.spendingByCategory.length ? <div className="category-breakdown">
                {data.spendingByCategory.map((item, index) => (
                  <div className="category-row" key={item.categoryId ?? item.name}>
                    <div className="category-row-label"><span>{item.name}</span><strong>{currency(item.amount)}</strong></div>
                    <div className="category-track"><i style={{ width: `${item.amount / maxCategory * 100}%` }} className={`category-fill category-fill-${index % 5}`} /></div>
                  </div>
                ))}
              </div> : <div className="dashboard-empty category-empty">No expenses recorded for this period.</div>}
            </article>
          </section>

          <section className="dashboard-bottom-grid">
            <article className="dashboard-panel recent-panel">
              <div className="dashboard-panel-heading"><div><h2>Recent transactions</h2><p>Your latest recorded activity</p></div><span className="panel-icon"><ReceiptText size={17} /></span></div>
              {data?.recentTransactions.length ? <div className="recent-list">
                {data.recentTransactions.map((item) => {
                  const positive = item.type === "INCOME" || item.type === "REFUND" || item.type === "REVERSAL";
                  return <div className="recent-transaction" key={item.id}>
                    <span className={`transaction-type-icon ${positive ? "transaction-positive" : item.type === "TRANSFER" ? "transaction-transfer" : "transaction-negative"}`}>{positive ? <ArrowDownRight size={16} /> : item.type === "TRANSFER" ? <ArrowUpLeft size={16} /> : <ArrowUpRight size={16} />}</span>
                    <div className="recent-transaction-info"><strong>{item.description}</strong><span>{item.category?.name ?? item.account.name} · {dateLabel(item.transactionDate)}</span></div>
                    <strong className={positive ? "amount-positive" : item.type === "TRANSFER" ? "amount-neutral" : "amount-negative"}>{positive ? "+" : item.type === "TRANSFER" ? "↔ " : "−"}{currency(item.amount)}</strong>
                  </div>;
                })}
              </div> : <div className="dashboard-empty">No transactions yet. Add an account and record your first transaction.</div>}
            </article>

            <article className="dashboard-panel accounts-panel">
              <div className="dashboard-panel-heading"><div><h2>Your accounts</h2><p>Connected financial accounts</p></div><span className="panel-icon"><Wallet size={17} /></span></div>
              {data?.accounts.length ? <div className="account-mini-list">
                {data.accounts.slice(0, 5).map((account) => <div className="account-mini" key={account.id}>
                  <span className="account-mini-icon">{account.accountType === "CREDIT_CARD" ? <CreditCard size={17} /> : <Wallet size={17} />}</span>
                  <span><strong>{account.name}</strong><small>{account.accountType.replace("_", " ")}</small></span>
                  <strong className="account-mini-balance">{currency(account.trackedBalance)}</strong>
                </div>)}
              </div> : <div className="dashboard-empty">No accounts added yet.</div>}
              <div className="account-count-note">{data?.summary.transactionCount ?? 0} transactions in selected period</div>
            </article>
          </section>
        </>
      )}
      <div className="dashboard-footnote">Figures are calculated from transactions recorded in SmartSpend. Bank balances may differ until all statements are imported.</div>
    </div>
  );
}
