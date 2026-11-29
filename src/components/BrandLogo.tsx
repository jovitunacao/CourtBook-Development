import React, { useState } from 'react';

export const LOCKACOURT_LOGO_SRC =
  '/assets/aistudio/C48B097B-A80A-4747-B0DC-131E9A2EBC70_bdd4419e.png';

export type BrandLogoVariant = 'header' | 'compact' | 'footer' | 'gate';

interface BrandLogoProps {
  variant?: BrandLogoVariant;
  className?: string;
}

export const BrandLogo: React.FC<BrandLogoProps> = ({
  variant = 'header',
  className = '',
}) => {
  const [imgFailed, setImgFailed] = useState(false);

  const containerStyle: Record<BrandLogoVariant, string> = {
    header:
      'bg-[#051332] px-2.5 py-1 rounded-xl border border-[#0c2354]/40 inline-flex items-center shadow-xs',
    compact:
      'bg-[#051332] px-2 py-1 rounded-lg border border-[#0c2354]/50 inline-flex items-center shrink-0',
    footer:
      'bg-[#051332] px-3 py-1.5 rounded-xl border border-slate-800 inline-flex items-center shadow-xs',
    gate:
      'bg-[#051332] px-3.5 py-2 rounded-xl border border-[#0c2354]/40 inline-flex items-center shadow-xs',
  };

  const imgSize: Record<BrandLogoVariant, string> = {
    header: 'h-7 sm:h-8 w-auto object-contain block select-none',
    compact: 'h-6 w-auto object-contain block select-none',
    footer: 'h-10 sm:h-11 w-auto object-contain block select-none',
    gate: 'h-9 w-auto object-contain block select-none',
  };

  if (imgFailed) {
    return (
      <span className={`inline-flex items-center gap-2 ${className}`}>
        <span className="w-8 h-8 rounded-lg bg-[#155DFB] flex items-center justify-center text-white font-extrabold text-sm tracking-tight">
          L
        </span>
        <span className="font-extrabold text-lg tracking-tight text-[#101828]">
          LockaCourt
        </span>
      </span>
    );
  }

  return (
    <span className={`${containerStyle[variant]} ${className}`}>
      <img
        src={LOCKACOURT_LOGO_SRC}
        alt="LockaCourt - Sports Court Reservations"
        referrerPolicy="no-referrer"
        onError={() => setImgFailed(true)}
        className={imgSize[variant]}
      />
      <span className="sr-only">LockaCourt</span>
    </span>
  );
};
