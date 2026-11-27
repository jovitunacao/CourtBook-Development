import React from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { ShieldAlert, Layers } from 'lucide-react';

interface FooterProps {
  onNavigate?: (tab: 'home' | 'booking' | 'owners') => void;
}

export const Footer: React.FC<FooterProps> = ({ onNavigate }) => {
  const navigate = useNavigate();
  const location = useLocation();

  const handleNav = (tab: 'home' | 'booking' | 'owners') => {
    onNavigate?.(tab);

    if (tab === 'home') {
      navigate('/');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } else if (tab === 'booking') {
      navigate('/book/sport');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } else if (tab === 'owners') {
      if (location.pathname === '/') {
        const el = document.getElementById('for-owners');
        if (el) {
          el.scrollIntoView({ behavior: 'smooth', block: 'start' });
          return;
        }
      }
      navigate('/#for-owners');
    }
  };

  return (
    <footer className="bg-slate-900 text-slate-400 border-t border-slate-800 text-sm">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-12">
        <div className="grid grid-cols-1 md:grid-cols-4 gap-8">
          {/* Brand info */}
          <div className="md:col-span-2 space-y-3">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-lg bg-blue-600 flex items-center justify-center text-white font-extrabold text-sm">
                L
              </div>
              <span className="text-white font-extrabold text-lg tracking-tight">LockaCourt</span>
            </div>
            <p className="text-slate-400 text-sm max-w-md leading-relaxed">
              Sports court reservation platform for players, clubs, and athletic facilities. Check real-time availability and reserve your court online.
            </p>
            <div className="flex items-center gap-2 text-xs text-slate-300 pt-1">
              <Layers className="w-4 h-4 text-blue-400 shrink-0" />
              <span>
                Operated by{' '}
                <a
                  href="https://aratreserve.com"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-bold text-white hover:text-blue-300 underline underline-offset-2 transition-colors"
                >
                  AratReserve
                </a>
                .
              </span>
            </div>
          </div>

          {/* Public Platform Links */}
          <div>
            <h4 className="text-white font-bold text-xs uppercase tracking-wider mb-3">
              Explore LockaCourt
            </h4>
            <ul className="space-y-2">
              <li>
                <button
                  type="button"
                  onClick={() => handleNav('home')}
                  className="hover:text-white transition-colors cursor-pointer"
                >
                  Home
                </button>
              </li>
              <li>
                <button
                  type="button"
                  onClick={() => handleNav('booking')}
                  className="hover:text-white transition-colors text-blue-400 font-medium cursor-pointer"
                >
                  Book a Court
                </button>
              </li>
              <li>
                <button
                  type="button"
                  onClick={() => handleNav('owners')}
                  className="hover:text-white transition-colors cursor-pointer"
                >
                  For Court Owners
                </button>
              </li>
            </ul>
          </div>

          {/* Booking Verification Notice */}
          <div>
            <h4 className="text-white font-bold text-xs uppercase tracking-wider mb-3 flex items-center gap-1.5">
              <ShieldAlert className="w-4 h-4 text-blue-400 shrink-0" />
              <span>Booking Verification</span>
            </h4>
            <p className="text-xs text-slate-400 leading-relaxed">
              Live bookings at{' '}
              <span className="text-slate-200 font-semibold">lockacourt.com</span>{' '}
              check real-time facility schedules server-side with isolated club inventory.
            </p>
          </div>
        </div>

        <div className="mt-10 pt-6 border-t border-slate-800 flex flex-col sm:flex-row items-center justify-between text-xs text-slate-300 gap-4">
          <p>© {new Date().getFullYear()} LockaCourt · Operated by AratReserve.</p>
          <div className="flex items-center gap-4">
            <span className="text-slate-400">lockacourt.com</span>
          </div>
        </div>
      </div>
    </footer>
  );
};
