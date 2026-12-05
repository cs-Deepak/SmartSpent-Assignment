import { NavLink } from "react-router-dom";
import {
  ArrowLeftRight,
  ChartNoAxesCombined,
  FileChartColumnIncreasing,
  LayoutDashboard,
  Tags,
  WalletCards,
  FileUp,
  Settings,
  Bell,
} from "lucide-react";

const navigation = [
  { label: "Dashboard", to: "/dashboard", icon: LayoutDashboard },
  { label: "Transactions", to: "/transactions", icon: ArrowLeftRight },
  { label: "Reports", to: "/reports", icon: FileChartColumnIncreasing },
  { label: "Accounts", to: "/accounts", icon: WalletCards },
  { label: "Statements", to: "/statements", icon: FileUp },
  { label: "Notifications", to: "/notifications", icon: Bell },
  { label: "Categories", to: "/categories", icon: Tags },
];

export default function Sidebar() {
  return (
    <aside className="app-sidebar">
      <div className="sidebar-section-label">WORKSPACE</div>
      <nav className="sidebar-navigation" aria-label="Main navigation">
        {navigation.map(({ label, to, icon: Icon }) => (
          <NavLink
            key={to}
            to={to}
            className={({ isActive }) => isActive ? "sidebar-link active" : "sidebar-link"}
          >
            <Icon size={18} strokeWidth={1.8} />
            <span>{label}</span>
          </NavLink>
        ))}
      </nav>

      <div className="sidebar-bottom">
        <div className="sidebar-insight-icon"><ChartNoAxesCombined size={17} /></div>
        <strong>Spend smarter.</strong>
        <p>Small insights can make a big difference to your money.</p>
      </div>
      <NavLink to="/settings" className={({ isActive }) => isActive ? "sidebar-link sidebar-settings active" : "sidebar-link sidebar-settings"}>
        <Settings size={18} strokeWidth={1.8} />
        <span>Settings</span>
      </NavLink>
    </aside>
  );
}
