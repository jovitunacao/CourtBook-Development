import React from 'react';
import { useNavigate } from 'react-router-dom';
import { ShieldCheck, Layers } from 'lucide-react';

interface FooterProps {
  onNavigate?: (tab: 'home' | 'booking' | 'partners') => void;
}

export const Footer: React.FC<FooterProps> = ({ onNavigate }) => {
  const navigate = useNavigate();

  const handleNav = (tab: 'home' | 'booking' | 'partners' | 'directory') => {
    if (tab !== 'directory') {
      onNavigate?.(tab);
    }

    if (tab === 'home') {
      navigate('/');
    } else if (tab === 'booking') {
      navigate('/book/sport');
    } else if (tab === 'partners') {
      navigate('/partners');
    } else {
      navigate('/directory');
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  return (
    <footer className="bg-[#101828] text-slate-400 border-t border-slate-800 text-sm">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-12 sm:py-14">
        <div className="grid grid-cols-1 md:grid-cols-4 gap-8">
          {/* Brand Info */}
          <div className="md:col-span-2 space-y-3.5">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-lg bg-[#155DFB] flex items-center justify-center text-white font-extrabold text-sm">
                L
              </div>
              <span className="text-white font-extrabold text-lg tracking-tight">LockaCourt</span>
            </div>
            <p className="text-slate-300 text-sm max-w-md leading-relaxed">
              Sports court discovery, online scheduling, and venue operations platform built for players and athletic facilities.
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
            <h4 className="text-white font-bold text-xs uppercase tracking-wider mb-3.5">
              Platform
            </h4>
            <ul className="space-y-2.5">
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
                  className="hover:text-white transition-colors text-blue-400 font-semibold cursor-pointer"
                >
                  Book a Court
                </button>
              </li>
              <li>
                <button
                  type="button"
                  onClick={() => handleNav('partners')}
                  className="hover:text-white transition-colors cursor-pointer"
                >
                  For Business
                </button>
              </li>
              <li>
                <button
                  type="button"
                  onClick={() => handleNav('directory')}
                  className="hover:text-white transition-colors cursor-pointer"
                >
                  Venue Directory
                </button>
              </li>
            </ul>
          </div>

          {/* Booking Integrity Notice */}
          <div>
            <h4 className="text-white font-bold text-xs uppercase tracking-wider mb-3.5 flex items-center gap-1.5">
              <ShieldCheck className="w-4 h-4 text-blue-400 shrink-0" />
              <span>Schedule Integrity</span>
            </h4>
            <p className="text-xs text-slate-400 leading-relaxed">
              Live reservations at{' '}
              <span className="text-slate-200 font-semibold">lockacourt.com</span>{' '}
              verify facility operating hours, timezone bounds, and conflict-free court availability on the server.
            </p>
          </div>
        </div>

        <div className="mt-10 pt-6 border-t border-slate-800/80 flex flex-col sm:flex-row items-center justify-between text-xs text-slate-400 gap-4">
          <p>© {new Date().getFullYear()} LockaCourt · Operated by AratReserve.</p>
          <div className="flex items-center gap-4">
            <span className="text-slate-300 font-medium">lockacourt.com</span>
          </div>
        </div>
      </div>
    </footer>
  );
};
