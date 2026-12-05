import { useEffect, useState } from "react";
import { Bell, ChevronDown, CircleUserRound, LogOut, Wallet } from "lucide-react";
import { Link, useNavigate } from "react-router-dom";
import { apiRequest } from "../lib/api";

type StoredUser = { name?: string; email?: string };
type NotificationCount = { unreadCount: number };

export default function TopNav() {
  const navigate = useNavigate();
  const [profileOpen, setProfileOpen] = useState(false);
  const [unreadCount, setUnreadCount] = useState(0);
  let user: StoredUser = {};
  try { user = JSON.parse(localStorage.getItem("smartspend_user") ?? "{}") as StoredUser; }
  catch { user = {}; }

  useEffect(() => {
    let active = true;
    const loadCount = async () => {
      try {
        const result = await apiRequest<NotificationCount>("/notifications?limit=1");
        if (active) setUnreadCount(result.data?.unreadCount ?? 0);
      } catch { /* Keep the navigation usable if notifications are temporarily unavailable. */ }
    };
    void loadCount();
    const interval = window.setInterval(() => void loadCount(), 30000);
    return () => { active = false; window.clearInterval(interval); };
  }, []);

  function signOut() {
    localStorage.removeItem("smartspend_token");
    localStorage.removeItem("smartspend_user");
    navigate("/login", { replace: true });
  }

  return <header className="top-nav">
    <Link className="nav-brand" to="/dashboard" aria-label="SmartSpend home">
      <span className="nav-brand-mark"><Wallet size={20} strokeWidth={2.2} /></span>
      <span className="nav-brand-name">SmartSpend<span>.</span></span>
    </Link>
    <div className="nav-actions">
      <button className="nav-icon-button" type="button" aria-label={unreadCount ? `Notifications, ${unreadCount} unread` : "Notifications"} onClick={() => { setProfileOpen(false); navigate("/notifications"); }}>
        <Bell size={18} strokeWidth={1.8} />
        {unreadCount > 0 && <span className="nav-notification-count">{unreadCount > 99 ? "99+" : unreadCount}</span>}
      </button>
      <div className="nav-popover-wrap">
        <button className={profileOpen ? "profile-trigger is-open" : "profile-trigger"} type="button" aria-label="Open profile menu" aria-expanded={profileOpen} onClick={() => setProfileOpen((open) => !open)}>
          <CircleUserRound size={19} strokeWidth={1.7} /><ChevronDown className="profile-chevron" size={12} />
        </button>
        {profileOpen && <div className="nav-popover profile-popover">
          <div className="profile-summary"><strong>{user.name || "SmartSpend user"}</strong>{user.email && <span>{user.email}</span>}</div>
          <button className="signout-action" type="button" onClick={signOut}><LogOut size={14} /> Sign out</button>
        </div>}
      </div>
    </div>
  </header>;
}
