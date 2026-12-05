import { useEffect, useState, type FormEvent } from "react";
import { UserRound, ShieldCheck, Save, KeyRound, CheckCircle2 } from "lucide-react";
import { apiRequest } from "../lib/api";
import PageSkeleton from "../components/PageSkeleton";
import "../settings.css";

type User = { id: string; name: string; email: string; createdAt: string };
export default function SettingsPage() {
  const [user, setUser] = useState<User | null>(null);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [loading, setLoading] = useState(true);
  const [profileSaving, setProfileSaving] = useState(false);
  const [passwordSaving, setPasswordSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    let active = true;
    apiRequest<{ user: User }>("/auth/me").then((result) => {
      if (!active || !result.data?.user) return;
      const current = result.data.user; setUser(current); setName(current.name); setEmail(current.email);
      localStorage.setItem("smartspend_user", JSON.stringify(current));
    }).catch((e) => { if (active) setError(e instanceof Error ? e.message : "Could not load profile."); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  async function saveProfile(e: FormEvent) {
    e.preventDefault(); setProfileSaving(true); setError(""); setNotice("");
    try {
      const result = await apiRequest<{ user: User }>("/auth/me", { method: "PATCH", body: JSON.stringify({ name, email }) });
      if (result.data?.user) { setUser(result.data.user); localStorage.setItem("smartspend_user", JSON.stringify(result.data.user)); }
      setNotice("Profile details updated successfully.");
    } catch (e) { setError(e instanceof Error ? e.message : "Could not update profile."); }
    finally { setProfileSaving(false); }
  }
  async function changePassword(e: FormEvent) {
    e.preventDefault(); setError(""); setNotice("");
    if (newPassword !== confirmPassword) { setError("New password and confirmation do not match."); return; }
    if (newPassword.length < 8) { setError("New password must be at least 8 characters."); return; }
    setPasswordSaving(true);
    try {
      const result = await apiRequest("/auth/password", { method: "PATCH", body: JSON.stringify({ currentPassword, newPassword }) });
      setNotice(result.message ?? "Password changed successfully."); setCurrentPassword(""); setNewPassword(""); setConfirmPassword("");
    } catch (e) { setError(e instanceof Error ? e.message : "Could not change password."); }
    finally { setPasswordSaving(false); }
  }

  return <main className="settings-page">
    <header className="settings-heading"><div><span className="preview-kicker">PREFERENCES & SECURITY</span><h1>Settings</h1><p>Manage your personal details and keep your account secure.</p></div></header>
    {notice && <div className="settings-notice"><CheckCircle2 size={15}/>{notice}</div>}
    {error && <div className="settings-error">{error}</div>}
    {loading ? <PageSkeleton variant="cards" rows={3} /> : <>
      <section className="settings-profile-banner"><div className="settings-avatar">{(user?.name?.trim()?.[0] ?? "U").toUpperCase()}</div><div><strong>{user?.name}</strong><span>{user?.email}</span><small>Member since {user?.createdAt ? new Date(user.createdAt).toLocaleDateString("en-IN", { day:"2-digit", month:"long", year:"numeric" }) : "—"}</small></div><span className="settings-verified"><ShieldCheck size={14}/> Account</span></section>
      <div className="settings-layout">
        <section className="settings-card"><div className="settings-card-heading"><span className="settings-heading-icon"><UserRound size={17}/></span><div><h2>Personal information</h2><p>Update the name and email associated with your account.</p></div></div>
          <form onSubmit={saveProfile} className="settings-form"><label>Full name<input required minLength={2} maxLength={80} value={name} onChange={(e)=>setName(e.target.value)} placeholder="Your name"/></label><label>Email address<input required type="email" maxLength={255} value={email} onChange={(e)=>setEmail(e.target.value)} placeholder="you@example.com"/></label><div className="settings-form-footer"><button className="settings-primary" disabled={profileSaving || !user || (name===user.name && email===user.email)}><Save size={14}/>{profileSaving ? "Saving…" : "Save changes"}</button></div></form>
        </section>
        <section className="settings-card"><div className="settings-card-heading"><span className="settings-heading-icon security"><KeyRound size={17}/></span><div><h2>Password & security</h2><p>Use your current password to set a new one.</p></div></div>
          <form onSubmit={changePassword} className="settings-form"><label>Current password<input required type="password" autoComplete="current-password" value={currentPassword} onChange={(e)=>setCurrentPassword(e.target.value)} placeholder="Enter current password"/></label><label>New password<input required type="password" minLength={8} autoComplete="new-password" value={newPassword} onChange={(e)=>setNewPassword(e.target.value)} placeholder="At least 8 characters"/></label><label>Confirm new password<input required type="password" minLength={8} autoComplete="new-password" value={confirmPassword} onChange={(e)=>setConfirmPassword(e.target.value)} placeholder="Re-enter new password"/></label><div className="settings-form-footer"><button className="settings-primary" disabled={passwordSaving || !currentPassword || !newPassword || !confirmPassword}><ShieldCheck size={14}/>{passwordSaving ? "Updating…" : "Update password"}</button></div></form>
        </section>
      </div>
      <p className="settings-security-note"><ShieldCheck size={14}/> Your password is securely hashed before it is stored. Never share your password or verification codes.</p>
    </>}
  </main>;
}
