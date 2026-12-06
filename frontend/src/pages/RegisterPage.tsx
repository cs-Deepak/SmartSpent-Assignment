import { useState, type FormEvent } from "react";
import { ArrowRight, Eye, EyeOff, Wallet, Check, X } from "lucide-react";
import { Link, useNavigate } from "react-router-dom";
import { apiRequest } from "../lib/api";
import { toast } from "sonner";

type RegisterResponse = {
  user: { id: string; name: string; email: string };
  token: string;
};

export default function RegisterPage() {
  const navigate = useNavigate();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const passwordChecks = [
    { label: "At least 8 characters", valid: password.length >= 8 },
    { label: "One uppercase letter", valid: /[A-Z]/.test(password) },
    { label: "One lowercase letter", valid: /[a-z]/.test(password) },
    { label: "One number", valid: /[0-9]/.test(password) },
    { label: "One special character", valid: /[^A-Za-z0-9]/.test(password) },
  ];
  const strengthScore = passwordChecks.filter((item) => item.valid).length;
  const strengthLabel = !password ? "Not entered" : strengthScore <= 2 ? "Weak" : strengthScore === 3 ? "Fair" : strengthScore === 4 ? "Good" : "Strong";

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (password.length < 8) {
      toast.error("Password kam se kam 8 characters ka hona chahiye.");
      return;
    }
    if (password !== confirmPassword) {
      toast.error("Password aur confirm password match nahi kar rahe hain.");
      return;
    }

    setLoading(true);
    try {
      const result = await apiRequest<RegisterResponse>("/auth/register", {
        method: "POST",
        body: JSON.stringify({ name: name.trim(), email: email.trim(), password }),
      });
      if (!result.data?.token || !result.data.user) {
        throw new Error("Registration response incomplete. Please try signing in.");
      }
      localStorage.setItem("smartspend_token", result.data.token);
      localStorage.setItem("smartspend_user", JSON.stringify(result.data.user));
      toast.success("Account created successfully. Welcome to SmartSpend!");
      navigate("/dashboard", { replace: true });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Account create nahi ho paya. Dobara try karein.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="auth-page">
      <section className="auth-brand-panel">
        <a className="auth-brand" href="/register">
          <span className="auth-brand-mark"><Wallet size={23} strokeWidth={2.1} /></span>
          <span>smartspend<span>.</span></span>
        </a>
        <div className="auth-message">
          <span className="auth-eyebrow">A FRESH START WITH YOUR FINANCES</span>
          <h1>Make every<br />rupee count.</h1>
          <p>Bring your accounts and statements together. Understand your spending with more clarity.</p>
          <div className="auth-art-card">
            <div className="auth-art-top"><span>YOUR MONEY, ORGANIZED</span><span>✦</span></div>
            <div className="auth-art-balance">Simple. Clear. Yours.</div>
            <div className="auth-art-caption">A smarter way to see where your money goes.</div>
            <div className="auth-art-bars"><i /><i /><i /><i /><i /><i /><i /><i /><i /><i /><i /><i /></div>
            <div className="auth-art-legend"><span><i /> Income</span><span><i /> Expenses</span></div>
          </div>
        </div>
        <span className="auth-footer-note">Your financial picture, all in one place.</span>
      </section>

      <section className="auth-form-panel">
        <div className="auth-form-wrap">
          <div className="auth-mobile-brand">
            <span className="auth-brand-mark"><Wallet size={21} /></span>
            <strong>smartspend<span>.</span></strong>
          </div>
          <span className="auth-eyebrow">GET STARTED</span>
          <h2>Create your account</h2>
          <p className="auth-subtitle">Set up your personal SmartSpend workspace.</p>

          <form className="login-form register-form" onSubmit={handleSubmit}>
            <label htmlFor="register-name">Full name</label>
            <input id="register-name" type="text" autoComplete="name" placeholder="Enter your name" value={name} onChange={(event) => setName(event.target.value)} minLength={2} maxLength={80} required />

            <label htmlFor="register-email">Email address</label>
            <input id="register-email" type="email" autoComplete="email" placeholder="you@example.com" value={email} onChange={(event) => setEmail(event.target.value)} required />

            <label htmlFor="register-password">Password</label>
            <div className="password-input-wrap">
              <input id="register-password" type={showPassword ? "text" : "password"} autoComplete="new-password" placeholder="At least 8 characters" value={password} onChange={(event) => setPassword(event.target.value)} minLength={8} maxLength={72} required />
              <button type="button" aria-label={showPassword ? "Hide password" : "Show password"} onClick={() => setShowPassword((visible) => !visible)}>{showPassword ? <EyeOff size={17} /> : <Eye size={17} />}</button>
            </div>
            <div className={`password-strength password-strength--${strengthLabel.toLowerCase().replace(" ", "-")}`} aria-live="polite">
              <div className="password-strength-heading">
                <span>Password strength</span>
                <strong>{strengthLabel}</strong>
              </div>
              <div className="password-strength-track" role="meter" aria-label="Password strength" aria-valuemin={0} aria-valuemax={5} aria-valuenow={strengthScore}>
                {passwordChecks.map((item, index) => <i key={item.label} className={item.valid ? "is-filled" : ""} style={{ transitionDelay: password ? `${index * 45}ms` : "0ms" }} />)}
              </div>
              {password.length > 0 && (
                <ul className="password-strength-checks">
                  {passwordChecks.map((item) => <li key={item.label} className={item.valid ? "is-valid" : ""}>{item.valid ? <Check size={12} /> : <X size={12} />} {item.label}</li>)}
                </ul>
              )}
            </div>

            <label htmlFor="register-confirm-password">Confirm password</label>
            <input id="register-confirm-password" type={showPassword ? "text" : "password"} autoComplete="new-password" placeholder="Re-enter your password" value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} required />

            <button className="login-submit" type="submit" disabled={loading}>
              {loading ? "Creating account..." : "Create account"} <ArrowRight size={17} />
            </button>
          </form>

          <p className="auth-switch">Already have an account? <Link to="/login">Sign in</Link></p>
          <div className="auth-security"><span>◈</span> Your financial data is private and secure.</div>
        </div>
        <span className="auth-copyright">© {new Date().getFullYear()} SmartSpend</span>
      </section>
    </main>
  );
}
