import React from 'react';
import { useNavigate } from 'react-router-dom';
import { ShieldCheck, Layers } from 'lucide-react';
import { BrandLogo } from './BrandLogo';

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
    <footer className="bg-[#051332] text-slate-300 border-t border-white/10 text-sm">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-12 sm:py-14">
        <div className="grid grid-cols-1 md:grid-cols-4 gap-8">
          {/* Brand Info */}
          <div className="md:col-span-2 space-y-4">
            <div className="flex items-center">
              <BrandLogo variant="footer" surface="dark" />
            </div>
            <p className="text-slate-300 text-sm max-w-md leading-relaxed">
              Sports court discovery, online scheduling, and venue operations platform built for players and athletic facilities.
            </p>
            <div className="flex items-center gap-2 text-xs text-slate-300 pt-1">
              <Layers className="w-4 h-4 text-[#38BDF8] shrink-0" />
              <span>
                Operated by{' '}
                <a
                  href="https://aratreserve.com"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-bold text-white hover:text-[#38BDF8] underline underline-offset-2 transition-colors"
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
                  className="hover:text-white transition-colors text-[#38BDF8] font-semibold cursor-pointer"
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
              <ShieldCheck className="w-4 h-4 text-[#A3E635] shrink-0" />
              <span>Schedule Integrity</span>
            </h4>
            <p className="text-xs text-slate-300/90 leading-relaxed">
              Live reservations at{' '}
              <span className="text-white font-semibold">lockacourt.com</span>{' '}
              verify facility operating hours, timezone bounds, and conflict-free court availability on the server.
            </p>
          </div>
        </div>

        <div className="mt-10 pt-6 border-t border-white/10 flex flex-col sm:flex-row items-center justify-between text-xs text-slate-400 gap-4">
          <p>© {new Date().getFullYear()} LockACourt · Operated by AratReserve.</p>
          <div className="flex items-center gap-4">
            <button
              type="button"
              onClick={() => {
                navigate('/privacy');
                window.scrollTo({ top: 0, behavior: 'smooth' });
              }}
              className="text-slate-300 hover:text-white font-medium underline underline-offset-2 cursor-pointer"
            >
              Privacy Policy
            </button>
            <span className="text-slate-300 font-medium">lockacourt.com</span>
          </div>
        </div>
      </div>
    </footer>
  );
};
