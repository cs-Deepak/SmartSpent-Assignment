import { useCallback, useEffect, useState } from "react";
import { Bell, CheckCheck, Check, Trash2, FileText, AlertTriangle, Info, RefreshCw } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { apiRequest } from "../lib/api";
import "../notifications.css";

type NotificationItem = {
  id: string;
  type: string;
  title: string;
  message: string;
  link: string | null;
  readAt: string | null;
  createdAt: string;
};
type NotificationData = { notifications: NotificationItem[]; unreadCount: number };

function notificationIcon(type: string) {
  if (type.startsWith("STATEMENT")) return FileText;
  if (type.includes("ALERT")) return AlertTriangle;
  return Info;
}

export default function NotificationsPage() {
  const navigate = useNavigate();
  const [items, setItems] = useState<NotificationItem[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [filter, setFilter] = useState<"ALL" | "UNREAD">("ALL");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const result = await apiRequest<NotificationData>(`/notifications?unreadOnly=${filter === "UNREAD"}&limit=50`);
      setItems(result.data?.notifications ?? []);
      setUnreadCount(result.data?.unreadCount ?? 0);
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load notifications.");
    } finally { setLoading(false); }
  }, [filter]);

  useEffect(() => { void load(); }, [load]);

  async function markRead(id: string) {
    setBusy(id);
    try { await apiRequest(`/notifications/${id}/read`, { method: "PATCH" }); await load(); }
    catch (e) { setError(e instanceof Error ? e.message : "Could not update notification."); }
    finally { setBusy(null); }
  }
  async function markAllRead() {
    setBusy("all");
    try { await apiRequest("/notifications/read-all", { method: "PATCH" }); await load(); }
    catch (e) { setError(e instanceof Error ? e.message : "Could not update notifications."); }
    finally { setBusy(null); }
  }
  async function remove(id: string) {
    setBusy(id);
    try { await apiRequest(`/notifications/${id}`, { method: "DELETE" }); await load(); }
    catch (e) { setError(e instanceof Error ? e.message : "Could not delete notification."); }
    finally { setBusy(null); }
  }

  return <main className="notifications-page">
    <header className="notifications-heading">
      <div><span className="preview-kicker">UPDATES & ACTIVITY</span><h1>Notifications</h1><p>Stay on top of statement processing and account activity.</p></div>
      <button className="notifications-mark-all" type="button" disabled={!unreadCount || busy === "all"} onClick={() => void markAllRead()}><CheckCheck size={16}/>{busy === "all" ? "Updating…" : "Mark all as read"}</button>
    </header>
    <section className="notifications-panel">
      <div className="notifications-toolbar">
        <div className="notifications-tabs">
          <button className={filter === "ALL" ? "active" : ""} onClick={() => setFilter("ALL")}>All</button>
          <button className={filter === "UNREAD" ? "active" : ""} onClick={() => setFilter("UNREAD")}>Unread <span>{unreadCount}</span></button>
        </div>
        <button className="notifications-refresh" type="button" onClick={() => { setLoading(true); void load(); }}><RefreshCw size={14}/> Refresh</button>
      </div>
      {error && <div className="notifications-error">{error}</div>}
      {loading ? <div className="notifications-empty"><RefreshCw size={18}/> Loading notifications…</div> :
        items.length === 0 ? <div className="notifications-empty"><Bell size={24}/><strong>You're all caught up</strong><span>New updates will appear here.</span></div> :
        <div className="notifications-list">{items.map((item) => {
          const Icon = notificationIcon(item.type);
          return <article className={item.readAt ? "notification-item read" : "notification-item unread"} key={item.id}>
            <div className="notification-type-icon"><Icon size={18}/></div>
            <button className="notification-copy" type="button" onClick={() => { if (!item.readAt) void markRead(item.id); if (item.link) navigate(item.link); }}>
              <span className="notification-title">{item.title}{!item.readAt && <i/>}</span>
              <span className="notification-message">{item.message}</span>
              <time>{new Date(item.createdAt).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}</time>
            </button>
            <div className="notification-actions">
              {!item.readAt && <button title="Mark as read" aria-label="Mark as read" disabled={busy === item.id} onClick={() => void markRead(item.id)}><Check size={15}/></button>}
              <button title="Delete notification" aria-label="Delete notification" disabled={busy === item.id} onClick={() => void remove(item.id)}><Trash2 size={15}/></button>
            </div>
          </article>;
        })}</div>}
    </section>
  </main>;
}
