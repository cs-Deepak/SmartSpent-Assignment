import { useEffect, useState, type FormEvent } from "react";
import { ArrowRight, Eye, EyeOff, Wallet, ChartNoAxesCombined, ReceiptText, Landmark, Tags, ShieldCheck, ChevronLeft, ChevronRight } from "lucide-react";
import { Link, useNavigate } from "react-router-dom";
import { apiRequest } from "../lib/api";
import { toast } from "sonner";

type LoginResponse = {
  user: { id: string; name: string; email: string };
  token: string;
};

export default function LoginPage() {
  const navigate = useNavigate();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [activeSlide, setActiveSlide] = useState(0);
  const slides = [
    { eyebrow: "YOUR MONEY, IN BETTER FOCUS", title: <>Spend smarter.<br />Live better.</>, description: "A clear picture of your money, all in one place.", label: "MONTHLY CASH FLOW", value: "₹ 34,000", caption: "Illustrative monthly balance", detail: "See income, expenses and what remains at a glance.", icon: ChartNoAxesCombined, tone: "green" },
    { eyebrow: "EVERY TRANSACTION, ORGANIZED", title: <>Know where<br />it goes.</>, description: "Keep everyday spending organized without messy spreadsheets.", label: "SPENDING BREAKDOWN", value: "Track every rupee", caption: "Categories that make sense", detail: "Review transactions, categorize merchants and spot spending patterns.", icon: Tags, tone: "yellow" },
    { eyebrow: "YOUR ACCOUNTS, IN SYNC", title: <>All accounts.<br />One view.</>, description: "Bring your financial activity together in one simple workspace.", label: "STATEMENT IMPORT", value: "Less manual work", caption: "CSV · XLS · XLSX · PDF", detail: "Import statements, review detected transactions and resolve duplicates before adding them.", icon: ReceiptText, tone: "blue" },
    { eyebrow: "INSIGHTS THAT HELP YOU PLAN", title: <>Make every<br />month count.</>, description: "Turn your transaction history into useful financial insights.", label: "REPORTS & INSIGHTS", value: "See the bigger picture", caption: "Income · Expenses · Trends", detail: "Understand monthly trends, compare spending and keep an eye on your cash flow.", icon: ChartNoAxesCombined, tone: "green" },
  ];

  useEffect(() => {
    const timer = window.setInterval(() => setActiveSlide((current) => (current + 1) % slides.length), 6500);
    return () => window.clearInterval(timer);
  }, []);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLoading(true);
    try {
      const result = await apiRequest<LoginResponse>("/auth/login", {
        method: "POST",
        body: JSON.stringify({ email, password }),
      });
      if (!result.data?.token) throw new Error("Login response did not include an access token.");
      localStorage.setItem("smartspend_token", result.data.token);
      localStorage.setItem("smartspend_user", JSON.stringify(result.data.user));
      toast.success("Welcome back!");
      navigate("/dashboard", { replace: true });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Unable to sign in. Please try again.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="auth-page">
      <section className="auth-brand-panel">
        <a className="auth-brand" href="/login">
          <span className="auth-brand-mark"><Wallet size={23} strokeWidth={2.1} /></span>
          <span>smartspend<span>.</span></span>
        </a>
        <div className="auth-message">
          <div className="auth-slide-copy">
            <span className="auth-eyebrow">{slides[activeSlide]!.eyebrow}</span>
            <h1>{slides[activeSlide]!.title}</h1>
            <p>{slides[activeSlide]!.description}</p>
          </div>
          <div className={`auth-art-card auth-art-card--${slides[activeSlide]!.tone}`}>
            <div className="auth-art-top">
              <span>{slides[activeSlide]!.label}</span>
              <span className="auth-art-live"><i /> SMARTSPEND PREVIEW</span>
            </div>
            {activeSlide === 0 ? (
              <>
                <div className="auth-art-metrics">
                  <div><span>INCOME</span><strong>₹ 52,000</strong></div>
                  <div><span>EXPENSES</span><strong>₹ 18,000</strong></div>
                </div>
                <div className="auth-art-balance">₹ 34,000</div>
                <div className="auth-art-caption">You have left this month</div>
                <div className="auth-art-bars"><i /><i /><i /><i /><i /><i /><i /><i /><i /><i /><i /><i /></div>
                <div className="auth-art-legend"><span><i /> Income</span><span><i /> Expenses</span></div>
              </>
            ) : (
              <div className="auth-feature-preview">
                <span className="auth-feature-icon">{(() => { const Icon = slides[activeSlide]!.icon; return <Icon size={25} />; })()}</span>
                <strong>{slides[activeSlide]!.value}</strong>
                <span>{slides[activeSlide]!.caption}</span>
                <p>{slides[activeSlide]!.detail}</p>
                <div className="auth-feature-pills"><span><ShieldCheck size={13} /> Review before saving</span><span><Landmark size={13} /> One workspace</span></div>
              </div>
            )}
            <div className="auth-slide-controls">
              <span>{String(activeSlide + 1).padStart(2, "0")} <i /> {String(slides.length).padStart(2, "0")}</span>
              <div>
                <button type="button" aria-label="Previous feature" onClick={() => setActiveSlide((activeSlide + slides.length - 1) % slides.length)}><ChevronLeft size={16} /></button>
                <button type="button" aria-label="Next feature" onClick={() => setActiveSlide((activeSlide + 1) % slides.length)}><ChevronRight size={16} /></button>
              </div>
            </div>
          </div>
          <div className="auth-slide-dots" aria-label="Choose feature slide">
            {slides.map((slide, index) => <button key={slide.label} type="button" aria-label={`Show ${slide.label.toLowerCase()}`} aria-current={activeSlide === index} onClick={() => setActiveSlide(index)} />)}
          </div>
        </div>
        <span className="auth-footer-note">A little more clarity. A lot more control.</span>
      </section>

      <section className="auth-form-panel">
        <div className="auth-form-wrap">
          <div className="auth-mobile-brand">
            <span className="auth-brand-mark"><Wallet size={21} /></span>
            <strong>smartspend<span>.</span></strong>
          </div>
          <span className="auth-eyebrow">WELCOME BACK</span>
          <h2>Sign in to your account</h2>
          <p className="auth-subtitle">Enter your details to continue to SmartSpend.</p>

          <form className="login-form" onSubmit={handleSubmit}>
            <label htmlFor="login-email">Email address</label>
            <input id="login-email" type="email" autoComplete="email" placeholder="you@example.com" value={email} onChange={(event) => setEmail(event.target.value)} required />
            <div className="password-label-row">
              <label htmlFor="login-password">Password</label>
            </div>
            <div className="password-input-wrap">
              <input id="login-password" type={showPassword ? "text" : "password"} autoComplete="current-password" placeholder="Enter your password" value={password} onChange={(event) => setPassword(event.target.value)} required />
              <button type="button" aria-label={showPassword ? "Hide password" : "Show password"} onClick={() => setShowPassword((visible) => !visible)}>{showPassword ? <EyeOff size={17} /> : <Eye size={17} />}</button>
            </div>
            <button className="login-submit" type="submit" disabled={loading}>
              {loading ? "Signing in..." : "Sign in"} <ArrowRight size={17} />
            </button>
          </form>
          <p className="auth-switch">New to SmartSpend? <Link to="/register">Create an account</Link></p>
          <div className="auth-security"><span>◈</span> Your financial data is private and secure.</div>
        </div>
        <span className="auth-copyright">© {new Date().getFullYear()} SmartSpend</span>
      </section>
    </main>
  );
}
