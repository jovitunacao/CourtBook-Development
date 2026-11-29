import React from 'react';
import {
  Bell,
  CheckCheck,
  Clock,
  CheckCircle2,
  XCircle,
  Shield,
  Wallet,
  X,
  ArrowRight,
} from 'lucide-react';
import { DashboardNotificationItem } from '../../lib/dashboardAnalytics';

interface NotificationCenterDrawerProps {
  isOpen: boolean;
  onToggle: () => void;
  onClose: () => void;
  notifications: DashboardNotificationItem[];
  readIds: Record<string, boolean>;
  onMarkRead: (id: string) => void;
  onMarkAllRead: () => void;
  onNavigateTab: (tab: 'overview' | 'calendar' | 'analytics' | 'reservations' | 'financials') => void;
}

export const NotificationCenterTrigger: React.FC<{
  unreadCount: number;
  isOpen: boolean;
  onClick: () => void;
}> = ({ unreadCount, isOpen, onClick }) => (
  <button
    type="button"
    data-testid="notification-center-trigger"
    onClick={onClick}
    aria-expanded={isOpen}
    className={`px-3.5 py-2 rounded-xl border text-xs font-bold inline-flex items-center gap-2 transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
      isOpen
        ? 'bg-[#101828] text-white border-[#101828]'
        : 'bg-white hover:bg-slate-50 text-[#101828] border-slate-200'
    }`}
  >
    <Bell className="w-4 h-4 text-[#155DFB]" />
    <span>Notifications</span>
    {unreadCount > 0 && (
      <span
        data-testid="notification-unread-badge"
        className="px-1.5 py-0.5 rounded-md bg-[#155DFB] text-white font-mono text-[10px] leading-none"
      >
        {unreadCount}
      </span>
    )}
  </button>
);

export const NotificationCenterPanel: React.FC<NotificationCenterDrawerProps> = ({
  isOpen,
  onClose,
  notifications,
  readIds,
  onMarkRead,
  onMarkAllRead,
  onNavigateTab,
}) => {
  if (!isOpen) return null;

  const unreadCount = notifications.filter((n) => !readIds[n.id]).length;

  const getIcon = (category: DashboardNotificationItem['category']) => {
    if (category === 'action_required') return Clock;
    if (category === 'booking') return CheckCircle2;
    if (category === 'cancellation') return XCircle;
    if (category === 'finance') return Wallet;
    return Shield;
  };

  return (
    <section
      data-testid="notification-center-panel"
      aria-label="Facility Notification Center"
      className="bg-white rounded-2xl border border-slate-200 shadow-lg overflow-hidden animate-in fade-in duration-150"
    >
      <div className="px-5 py-3.5 bg-[#101828] text-white flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Bell className="w-4 h-4 text-blue-300" />
          <h3 className="text-sm font-extrabold">Notification Center</h3>
          <span className="text-xs text-slate-300 font-mono">
            ({unreadCount} unread)
          </span>
        </div>

        <div className="flex items-center gap-2">
          {unreadCount > 0 && (
            <button
              type="button"
              onClick={onMarkAllRead}
              className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-blue-300 inline-flex items-center gap-1 cursor-pointer"
            >
              <CheckCheck className="w-3.5 h-3.5" />
              <span>Mark all read</span>
            </button>
          )}
          <button
            type="button"
            aria-label="Close notifications"
            onClick={onClose}
            className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {notifications.length === 0 ? (
        <div className="p-8 text-center text-xs text-slate-500">
          No new alerts for this facility.
        </div>
      ) : (
        <div className="divide-y divide-slate-100 max-h-96 overflow-y-auto">
          {notifications.map((item) => {
            const Icon = getIcon(item.category);
            const isRead = Boolean(readIds[item.id]);

            return (
              <div
                key={item.id}
                className={`px-5 py-3.5 flex items-start justify-between gap-4 transition-colors ${
                  isRead ? 'bg-white' : 'bg-blue-50/35'
                }`}
              >
                <div className="flex items-start gap-3 min-w-0">
                  <div
                    className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 mt-0.5 ${
                      item.severity === 'high'
                        ? 'bg-amber-100 text-amber-800'
                        : item.category === 'finance'
                        ? 'bg-slate-100 text-[#101828]'
                        : 'bg-blue-50 text-[#155DFB]'
                    }`}
                  >
                    <Icon className="w-4 h-4" />
                  </div>
                  <div className="space-y-0.5 min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-extrabold text-[#101828] truncate">
                        {item.title}
                      </span>
                      {!isRead && (
                        <span className="w-2 h-2 rounded-full bg-[#155DFB] shrink-0" />
                      )}
                    </div>
                    <p className="text-xs text-slate-600 leading-relaxed">
                      {item.message}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  {!isRead && (
                    <button
                      type="button"
                      onClick={() => onMarkRead(item.id)}
                      className="text-[11px] font-semibold text-slate-500 hover:text-[#101828] cursor-pointer whitespace-nowrap"
                    >
                      Mark read
                    </button>
                  )}
                  {item.targetTab && (
                    <button
                      type="button"
                      onClick={() => {
                        onMarkRead(item.id);
                        onNavigateTab(item.targetTab!);
                        onClose();
                      }}
                      className="px-2.5 py-1 rounded-lg bg-white hover:bg-slate-50 border border-slate-200 text-[11px] font-bold text-[#155DFB] inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                    >
                      <span>View</span>
                      <ArrowRight className="w-3 h-3" />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
};
