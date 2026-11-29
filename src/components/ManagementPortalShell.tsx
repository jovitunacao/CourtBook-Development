import React, { useState } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import {
  Shield,
  Calendar,
  SlidersHorizontal,
  LogIn,
  UserPlus,
  ArrowLeft,
  PanelLeftClose,
  PanelLeftOpen,
  LayoutGrid,
  BarChart3,
  Wallet,
  ListChecks,
  Lock,
  ExternalLink,
} from 'lucide-react';
import { useSupabaseAuth } from '../context/SupabaseAuthContext';
import { BrandLogo } from './BrandLogo';
import type { AdminDashboardTab } from './AdminPage';

interface ProtectedManagementGateProps {
  targetLabel: string;
  onOpenSignIn: () => void;
  onOpenPartnerRegister: () => void;
}

export const ProtectedManagementGate: React.FC<ProtectedManagementGateProps> = ({
  targetLabel,
  onOpenSignIn,
  onOpenPartnerRegister,
}) => {
  const navigate = useNavigate();

  return (
    <div className="min-h-[calc(100vh-140px)] bg-[#F5F7FA] py-14 px-4 sm:px-6 lg:px-8 flex items-center justify-center">
      <div
        data-testid="protected-management-gate"
        className="max-w-lg w-full bg-white rounded-2xl border border-slate-200 p-7 sm:p-9 shadow-sm space-y-6"
      >
        <div className="space-y-4">
          <BrandLogo variant="gate" surface="light" />
          <div className="flex items-start gap-4">
            <div className="w-11 h-11 rounded-xl bg-[#051332] text-white flex items-center justify-center shrink-0">
              <Shield className="w-5 h-5 text-[#38BDF8]" />
            </div>
            <div className="space-y-1.5">
              <p className="text-xs font-semibold uppercase tracking-wider text-[#155DFB]">
                Restricted Management Route
              </p>
              <h1 className="text-xl sm:text-2xl font-extrabold text-[#051332] tracking-tight">
                Sign in to access {targetLabel}
              </h1>
              <p className="text-sm text-slate-600 leading-relaxed">
                This portal is restricted to verified facility owners, administrators, and authorized staff members.
              </p>
            </div>
          </div>
        </div>

        <div className="flex flex-col sm:flex-row gap-3 pt-2">
          <button
            type="button"
            onClick={onOpenSignIn}
            className="flex-1 min-h-[44px] px-5 py-2.5 rounded-xl bg-[#155DFB] hover:bg-[#104ad6] text-white text-sm font-bold flex items-center justify-center gap-2 transition-colors cursor-pointer"
          >
            <LogIn className="w-4 h-4" />
            <span>Owner &amp; Staff Login</span>
          </button>

          <button
            type="button"
            onClick={onOpenPartnerRegister}
            className="flex-1 min-h-[44px] px-5 py-2.5 rounded-xl bg-white hover:bg-slate-50 border border-slate-200 text-[#051332] text-sm font-semibold flex items-center justify-center gap-2 transition-colors cursor-pointer"
          >
            <UserPlus className="w-4 h-4 text-slate-600" />
            <span>Partner Sign-Up</span>
          </button>
        </div>

        <div className="pt-4 border-t border-slate-100 flex flex-wrap items-center justify-between gap-3 text-xs font-semibold">
          <button
            type="button"
            onClick={() => navigate('/')}
            className="text-slate-600 hover:text-[#051332] flex items-center gap-1.5 cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Return to Homepage</span>
          </button>
          <button
            type="button"
            onClick={() => navigate('/book/sport')}
            className="text-[#155DFB] hover:text-[#104ad6] cursor-pointer"
          >
            Looking to book a court?
          </button>
        </div>
      </div>
    </div>
  );
};

interface ManagementPortalNavProps {
  activeAdminTab?: AdminDashboardTab;
  onSelectAdminTab?: (tab: AdminDashboardTab) => void;
  children?: React.ReactNode;
}

export const ManagementPortalNav: React.FC<ManagementPortalNavProps> = ({
  activeAdminTab = 'overview',
  onSelectAdminTab,
  children,
}) => {
  const navigate = useNavigate();
  const location = useLocation();
  const { staffData, demoProfile, isDemoSession, activePortalRole } = useSupabaseAuth();
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);

  const isAdmin = location.pathname.startsWith('/admin');
  const isSettings = location.pathname.startsWith('/settings');
  const orgName = staffData?.activeOrganization?.name || demoProfile?.orgName || 'LockACourt Portal';
  const roleLabel = activePortalRole || staffData?.activeRole || demoProfile?.role || 'staff';
  const isFinancialAuthorized = roleLabel === 'owner' || roleLabel === 'admin';

  const adminSections: Array<{
    id: AdminDashboardTab;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
  }> = [
    { id: 'overview', label: 'Executive Overview', icon: LayoutGrid },
    { id: 'calendar', label: 'Schedule Calendar', icon: Calendar },
    { id: 'analytics', label: 'Occupancy & Courts', icon: BarChart3 },
    {
      id: 'financials',
      label: isFinancialAuthorized ? 'Financial Intelligence' : 'Financial Access',
      icon: isFinancialAuthorized ? Wallet : Lock,
    },
    { id: 'reservations', label: 'Reservations Log', icon: ListChecks },
  ];

  const handleNavigateAdminSection = (tab: AdminDashboardTab) => {
    if (!isAdmin) {
      navigate('/admin');
    }
    onSelectAdminTab?.(tab);
  };

  return (
    <div className="min-h-[calc(100vh-96px)] bg-[#F5F7FA] lg:flex">
      {/* Persistent Midnight Navy Sidebar (Desktop) & Top Portal Strip (< lg) */}
      <aside
        data-testid="management-portal-nav"
        className={`bg-[#051332] text-white border-b lg:border-b-0 lg:border-r border-white/10 shrink-0 transition-all duration-200 ${
          sidebarCollapsed ? 'lg:w-[82px]' : 'lg:w-64'
        }`}
      >
        <div className="px-3 sm:px-5 py-3 lg:p-4 lg:sticky lg:top-[104px] lg:h-[calc(100vh-104px)] flex flex-col justify-between gap-3 lg:gap-4">
          <div className="space-y-3 lg:space-y-5">
            {/* Brand Header + Collapse Control */}
            <div
              className={`flex items-center justify-between gap-2 ${
                sidebarCollapsed ? 'lg:flex-col lg:gap-3' : ''
              }`}
            >
              <div className="flex items-center gap-2.5 min-w-0">
                {/* Mobile / Tablet emblem (< lg) */}
                <div className="lg:hidden shrink-0">
                  <BrandLogo variant="sidebar-collapsed" surface="dark" />
                </div>
                {/* Desktop full LockACourt logo when expanded, standalone emblem when collapsed */}
                <div className="hidden lg:flex items-center shrink-0">
                  <BrandLogo
                    variant={sidebarCollapsed ? 'sidebar-collapsed' : 'sidebar-expanded'}
                    surface="dark"
                  />
                </div>
                <div className="lg:hidden min-w-0">
                  <span className="font-bold text-xs sm:text-sm truncate block text-white">
                    {orgName}
                  </span>
                  <span className="text-[11px] text-slate-300 capitalize block">
                    {roleLabel}
                    {isDemoSession ? ' (Preview)' : ''}
                  </span>
                </div>
              </div>

              <button
                type="button"
                data-testid="sidebar-collapse-btn"
                aria-label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
                title={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
                onClick={() => setSidebarCollapsed((c) => !c)}
                className="hidden lg:inline-flex p-1.5 rounded-lg text-slate-300 hover:text-white hover:bg-white/10 transition-colors cursor-pointer shrink-0"
              >
                {sidebarCollapsed ? (
                  <PanelLeftOpen className="w-4 h-4" />
                ) : (
                  <PanelLeftClose className="w-4 h-4" />
                )}
              </button>
            </div>

            {/* Desktop Organization / Role Summary */}
            {!sidebarCollapsed && (
              <div className="hidden lg:block rounded-xl bg-white/[0.06] border border-white/10 p-3 space-y-1">
                <p className="text-xs font-bold text-white truncate">{orgName}</p>
                <div className="flex items-center justify-between gap-2 text-[11px]">
                  <span className="text-[#38BDF8] font-semibold capitalize">
                    {roleLabel}
                    {isDemoSession ? ' (Preview)' : ''}
                  </span>
                  <span className="text-[#A3E635] font-semibold">Tenant Active</span>
                </div>
              </div>
            )}

            {/* Primary Portal Navigation */}
            <nav
              aria-label="Management portal navigation"
              className="flex flex-wrap lg:flex-col items-center lg:items-stretch gap-1.5"
            >
              <button
                type="button"
                onClick={() => navigate('/admin')}
                title="Owner Admin"
                className={`min-h-[38px] px-3 py-2 rounded-xl text-xs font-bold flex items-center gap-2 whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                  sidebarCollapsed ? 'lg:justify-center lg:px-2' : ''
                } ${
                  isAdmin
                    ? 'bg-[#155DFB] text-white shadow-xs'
                    : 'text-slate-300 hover:text-white hover:bg-white/10'
                }`}
              >
                <Calendar className="w-4 h-4 shrink-0" />
                <span className={sidebarCollapsed ? 'lg:hidden' : ''}>Owner Admin</span>
              </button>

              {/* Desktop Expanded Quick Section Links inside Admin */}
              {isAdmin && !sidebarCollapsed && (
                <div className="hidden lg:flex flex-col gap-1 pl-3 ml-2 border-l border-white/15 py-1">
                  {adminSections.map((sec) => {
                    const Icon = sec.icon;
                    const active = activeAdminTab === sec.id;
                    return (
                      <button
                        key={sec.id}
                        type="button"
                        data-testid={`sidebar-section-${sec.id}`}
                        onClick={() => handleNavigateAdminSection(sec.id)}
                        className={`px-2.5 py-1.5 rounded-lg text-[11px] font-semibold flex items-center gap-2 transition-colors cursor-pointer text-left ${
                          active
                            ? 'bg-white/15 text-[#38BDF8]'
                            : 'text-slate-300 hover:text-white hover:bg-white/10'
                        }`}
                      >
                        <Icon className="w-3.5 h-3.5 shrink-0" />
                        <span className="truncate">{sec.label}</span>
                      </button>
                    );
                  })}
                </div>
              )}

              <button
                type="button"
                onClick={() => navigate('/settings')}
                title="Facility Settings"
                className={`min-h-[38px] px-3 py-2 rounded-xl text-xs font-bold flex items-center gap-2 whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                  sidebarCollapsed ? 'lg:justify-center lg:px-2' : ''
                } ${
                  isSettings
                    ? 'bg-[#155DFB] text-white shadow-xs'
                    : 'text-slate-300 hover:text-white hover:bg-white/10'
                }`}
              >
                <SlidersHorizontal className="w-4 h-4 shrink-0" />
                <span className={sidebarCollapsed ? 'lg:hidden' : ''}>Facility Settings</span>
              </button>
            </nav>
          </div>

          {/* Desktop Sidebar Footer Attribution */}
          {!sidebarCollapsed && (
            <div className="hidden lg:block pt-3 border-t border-white/10 text-[11px] text-slate-400 space-y-1.5">
              <button
                type="button"
                onClick={() => navigate('/book/sport')}
                className="w-full px-2.5 py-1.5 rounded-lg text-slate-300 hover:text-white hover:bg-white/10 transition-colors flex items-center justify-between text-xs font-semibold cursor-pointer"
              >
                <span>Public Booking Flow</span>
                <ExternalLink className="w-3.5 h-3.5 text-[#38BDF8]" />
              </button>
              <p className="px-2.5 text-[10px] text-slate-400">
                LockACourt · Operated by AratReserve
              </p>
            </div>
          )}
        </div>
      </aside>

      {/* Main Portal Workspace */}
      <div className="flex-1 min-w-0">{children}</div>
    </div>
  );
};
