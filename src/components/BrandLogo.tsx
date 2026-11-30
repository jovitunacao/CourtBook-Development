import React, { useState } from 'react';

export const LOCKACOURT_LOGO_FULL_DARK = '/assets/brand/lockacourt-logo-full-dark.png';
export const LOCKACOURT_LOGO_FULL_LIGHT = '/assets/brand/lockacourt-logo-full-light.png';
export const LOCKACOURT_EMBLEM_DARK = '/assets/brand/lockacourt-emblem-dark.png';
export const LOCKACOURT_EMBLEM_LIGHT = '/assets/brand/lockacourt-emblem-light.png';
export const LOCKACOURT_LOGO_SRC = LOCKACOURT_LOGO_FULL_DARK;

export type BrandLogoVariant =
  | 'header'
  | 'desktop-header'
  | 'mobile-header'
  | 'compact'
  | 'footer'
  | 'auth'
  | 'onboarding'
  | 'sidebar-expanded'
  | 'sidebar-collapsed'
  | 'confirmation'
  | 'gate';

export type BrandLogoSurface = 'dark' | 'light';

interface BrandLogoProps {
  variant?: BrandLogoVariant;
  surface?: BrandLogoSurface;
  className?: string;
}

const DEFAULT_SURFACE_BY_VARIANT: Record<BrandLogoVariant, BrandLogoSurface> = {
  header: 'dark',
  'desktop-header': 'dark',
  'mobile-header': 'dark',
  compact: 'dark',
  footer: 'dark',
  auth: 'dark',
  onboarding: 'dark',
  'sidebar-expanded': 'dark',
  'sidebar-collapsed': 'dark',
  confirmation: 'dark',
  gate: 'light',
};

const SIZE_CLASSES_BY_VARIANT: Record<BrandLogoVariant, string> = {
  // Desktop 276px (~58.6px tall), mobile 196-204px (~42px tall), zero wrapper box
  header: 'w-[188px] min-[360px]:w-[202px] md:w-[276px] h-auto object-contain block select-none',
  'desktop-header': 'w-[280px] h-auto object-contain block select-none',
  'mobile-header': 'w-[202px] h-auto object-contain block select-none',
  compact: 'w-[144px] h-auto object-contain block select-none',
  footer: 'w-[236px] sm:w-[268px] h-auto object-contain block select-none',
  auth: 'w-[204px] sm:w-[228px] h-auto object-contain block select-none',
  onboarding: 'w-[196px] sm:w-[224px] h-auto object-contain block select-none',
  'sidebar-expanded': 'w-[184px] h-auto object-contain block select-none',
  'sidebar-collapsed': 'w-10 h-auto object-contain block select-none',
  confirmation: 'w-[144px] sm:w-[164px] h-auto object-contain block select-none',
  gate: 'w-[216px] sm:w-[244px] h-auto object-contain block select-none',
};

export const BrandLogo: React.FC<BrandLogoProps> = ({
  variant = 'header',
  surface,
  className = '',
}) => {
  const [imgFailed, setImgFailed] = useState(false);

  const resolvedSurface = surface || DEFAULT_SURFACE_BY_VARIANT[variant];
  const isEmblemOnly = variant === 'sidebar-collapsed';

  const logoSrc = isEmblemOnly
    ? resolvedSurface === 'light'
      ? LOCKACOURT_EMBLEM_LIGHT
      : LOCKACOURT_EMBLEM_DARK
    : resolvedSurface === 'light'
    ? LOCKACOURT_LOGO_FULL_LIGHT
    : LOCKACOURT_LOGO_FULL_DARK;

  if (imgFailed) {
    return (
      <span className={`inline-flex items-center gap-2 shrink-0 ${className}`}>
        <span className="w-8 h-8 rounded-lg bg-[#155DFB] flex items-center justify-center text-white font-extrabold text-sm tracking-tight">
          L
        </span>
        {!isEmblemOnly && (
          <span
            className={`font-extrabold text-lg tracking-tight ${
              resolvedSurface === 'light' ? 'text-[#051332]' : 'text-white'
            }`}
          >
            LockACourt
          </span>
        )}
      </span>
    );
  }

  return (
    <span className={`inline-flex items-center shrink-0 ${className}`}>
      <img
        src={logoSrc}
        alt={
          isEmblemOnly
            ? 'LockACourt emblem'
            : 'LockACourt - Sports Court Reservations'
        }
        referrerPolicy="no-referrer"
        onError={() => setImgFailed(true)}
        className={SIZE_CLASSES_BY_VARIANT[variant]}
      />
      <span className="sr-only">LockACourt</span>
    </span>
  );
};
