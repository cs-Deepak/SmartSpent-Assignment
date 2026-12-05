import { useState, type FormEvent } from "react";
import { ArrowRight, Eye, EyeOff, Wallet } from "lucide-react";
import { Link, useNavigate } from "react-router-dom";
import { apiRequest } from "../lib/api";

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
  const [error, setError] = useState("");

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setLoading(true);
    try {
      const result = await apiRequest<LoginResponse>("/auth/login", {
        method: "POST",
        body: JSON.stringify({ email, password }),
      });
      if (!result.data?.token) throw new Error("Login response did not include an access token.");
      localStorage.setItem("smartspend_token", result.data.token);
      localStorage.setItem("smartspend_user", JSON.stringify(result.data.user));
      navigate("/dashboard", { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to sign in. Please try again.");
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
          <span className="auth-eyebrow">YOUR MONEY, IN BETTER FOCUS</span>
          <h1>Spend smarter.<br />Live better.</h1>
          <p>A clearer view of your money starts with one simple step.</p>
          <div className="auth-art-card">
            <div className="auth-art-top"><span>MONTHLY OVERVIEW</span><span>•••</span></div>
            <div className="auth-art-balance">₹ 34,000.00</div>
            <div className="auth-art-caption">Income minus expenses</div>
            <div className="auth-art-bars"><i /><i /><i /><i /><i /><i /><i /><i /><i /><i /><i /><i /></div>
            <div className="auth-art-legend"><span><i /> Income</span><span><i /> Expenses</span></div>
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
            {error && <div className="auth-error" role="alert">{error}</div>}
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
