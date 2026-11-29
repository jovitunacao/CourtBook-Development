import React from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import {
  Shield,
  Calendar,
  SlidersHorizontal,
  LogIn,
  UserPlus,
  ArrowLeft,
  Building2,
} from 'lucide-react';
import { useSupabaseAuth } from '../context/SupabaseAuthContext';
import { BrandLogo } from './BrandLogo';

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
          <BrandLogo variant="gate" />
          <div className="flex items-start gap-4">
            <div className="w-11 h-11 rounded-xl bg-[#101828] text-white flex items-center justify-center shrink-0">
              <Shield className="w-5 h-5" />
            </div>
            <div className="space-y-1.5">
              <p className="text-xs font-semibold uppercase tracking-wider text-[#155DFB]">
                Restricted Management Route
              </p>
              <h1 className="text-xl sm:text-2xl font-extrabold text-[#101828] tracking-tight">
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
            className="flex-1 min-h-[44px] px-5 py-2.5 rounded-xl bg-[#155DFB] hover:bg-blue-700 text-white text-sm font-bold flex items-center justify-center gap-2 transition-colors cursor-pointer"
          >
            <LogIn className="w-4 h-4" />
            <span>Owner &amp; Staff Login</span>
          </button>

          <button
            type="button"
            onClick={onOpenPartnerRegister}
            className="flex-1 min-h-[44px] px-5 py-2.5 rounded-xl bg-white hover:bg-slate-50 border border-slate-200 text-slate-800 text-sm font-semibold flex items-center justify-center gap-2 transition-colors cursor-pointer"
          >
            <UserPlus className="w-4 h-4 text-slate-600" />
            <span>Partner Sign-Up</span>
          </button>
        </div>

        <div className="pt-4 border-t border-slate-100 flex flex-wrap items-center justify-between gap-3 text-xs font-semibold">
          <button
            type="button"
            onClick={() => navigate('/')}
            className="text-slate-600 hover:text-slate-900 flex items-center gap-1.5 cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Return to Homepage</span>
          </button>
          <button
            type="button"
            onClick={() => navigate('/book/sport')}
            className="text-blue-600 hover:text-blue-700 cursor-pointer"
          >
            Looking to book a court?
          </button>
        </div>
      </div>
    </div>
  );
};

export const ManagementPortalNav: React.FC = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const { staffData, demoProfile, isDemoSession, activePortalRole } = useSupabaseAuth();

  const isAdmin = location.pathname.startsWith('/admin');
  const isSettings = location.pathname.startsWith('/settings');
  const orgName = staffData?.activeOrganization?.name || demoProfile?.orgName || 'LockaCourt Portal';
  const roleLabel = activePortalRole || staffData?.activeRole || demoProfile?.role || 'staff';

  return (
    <div
      data-testid="management-portal-nav"
      className="bg-[#101828] text-white border-b border-slate-800"
    >
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="hidden sm:inline-flex shrink-0">
            <BrandLogo variant="compact" />
          </div>
          <Building2 className="w-4 h-4 text-blue-400 shrink-0 sm:hidden" />
          <div className="flex items-center gap-2 text-xs sm:text-sm min-w-0">
            <span className="font-bold truncate">{orgName}</span>
            <span aria-hidden="true" className="text-slate-500">·</span>
            <span className="text-slate-300 capitalize whitespace-nowrap">
              {roleLabel}{isDemoSession ? ' (Preview)' : ''}
            </span>
          </div>
        </div>

        <nav
          aria-label="Management portal navigation"
          className="flex items-center gap-2"
        >
          <button
            type="button"
            onClick={() => navigate('/admin')}
            className={`min-h-[38px] px-3.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
              isAdmin
                ? 'bg-[#155DFB] text-white'
                : 'text-slate-300 hover:text-white hover:bg-slate-800'
            }`}
          >
            <Calendar className="w-3.5 h-3.5" />
            <span>Owner Admin</span>
          </button>

          <button
            type="button"
            onClick={() => navigate('/settings')}
            className={`min-h-[38px] px-3.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
              isSettings
                ? 'bg-[#155DFB] text-white'
                : 'text-slate-300 hover:text-white hover:bg-slate-800'
            }`}
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            <span>Facility Settings</span>
          </button>
        </nav>
      </div>
    </div>
  );
};
