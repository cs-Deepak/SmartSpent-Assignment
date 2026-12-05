import { useEffect, useMemo, useState } from "react";
import { CalendarDays, Download, RefreshCw, TrendingUp, ArrowDownRight, ArrowUpRight, PiggyBank, ArrowLeftRight, FileBarChart } from "lucide-react";
import { apiRequest } from "../lib/api";
import PageSkeleton from "../components/PageSkeleton";
import "../reports.css";

type ReportData = {
  period: { from: string; to: string };
  summary: { income: number; expenses: number; refunds: number; netSavings: number; transfers: number; transactionCount: number };
  monthlyTrend: { month: string; income: number; expense: number; refunds: number }[];
  spendingByCategory: { categoryId: string | null; name: string; amount: number }[];
  accountBreakdown: { accountId: string; name: string; income: number; expense: number }[];
};
const money = (value: number) => new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 }).format(value || 0);
const dateInput = (date: Date) => `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,"0")}-${String(date.getDate()).padStart(2,"0")}`;
const presets = (key: string) => {
  const now = new Date();
  if (key === "ytd") return { from: new Date(now.getFullYear(),0,1), to: now };
  if (key === "last6") return { from: new Date(now.getFullYear(),now.getMonth()-5,1), to: now };
  return { from: new Date(now.getFullYear(),now.getMonth()-11,1), to: now };
};
export default function ReportsPage() {
  const initial = useMemo(() => presets("last12"), []);
  const [from, setFrom] = useState(dateInput(initial.from));
  const [to, setTo] = useState(dateInput(initial.to));
  const [preset, setPreset] = useState("last12");
  const [data, setData] = useState<ReportData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const query = useMemo(() => {
    const start = new Date(`${from}T00:00:00`);
    const end = new Date(`${to}T00:00:00`); end.setDate(end.getDate()+1);
    return new URLSearchParams({ from: start.toISOString(), to: end.toISOString() }).toString();
  }, [from,to]);
  useEffect(() => {
    let active = true; setLoading(true); setError("");
    apiRequest<ReportData>(`/analytics/reports?${query}`).then(r => { if(active && r.data) setData(r.data); })
      .catch(e => { if(active) setError(e instanceof Error ? e.message : "Reports could not be loaded."); })
      .finally(() => { if(active) setLoading(false); });
    return () => { active = false; };
  }, [query,reload]);
  const maxTrend = Math.max(1,...(data?.monthlyTrend ?? []).flatMap(x => [x.income,x.expense]));
  const maxCategory = Math.max(1,...(data?.spendingByCategory ?? []).map(x => x.amount));
  const choosePreset = (key: string) => {
    const range = presets(key); setPreset(key); setFrom(dateInput(range.from)); setTo(dateInput(range.to));
  };
  const exportCsv = () => {
    if (!data) return;
    const rows = [
      ["Section","Name","Income","Expense","Refunds","Transfers"],
      ...data.monthlyTrend.map(x => ["Monthly trend",x.month,String(x.income),String(x.expense),String(x.refunds),""]),
      ...data.spendingByCategory.map(x => ["Category",x.name,"",String(x.amount),"",""]),
      ...data.accountBreakdown.map(x => ["Account",x.name,String(x.income),String(x.expense),"",""]),
      ["Summary","Selected period","","","",String(data.summary.transfers)],
    ];
    const csv = rows.map(row => row.map(value => `"${String(value).replace(/"/g,'""')}"`).join(",")).join("\n");
    const url = URL.createObjectURL(new Blob([csv],{type:"text/csv;charset=utf-8"}));
    const link = document.createElement("a"); link.href=url; link.download="smartspend-financial-report.csv"; link.click(); URL.revokeObjectURL(url);
  };
  return <main className="reports-page">
    <header className="reports-heading"><div><span className="preview-kicker">INSIGHTS & ANALYSIS</span><h1>Financial Reports</h1><p>Understand your cash flow, spending patterns and account activity.</p></div><button className="reports-export" onClick={exportCsv} disabled={!data}><Download size={15}/> Export CSV</button></header>
    <section className="reports-filter">
      <div className="reports-presets">{[["last6","Last 6 months"],["last12","Last 12 months"],["ytd","Year to date"]].map(([key,label])=><button key={key} className={preset===key?"selected":""} onClick={()=>choosePreset(key)}>{label}</button>)}</div>
      <div className="reports-dates"><label>From<input type="date" value={from} max={to} onChange={e=>{setFrom(e.target.value);setPreset("custom");}}/></label><label>To<input type="date" value={to} min={from} max={dateInput(new Date())} onChange={e=>{setTo(e.target.value);setPreset("custom");}}/></label><button onClick={()=>setReload(x=>x+1)} aria-label="Refresh report"><RefreshCw size={15}/></button></div>
    </section>
    {error && <div className="reports-error">{error}<button onClick={()=>setReload(x=>x+1)}>Retry</button></div>}
    {loading && !data ? <PageSkeleton variant="dashboard" /> : data && <>
      <section className="reports-stat-grid">
        <article><span><ArrowDownRight size={16}/> Total income</span><strong>{money(data.summary.income)}</strong><small>Income recorded in this period</small></article>
        <article><span><ArrowUpRight size={16}/> Total expenses</span><strong>{money(data.summary.expenses)}</strong><small>Transfers excluded</small></article>
        <article><span><PiggyBank size={16}/> Net savings</span><strong className={data.summary.netSavings<0?"report-negative":""}>{money(data.summary.netSavings)}</strong><small>Income − expenses + refunds</small></article>
        <article><span><ArrowLeftRight size={16}/> Transfers</span><strong>{money(data.summary.transfers)}</strong><small>Each linked transfer counted once · not spending</small></article>
      </section>
      <section className="reports-panel">
        <div className="reports-panel-title"><div><h2>Monthly cash flow</h2><p>Month-by-month income and expenses</p></div><TrendingUp size={18}/></div>
        <div className="reports-legend"><span className="legend-income">Income</span><span className="legend-expense">Expenses</span></div>
        <div className="reports-chart">{data.monthlyTrend.map((m,i)=><div className="reports-month" key={i}><div className="reports-bars"><i className="reports-income-bar" style={{height:`${Math.max(m.income?2:0,m.income/maxTrend*100)}%`}} title={`Income ${money(m.income)}`}/><i className="reports-expense-bar" style={{height:`${Math.max(m.expense?2:0,m.expense/maxTrend*100)}%`}} title={`Expense ${money(m.expense)}`}/></div><small>{m.month}</small></div>)}</div>
        {!data.monthlyTrend.length && <p className="reports-empty">No monthly data for this period.</p>}
      </section>
      <div className="reports-lower-grid">
        <section className="reports-panel"><div className="reports-panel-title"><div><h2>Spending by category</h2><p>Where your money went</p></div><FileBarChart size={18}/></div>
          {data.spendingByCategory.length ? <div className="reports-category-list">{data.spendingByCategory.map((c,i)=><div key={c.categoryId??c.name}><div><span>{c.name}</span><strong>{money(c.amount)}</strong></div><i><b style={{width:`${c.amount/maxCategory*100}%`}} className={`report-fill fill-${i%5}`}/></i></div>)}</div> : <p className="reports-empty">No expenses recorded in this period.</p>}
        </section>
        <section className="reports-panel"><div className="reports-panel-title"><div><h2>Account activity</h2><p>Income and expenses by account</p></div><CalendarDays size={18}/></div>
          {data.accountBreakdown.length ? <div className="reports-account-list">{data.accountBreakdown.map(a=><div key={a.accountId}><strong>{a.name}</strong><span><b className="account-income">+{money(a.income)}</b><b className="account-expense">−{money(a.expense)}</b></span></div>)}</div> : <p className="reports-empty">No account activity in this period.</p>}
        </section>
      </div>
      <footer className="reports-footnote">{data.summary.transactionCount} transactions included · Refunds and reversals are shown separately in monthly trend and included in net savings. Credit-card bill payments are treated as transfers.</footer>
    </>}
  </main>;
}
