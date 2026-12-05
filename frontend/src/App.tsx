import { BrowserRouter, Navigate, Route, Routes, useLocation } from "react-router-dom";
import Sidebar from "./components/Sidebar";
import TopNav from "./components/TopNav";
import LoginPage from "./pages/LoginPage";
import RegisterPage from "./pages/RegisterPage";
import StatementsPage from "./pages/StatementsPage";
import DashboardPage from "./pages/DashboardPage";
import TransactionsPage from "./pages/TransactionsPage";
import AccountsPage from "./pages/AccountsPage";
import CategoriesPage from "./pages/CategoriesPage";
import SettingsPage from "./pages/SettingsPage";
import ReportsPage from "./pages/ReportsPage";
import NotificationsPage from "./pages/NotificationsPage";
import { Toaster } from "sonner";

function AppLayout() {
  const location = useLocation();
  const token = localStorage.getItem("smartspend_token");
  const isLoginPage = location.pathname === "/login";
  const isAuthPage = isLoginPage || location.pathname === "/register";

  if (!token && !isAuthPage) return <Navigate to="/login" replace />;

  return (
    <div className="app-shell">
      {isLoginPage || location.pathname === "/register" ? (
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/register" element={<RegisterPage />} />
        </Routes>
      ) : (
        <div className="app-frame">
          <TopNav />
          <div className="workspace-layout">
            <Sidebar />
            <main className="page-main">
              <Routes>
                <Route path="/" element={<Navigate to="/dashboard" replace />} />
                <Route path="/dashboard" element={<DashboardPage />} />
                <Route path="/transactions" element={<TransactionsPage />} />
                <Route path="/reports" element={<ReportsPage />} />
                <Route path="/notifications" element={<NotificationsPage />} />
                <Route path="/accounts" element={<AccountsPage />} />
                <Route path="/statements" element={<StatementsPage />} />
                <Route path="/categories" element={<CategoriesPage />} />
                <Route path="/settings" element={<SettingsPage />} />
                <Route path="*" element={<Navigate to="/dashboard" replace />} />
              </Routes>
            </main>
          </div>
        </div>
      )}
    </div>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <Toaster position="top-right" richColors closeButton visibleToasts={4} duration={3500} />
      <AppLayout />
    </BrowserRouter>
  );
}
