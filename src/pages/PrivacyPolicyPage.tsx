import React from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft, ShieldCheck, Lock, Users, FileCheck2 } from 'lucide-react';

export const PrivacyPolicyPage: React.FC = () => {
  const navigate = useNavigate();

  return (
    <div className="min-h-[calc(100vh-140px)] bg-[#F5F7FA] py-10 sm:py-14 px-4 sm:px-6 lg:px-8">
      <div className="max-w-3xl mx-auto space-y-6">
        <button
          type="button"
          onClick={() => navigate(-1)}
          className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-600 hover:text-[#051332] cursor-pointer"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          <span>Back</span>
        </button>

        <article
          data-testid="privacy-policy-page"
          className="bg-white rounded-2xl border border-slate-200 p-6 sm:p-8 shadow-xs space-y-6"
        >
          <div className="space-y-2 border-b border-slate-100 pb-5">
            <p className="text-xs font-extrabold uppercase tracking-wider text-[#155DFB]">
              LockACourt Legal &amp; Data Protection
            </p>
            <h1 className="text-2xl sm:text-3xl font-extrabold text-[#051332] tracking-tight">
              Privacy Policy &amp; Club Profile Sharing
            </h1>
            <p className="text-xs text-slate-500">
              Effective Date: December 2026 · Operated by AratReserve
            </p>
          </div>

          <section className="space-y-2 text-sm text-slate-700 leading-relaxed">
            <h2 className="text-base font-extrabold text-[#051332] flex items-center gap-2">
              <Users className="w-4 h-4 text-[#155DFB]" />
              <span>1. Information Shared When Applying to a Club</span>
            </h2>
            <p className="text-xs sm:text-sm text-slate-600">
              When you explicitly consent to apply for membership in a LockACourt partner club, only the player profile fields required for membership verification and roster management are shared with authorized administrators and membership officers of that specific club:
            </p>
            <ul className="list-disc pl-5 space-y-1 text-xs sm:text-sm text-slate-600">
              <li>Display name and optional full name (when added to your Player Profile)</li>
              <li>Profile photo (or generated initials if no photo is uploaded)</li>
              <li>City / Municipality</li>
              <li>Preferred sports and self-reported skill levels (distinct from verified ratings)</li>
              <li>Playing experience / bio and LockACourt account registration date</li>
              <li>Your selected membership tier and optional application note</li>
            </ul>
          </section>

          <section className="space-y-2 text-sm text-slate-700 leading-relaxed">
            <h2 className="text-base font-extrabold text-[#051332] flex items-center gap-2">
              <Lock className="w-4 h-4 text-emerald-600" />
              <span>2. Information Kept Strictly Private</span>
            </h2>
            <p className="text-xs sm:text-sm text-slate-600">
              Club administrators and membership officers never receive access to your email address, phone number, residential street address, government IDs, payment cards, wallet credentials, or private authentication metadata through club membership applications.
            </p>
          </section>

          <section className="space-y-2 text-sm text-slate-700 leading-relaxed">
            <h2 className="text-base font-extrabold text-[#051332] flex items-center gap-2">
              <FileCheck2 className="w-4 h-4 text-[#155DFB]" />
              <span>3. Explicit Consent &amp; Immutable Audit Records</span>
            </h2>
            <p className="text-xs sm:text-sm text-slate-600">
              Every new club membership application records the timestamp, policy version, and shared-field scope of your affirmative authorization in an immutable consent ledger. Pending applications can be withdrawn anytime from your Player Portal under My Clubs.
            </p>
          </section>

          <section className="space-y-2 text-sm text-slate-700 leading-relaxed">
            <h2 className="text-base font-extrabold text-[#051332] flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-[#155DFB]" />
              <span>4. Court Bookings &amp; Platform Integrity</span>
            </h2>
            <p className="text-xs sm:text-sm text-slate-600">
              Reservation records, HitPay sandbox/live payment references, and facility schedules remain isolated per participating venue organization with strict row-level access controls.
            </p>
          </section>
        </article>
      </div>
    </div>
  );
};
