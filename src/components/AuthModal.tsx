import React, { useState, useEffect } from 'react';
import {
  X,
  Mail,
  Lock,
  Eye,
  EyeOff,
  AlertCircle,
  CheckCircle2,
  ArrowRight,
  Loader2,
  Info,
  Building2,
  RefreshCw,
} from 'lucide-react';
import { useSupabaseAuth } from '../context/SupabaseAuthContext';
import { isPlayerAccountsEnabled } from '../lib/featureFlags';
import type {
  AuthAccountType,
  AuthAccountIntent,
  PostAuthSuccessPayload,
} from '../lib/authRouting';
import { BrandLogo } from './BrandLogo';

export type AuthModalMode = 'signin' | 'register' | 'forgot';

const COMMISSION_AGREEMENT_VERSION = '2026-11-v1';

interface AuthModalProps {
  isOpen: boolean;
  onClose: () => void;
  defaultEmail?: string;
  initialMode?: AuthModalMode;
  accountType?: AuthAccountType;
  onAuthSuccess?: (payload: PostAuthSuccessPayload) => void;
  onOpenRegister?: (accountType: 'partner' | 'player') => void;
}

export const AuthModal: React.FC<AuthModalProps> = ({
  isOpen,
  onClose,
  defaultEmail = '',
  initialMode = 'signin',
  accountType = 'partner',
  onAuthSuccess,
  onOpenRegister,
}) => {
  const {
    isConfigured,
    isLoading,
    signIn,
    signUp,
    requestPasswordReset,
    simulateDemoSignIn,
    authError,
    clearAuthError,
  } = useSupabaseAuth();

  const [authMode, setAuthMode] = useState<AuthModalMode>(initialMode);
  const [email, setEmail] = useState<string>(defaultEmail || '');
  const [password, setPassword] = useState<string>('');
  const [confirmPassword, setConfirmPassword] = useState<string>('');
  const [commissionAccepted, setCommissionAccepted] = useState<boolean>(false);
  const [showPassword, setShowPassword] = useState<boolean>(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState<boolean>(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [verificationNotice, setVerificationNotice] = useState<string | null>(null);
  const [resetSuccessNotice, setResetSuccessNotice] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);

  useEffect(() => {
    if (isOpen) {
      setAuthMode(initialMode);
      clearAuthError();
      setLocalError(null);
      setSuccessMsg(null);
      setVerificationNotice(null);
      setResetSuccessNotice(null);
      setPassword('');
      setConfirmPassword('');
      setCommissionAccepted(false);
    }
  }, [isOpen, initialMode]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const handleModeSwitch = (mode: AuthModalMode) => {
    setAuthMode(mode);
    clearAuthError();
    setLocalError(null);
    setSuccessMsg(null);
    setVerificationNotice(null);
    setResetSuccessNotice(null);
    setPassword('');
    setConfirmPassword('');
    setCommissionAccepted(false);
  };

  const handleSignInSubmit = async () => {
    if (!email.trim()) {
      setLocalError('Please enter your email address.');
      return;
    }
    if (!password) {
      setLocalError('Please enter your password.');
      return;
    }

    if (!isConfigured) {
      if (accountType === 'player') {
        setLocalError(
          'Player accounts are not available in preview mode. Please use a live account.'
        );
        return;
      }
      if (email.toLowerCase().includes('badminton') || email.toLowerCase().includes('user_b')) {
        simulateDemoSignIn('user_b');
        setSuccessMsg('Preview session started for Sample Badminton Facility.');
      } else {
        simulateDemoSignIn('user_a');
        setSuccessMsg('Preview session started for Sample Pickleball Facility.');
      }
      setTimeout(() => {
        onClose();
        onAuthSuccess?.({ capabilities: null, accountIntent: null, isDemo: true });
      }, 350);
      return;
    }

    setIsSubmitting(true);
    const result = await signIn(email, password);
    setIsSubmitting(false);
    if (result.success) {
      setSuccessMsg('Welcome back! Opening your LockACourt portal...');
      setTimeout(() => {
        onClose();
        onAuthSuccess?.({
          capabilities: result.capabilities ?? null,
          accountIntent: result.accountIntent ?? null,
          isDemo: false,
        });
      }, 350);
    }
  };

  const handleSignUpSubmit = async () => {
    if (!isConfigured) {
      setLocalError(
        "You're currently exploring a preview of LockACourt. Account registration is not available in this environment."
      );
      return;
    }

    const cleanEmail = email.trim().toLowerCase();
    if (!cleanEmail) {
      setLocalError(
        accountType === 'player' || accountType === 'neutral'
          ? 'Please enter your email address.'
          : 'Please enter your business email address.'
      );
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setLocalError(
        accountType === 'player' || accountType === 'neutral'
          ? 'Please enter a valid email address.'
          : 'Please enter a valid business email address.'
      );
      return;
    }
    if (!password) {
      setLocalError('Please create a password.');
      return;
    }
    if (password.length < 8) {
      setLocalError('Password must be at least 8 characters long.');
      return;
    }
    if (password !== confirmPassword) {
      setLocalError('Passwords do not match. Please re-enter your password.');
      return;
    }
    if (accountType === 'partner' && !commissionAccepted) {
      setLocalError(
        "Please acknowledge LockACourt's 5% platform commission before creating your business account."
      );
      return;
    }

    const signupIntent: 'partner' | 'player' = accountType === 'player' ? 'player' : 'partner';
    setIsSubmitting(true);
    const result = await signUp(
      cleanEmail,
      password,
      signupIntent === 'partner'
        ? {
            commissionAcceptedAt: new Date().toISOString(),
            commissionAgreementVersion: COMMISSION_AGREEMENT_VERSION,
          }
        : undefined,
      signupIntent
    );
    setIsSubmitting(false);

    if (!result.success) {
      setLocalError(
        result.error || 'Account registration is temporarily unavailable. Please try again shortly.'
      );
      return;
    }

    if (result.needsEmailVerification) {
      setVerificationNotice(
        accountType === 'player'
          ? `If your email is eligible for registration, we sent a confirmation link to ${cleanEmail}. Check your inbox to activate your LockACourt player account.`
          : accountType === 'partner'
          ? `If your email is eligible for registration, we sent a confirmation link to ${cleanEmail}. Check your inbox to activate your LockACourt partner account and start setting up your facility.`
          : `If your email is eligible for registration, we sent a confirmation link to ${cleanEmail}. Check your inbox to activate your LockACourt account.`
      );
      setPassword('');
      setConfirmPassword('');
      setCommissionAccepted(false);
      return;
    }

    if (result.sessionCreated) {
      setSuccessMsg(
        accountType === 'player'
          ? 'Your LockACourt player account is ready! Opening your Player Portal...'
          : accountType === 'partner'
          ? 'Your LockACourt business account is ready! Opening facility setup...'
          : 'Your LockACourt account is ready! Opening your portal...'
      );
      const accountIntent: AuthAccountIntent = signupIntent;
      setTimeout(() => {
        onClose();
        onAuthSuccess?.({
          capabilities: result.capabilities ?? null,
          accountIntent,
          isDemo: false,
        });
      }, 350);
    }
  };

  const handleForgotSubmit = async () => {
    if (!isConfigured) {
      setLocalError(
        "You're currently exploring a preview of LockACourt. Password recovery is not available in this environment."
      );
      return;
    }

    const cleanEmail = email.trim().toLowerCase();
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setLocalError('Please enter a valid email address.');
      return;
    }

    setIsSubmitting(true);
    const result = await requestPasswordReset(cleanEmail);
    setIsSubmitting(false);

    if (!result.success) {
      setLocalError(
        result.error || "We're having trouble connecting right now. Please try again in a moment."
      );
      return;
    }

    setResetSuccessNotice(
      `If an account matches ${cleanEmail}, we've sent password reset instructions to your inbox.`
    );
  };

  const executeCurrentAction = async () => {
    if (isLoading || isSubmitting) return;

    clearAuthError();
    setLocalError(null);
    setSuccessMsg(null);
    setVerificationNotice(null);
    setResetSuccessNotice(null);

    if (authMode === 'register') {
      await handleSignUpSubmit();
    } else if (authMode === 'forgot') {
      await handleForgotSubmit();
    } else {
      await handleSignInSubmit();
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await executeCurrentAction();
  };

  const handleSimulateDemo = (account: 'user_a' | 'user_b') => {
    clearAuthError();
    setLocalError(null);
    simulateDemoSignIn(account);
    setSuccessMsg(
      `Preview session started for ${
        account === 'user_a' ? 'Sample Pickleball Facility' : 'Sample Badminton Facility'
      }.`
    );
    setTimeout(() => {
      onClose();
      onAuthSuccess?.({ capabilities: null, accountIntent: null, isDemo: true });
    }, 350);
  };

  const busy = isLoading || isSubmitting;
  const activeError = localError || authError;
  const cleanEmailTrimmed = email.trim().toLowerCase();
  const isEmailValid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmailTrimmed);
  const passwordsMismatch =
    authMode === 'register' && confirmPassword.length > 0 && confirmPassword !== password;

  const isRegisterReady =
    isConfigured &&
    isEmailValid &&
    password.length >= 8 &&
    confirmPassword === password &&
    (accountType !== 'partner' || commissionAccepted);

  const isSubmitDisabled =
    busy ||
    (authMode === 'register' && !isRegisterReady) ||
    (authMode === 'forgot' && !isConfigured);

  const modalTitle =
    authMode === 'register'
      ? accountType === 'player'
        ? 'Create Your Player Account'
        : accountType === 'partner'
        ? 'Become a LockACourt Partner'
        : 'Join LockACourt'
      : authMode === 'forgot'
      ? 'Reset Your Password'
      : 'Welcome Back';

  const modalSubtitle =
    authMode === 'register'
      ? accountType === 'player'
        ? 'Track bookings, join clubs, and unlock Smart Open Play.'
        : accountType === 'partner'
        ? 'Start growing your sports facility today.'
        : 'Create a player or partner account.'
      : authMode === 'forgot'
      ? "Enter your email address and we'll send reset instructions."
      : 'Sign in to manage your sports facility or player account.';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/55 backdrop-blur-xs animate-in fade-in duration-200"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-md sm:max-w-lg max-h-[90vh] overflow-y-auto relative"
        role="dialog"
        aria-modal="true"
        aria-labelledby="auth-modal-title"
        data-testid="auth-modal-dialog"
      >
        {/* Midnight Navy Brand Header */}
        <div className="px-6 pt-6 pb-5 bg-[#051332] text-white border-b border-white/10 relative">
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="absolute top-5 right-5 text-slate-300 hover:text-white p-1.5 rounded-lg hover:bg-white/10 transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>

          <div className="space-y-3.5 pr-8">
            <BrandLogo variant="auth" surface="dark" />
            <div>
              <h2
                id="auth-modal-title"
                className="text-xl font-extrabold text-white tracking-tight"
              >
                {modalTitle}
              </h2>
              <p className="text-sm text-slate-300 mt-0.5">{modalSubtitle}</p>
            </div>
          </div>
        </div>

        {/* Modal Body */}
        <div className="p-6 space-y-5">
          {/* Subtle Preview Notice ONLY when previewing without live auth */}
          {!isConfigured && (
            <div
              data-testid="preview-mode-notice"
              className="p-3.5 rounded-xl bg-[#F5F7FA] border border-slate-200 text-slate-700 text-xs flex items-start gap-2.5"
            >
              <Info className="w-4 h-4 text-[#155DFB] shrink-0 mt-0.5" />
              <p className="leading-relaxed">
                You&apos;re currently exploring a preview of LockACourt. Account registration is not
                available in this environment.
              </p>
            </div>
          )}

          {/* Email Verification Banner (Registration) */}
          {verificationNotice && (
            <div
              data-testid="verification-email-notice"
              className="p-4 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-950 text-xs space-y-3"
            >
              <div className="flex items-start gap-2.5">
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <span className="font-bold block text-sm">Check Your Email</span>
                  <p className="text-emerald-900 leading-relaxed">{verificationNotice}</p>
                </div>
              </div>
              <div className="pt-2 border-t border-emerald-200/70 flex justify-end">
                <button
                  type="button"
                  onClick={() => handleModeSwitch('signin')}
                  className="px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition-colors cursor-pointer"
                >
                  Return to Sign In
                </button>
              </div>
            </div>
          )}

          {/* Password Reset Success Banner */}
          {resetSuccessNotice && (
            <div
              data-testid="reset-email-notice"
              className="p-4 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-950 text-xs space-y-3"
            >
              <div className="flex items-start gap-2.5">
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <span className="font-bold block text-sm">Reset Instructions Sent</span>
                  <p className="text-emerald-900 leading-relaxed">{resetSuccessNotice}</p>
                </div>
              </div>
              <div className="pt-2 border-t border-emerald-200/70 flex justify-end">
                <button
                  type="button"
                  onClick={() => handleModeSwitch('signin')}
                  className="px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition-colors cursor-pointer"
                >
                  Back to Sign In
                </button>
              </div>
            </div>
          )}

          {/* Success Banner */}
          {successMsg && (
            <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-semibold flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
              <span>{successMsg}</span>
            </div>
          )}

          {/* Error Banner with Retry option when live auth fails */}
          {activeError && (
            <div
              role="alert"
              data-testid="auth-error-banner"
              className="p-3.5 rounded-xl bg-red-50 border border-red-200 text-red-800 text-xs space-y-2"
            >
              <div className="flex items-start gap-2">
                <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                <span className="font-semibold leading-relaxed">{activeError}</span>
              </div>
              {isConfigured && (
                <div className="flex justify-end">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={executeCurrentAction}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white hover:bg-red-100/60 border border-red-200 text-red-700 text-[11px] font-bold transition-colors cursor-pointer"
                  >
                    <RefreshCw className="w-3 h-3" />
                    <span>Retry</span>
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Primary Form */}
          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label
                htmlFor="auth-email-input"
                className="block text-xs font-bold text-slate-700 mb-1.5"
              >
                {authMode === 'register'
                  ? accountType === 'partner'
                    ? 'Business Email Address'
                    : 'Email Address'
                  : 'Email Address'}{' '}
                <span className="text-red-500">*</span>
              </label>
              <div className="relative">
                <Mail className="w-4 h-4 text-slate-400 absolute left-3 top-3 pointer-events-none" />
                <input
                  id="auth-email-input"
                  type="email"
                  required
                  autoComplete="email"
                  placeholder={
                    accountType === 'player'
                      ? 'player@lockacourt.com'
                      : accountType === 'neutral'
                      ? 'you@lockacourt.com'
                      : authMode === 'register' || authMode === 'forgot'
                      ? 'owner@sportsclub.com'
                      : 'staff@lockacourt.com'
                  }
                  value={email}
                  onChange={(e) => {
                    setEmail(e.target.value);
                    setLocalError(null);
                  }}
                  className="w-full pl-9 pr-3 py-2.5 text-sm border border-slate-200 rounded-xl focus:ring-2 focus:ring-[#155DFB] focus:border-[#155DFB] focus:outline-none placeholder:text-slate-400"
                />
              </div>
            </div>

            {authMode !== 'forgot' && (
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label
                    htmlFor="auth-password-input"
                    className="block text-xs font-bold text-slate-700"
                  >
                    Password{' '}
                    {authMode === 'register' && (
                      <span className="text-slate-500 font-normal">(min. 8 characters)</span>
                    )}{' '}
                    <span className="text-red-500">*</span>
                  </label>
                  {authMode === 'signin' && (
                    <button
                      type="button"
                      onClick={() => handleModeSwitch('forgot')}
                      className="text-xs font-semibold text-[#155DFB] hover:text-[#104ad6] cursor-pointer"
                    >
                      Forgot your password?
                    </button>
                  )}
                </div>
                <div className="relative">
                  <Lock className="w-4 h-4 text-slate-400 absolute left-3 top-3 pointer-events-none" />
                  <input
                    id="auth-password-input"
                    type={showPassword ? 'text' : 'password'}
                    required
                    autoComplete={authMode === 'register' ? 'new-password' : 'current-password'}
                    minLength={authMode === 'register' ? 8 : 1}
                    placeholder={
                      authMode === 'register' ? 'Create your password' : 'Enter your password'
                    }
                    value={password}
                    onChange={(e) => {
                      setPassword(e.target.value);
                      setLocalError(null);
                    }}
                    className="w-full pl-9 pr-10 py-2.5 text-sm border border-slate-200 rounded-xl focus:ring-2 focus:ring-[#155DFB] focus:border-[#155DFB] focus:outline-none placeholder:text-slate-400"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    className="absolute right-3 top-2.5 text-slate-400 hover:text-slate-600 cursor-pointer p-0.5"
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>
            )}

            {/* Confirm Password Field (Register Mode Only) */}
            {authMode === 'register' && (
              <div>
                <label
                  htmlFor="auth-confirm-password-input"
                  className="block text-xs font-bold text-slate-700 mb-1.5"
                >
                  Confirm Password <span className="text-red-500">*</span>
                </label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-slate-400 absolute left-3 top-3 pointer-events-none" />
                  <input
                    id="auth-confirm-password-input"
                    type={showConfirmPassword ? 'text' : 'password'}
                    required
                    autoComplete="new-password"
                    minLength={8}
                    placeholder="Re-enter your password"
                    value={confirmPassword}
                    onChange={(e) => {
                      setConfirmPassword(e.target.value);
                      setLocalError(null);
                    }}
                    className={`w-full pl-9 pr-10 py-2.5 text-sm border rounded-xl focus:ring-2 focus:outline-none placeholder:text-slate-400 ${
                      passwordsMismatch
                        ? 'border-red-300 focus:ring-red-500 focus:border-red-500'
                        : 'border-slate-200 focus:ring-[#155DFB] focus:border-[#155DFB]'
                    }`}
                  />
                  <button
                    type="button"
                    onClick={() => setShowConfirmPassword(!showConfirmPassword)}
                    aria-label={showConfirmPassword ? 'Hide confirm password' : 'Show confirm password'}
                    className="absolute right-3 top-2.5 text-slate-400 hover:text-slate-600 cursor-pointer p-0.5"
                  >
                    {showConfirmPassword ? (
                      <EyeOff className="w-4 h-4" />
                    ) : (
                      <Eye className="w-4 h-4" />
                    )}
                  </button>
                </div>
                {passwordsMismatch && (
                  <p className="text-xs text-red-600 font-medium mt-1">
                    Passwords do not match yet.
                  </p>
                )}
              </div>
            )}

            {/* Partner Commission Disclosure & Mandatory Acknowledgment (Partner Register Mode Only) */}
            {authMode === 'register' && accountType === 'partner' && (
              <div
                data-testid="partner-commission-disclosure"
                className="rounded-xl border border-slate-200 bg-[#F5F7FA] p-4 space-y-3"
              >
                <div className="space-y-1 pb-2.5 border-b border-slate-200/80">
                  <p className="text-xs font-extrabold uppercase tracking-wide text-[#155DFB]">
                    One Platform. All Features. No Monthly Fees.
                  </p>
                  <p className="text-xs text-slate-700 leading-relaxed">
                    Enjoy access to all standard LockACourt features without setup fees, monthly subscriptions or additional software maintenance charges.
                  </p>
                </div>

                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <h3 className="text-sm font-extrabold text-[#101828]">
                    We Earn When You Earn.
                  </h3>
                  <span className="text-xs font-extrabold text-[#155DFB]">
                    5% per successful paid booking
                  </span>
                </div>

                <div className="space-y-1.5 text-xs text-slate-700 leading-relaxed">
                  <p>
                    LockACourt charges a 5% platform commission on the total amount of each successful paid booking, including court rentals, equipment rentals and booking add-ons.
                  </p>
                  <p className="font-semibold text-[#101828]">
                    The commission is deducted from your booking revenue.
                  </p>
                </div>

                <div className="rounded-lg bg-white border border-slate-200 px-3.5 py-2.5 space-y-1.5 text-xs">
                  <div className="flex items-center justify-between text-slate-600">
                    <span>Booking amount:</span>
                    <span className="font-mono tabular-nums font-semibold text-[#101828]">
                      PHP 350.00
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-slate-600">
                    <span>LockACourt commission:</span>
                    <span className="font-mono tabular-nums font-semibold text-slate-700">
                      PHP 17.50
                    </span>
                  </div>
                  <div className="pt-1.5 border-t border-slate-100 flex items-center justify-between font-bold text-[#101828]">
                    <span>Your share:</span>
                    <span className="font-mono tabular-nums text-[#155DFB]">
                      PHP 332.50
                    </span>
                  </div>
                </div>

                <p className="text-[11px] text-slate-500 leading-relaxed">
                  Applicable third-party payment processing fees, payout fees and taxes are excluded from the example.
                </p>

                <label className="pt-1 flex items-start gap-2.5 cursor-pointer select-none">
                  <input
                    id="commission-acknowledgment-checkbox"
                    data-testid="commission-acknowledgment-checkbox"
                    type="checkbox"
                    checked={commissionAccepted}
                    onChange={(e) => {
                      setCommissionAccepted(e.target.checked);
                      setLocalError(null);
                    }}
                    className="mt-0.5 h-4 w-4 rounded border-slate-300 text-[#155DFB] focus:ring-[#155DFB] cursor-pointer shrink-0"
                  />
                  <span className="text-xs font-semibold text-[#101828] leading-snug">
                    I understand and agree to LockACourt&apos;s 5% platform commission on the total amount of each successful paid booking.
                  </span>
                </label>
              </div>
            )}

            {/* Primary Action Button */}
            <button
              type="submit"
              disabled={isSubmitDisabled}
              className="w-full min-h-[44px] py-2.5 px-4 bg-[#155DFB] hover:bg-[#104ad6] active:bg-[#0d3eb8] disabled:bg-slate-200 disabled:text-slate-500 disabled:cursor-not-allowed text-white rounded-xl text-sm font-bold shadow-xs transition-colors flex items-center justify-center gap-2 cursor-pointer"
            >
              {isSubmitting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>
                    {authMode === 'register'
                      ? 'Creating Your Account...'
                      : authMode === 'forgot'
                      ? 'Sending Instructions...'
                      : 'Signing In...'}
                  </span>
                </>
              ) : (
                <span>
                  {authMode === 'register'
                    ? accountType === 'player'
                      ? 'Create My Player Account'
                      : accountType === 'partner'
                      ? 'Create My Business Account'
                      : 'Create My Account'
                    : authMode === 'forgot'
                    ? 'Send Reset Instructions'
                    : 'Sign In'}
                </span>
              )}
            </button>
          </form>

          {/* Supporting Partner Copy */}
          {authMode === 'register' && accountType === 'partner' && (
            <div className="p-3.5 rounded-xl bg-[#F5F7FA] border border-slate-200/80 text-xs text-slate-600 leading-relaxed flex items-start gap-2.5">
              <Building2 className="w-4 h-4 text-[#155DFB] shrink-0 mt-0.5" />
              <p>
                Your first step toward smarter court management. Create your business account to set
                up your facility, manage reservations and grow your business with LockACourt.
              </p>
            </div>
          )}

          {/* Preview-Only Staff Portal Simulator (Explicitly isolated to !isConfigured sign-in) */}
          {authMode === 'signin' && !isConfigured && accountType !== 'player' && (
            <div
              data-testid="preview-staff-simulator"
              className="p-3.5 rounded-xl bg-amber-50/70 border border-amber-200/80 space-y-2.5"
            >
              <div>
                <p className="text-xs font-bold text-amber-950">Preview Mode Staff Simulator</p>
                <p className="text-[11px] text-amber-900/80 mt-0.5 leading-relaxed">
                  Explore the management portal locally using sample venue data. This preview
                  session does not create a real account.
                </p>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => handleSimulateDemo('user_a')}
                  className="p-2.5 text-left rounded-lg bg-white hover:bg-amber-100/50 border border-amber-200 text-xs font-semibold text-amber-950 transition-colors flex items-center justify-between cursor-pointer"
                >
                  <span>Sample Pickleball Facility</span>
                  <ArrowRight className="w-3.5 h-3.5 text-amber-700 shrink-0" />
                </button>
                <button
                  type="button"
                  onClick={() => handleSimulateDemo('user_b')}
                  className="p-2.5 text-left rounded-lg bg-white hover:bg-amber-100/50 border border-amber-200 text-xs font-semibold text-amber-950 transition-colors flex items-center justify-between cursor-pointer"
                >
                  <span>Sample Badminton Facility</span>
                  <ArrowRight className="w-3.5 h-3.5 text-amber-700 shrink-0" />
                </button>
              </div>
            </div>
          )}

          {/* Footer Switch Links */}
          <div className="pt-3 border-t border-slate-100 text-center text-xs text-slate-600">
            {authMode === 'register' && (
              <button
                type="button"
                onClick={() => handleModeSwitch('signin')}
                className="font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
              >
                {accountType === 'player'
                  ? 'Already have a LockACourt account?'
                  : 'Already a LockACourt partner?'}{' '}
                <span className="font-bold text-[#155DFB] hover:text-[#104ad6]">Sign in.</span>
              </button>
            )}

            {authMode === 'signin' && accountType === 'neutral' && (
              <div className="flex items-center justify-center gap-1.5 flex-wrap">
                <span>New to LockACourt?</span>
                {isPlayerAccountsEnabled() && (
                  <>
                    <button
                      type="button"
                      onClick={() => onOpenRegister?.('player')}
                      className="font-bold text-[#155DFB] hover:text-[#104ad6] cursor-pointer"
                    >
                      Create a Player Account
                    </button>
                    <span className="text-slate-300">·</span>
                  </>
                )}
                <button
                  type="button"
                  onClick={() => onOpenRegister?.('partner')}
                  className="font-bold text-[#155DFB] hover:text-[#104ad6] cursor-pointer"
                >
                  Become a Partner
                </button>
              </div>
            )}

            {authMode === 'signin' && accountType !== 'neutral' && (
              <div className="flex items-center justify-center gap-1 flex-wrap">
                <span>New to LockACourt?</span>
                <button
                  type="button"
                  onClick={() => handleModeSwitch('register')}
                  className="font-bold text-[#155DFB] hover:text-[#104ad6] cursor-pointer"
                >
                  {accountType === 'player'
                    ? 'Create a Player Account'
                    : 'Become a LockACourt Partner'}
                </button>
              </div>
            )}

            {authMode === 'forgot' && (
              <button
                type="button"
                onClick={() => handleModeSwitch('signin')}
                className="font-bold text-[#155DFB] hover:text-[#104ad6] cursor-pointer"
              >
                Back to Sign In
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
