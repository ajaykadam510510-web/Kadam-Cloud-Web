import { FormEvent, useState } from 'react';
import { AlertTriangle, Check, CheckCircle2, Eye, EyeOff } from 'lucide-react';
import { cloudClient } from '../lib/cloudClient';
import {
  PASSWORD_MIN_LENGTH,
  PASSWORD_POLICY_HINT,
  validateStrongPassword,
} from '../lib/passwordPolicy';
import { PublicConfig, UserProfile } from '../types/cloud';

const LOGO_URL =
  'https://raw.githubusercontent.com/ajaykadam510510-web/Kadam-Cloud/main/public/assets/aistudio/Glossy_White_Cloud-K_Logo_on_Crimson_Waves_3ed9ddec.png';

interface AuthScreenProps {
  onAuthenticated: (user: UserProfile) => void;
  publicConfig: PublicConfig;
}

export function AuthScreen({ onAuthenticated, publicConfig }: AuthScreenProps) {
  const [mode, setMode] = useState<'login' | 'signup' | 'reset'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [keepLoggedIn, setKeepLoggedIn] = useState(true);
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const isConfigured = publicConfig.configured;

  const switchMode = (nextMode: 'login' | 'signup' | 'reset') => {
    setMode(nextMode);
    setError(null);
    setNotice(null);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!isConfigured) {
      setError(
        `Supabase environment variables are missing (${publicConfig.missingVars.join(', ')}). Configure them in Settings → Secrets and reload.`
      );
      return;
    }

    setError(null);
    setNotice(null);
    setLoading(true);
    try {
      try {
        window.localStorage.setItem('kadam_keep_logged_in', keepLoggedIn ? '1' : '0');
      } catch {
        // ignore storage errors
      }

      if (mode === 'login') {
        const user = await cloudClient.signIn(email.trim(), password);
        onAuthenticated(user);
      } else if (mode === 'signup') {
        const pwCheck = validateStrongPassword(password, { email: email.trim() });
        if (!pwCheck.valid) {
          setError(pwCheck.reason || PASSWORD_POLICY_HINT);
          setLoading(false);
          return;
        }
        const result = await cloudClient.signUp(email.trim(), password, fullName.trim());
        if (result.user) {
          onAuthenticated(result.user);
        } else {
          setNotice(result.message);
          setMode('login');
        }
      } else {
        await cloudClient.resetPassword(email.trim());
        setNotice(
          'If an account exists for that email in Supabase Auth, a password reset link has been sent.'
        );
        setMode('login');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Supabase authentication failed');
    } finally {
      setLoading(false);
    }
  };

  const heading =
    mode === 'login'
      ? 'Log in to your Kadam Cloud account'
      : mode === 'signup'
        ? 'Create your Kadam Cloud account'
        : 'Reset your password';

  return (
    <div
      data-kc-auth="true"
      className="min-h-[100dvh] w-full flex flex-col justify-between text-[#F3F3F3] relative overflow-x-hidden"
    >
      {/* Top Bar */}
      <header className="w-full px-5 sm:px-8 py-5 flex items-center justify-between gap-4 shrink-0">
        <button
          type="button"
          onClick={() => switchMode('login')}
          className="inline-flex items-center gap-2.5 text-left whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40 rounded"
        >
          <img
            src={LOGO_URL}
            alt="Kadam Cloud"
            referrerPolicy="no-referrer"
            className="w-8 h-8 rounded-full object-cover shrink-0 shadow-md"
          />
          <span className="text-[19px] font-bold tracking-tight text-white">Kadam Cloud</span>
        </button>

        <button
          type="button"
          onClick={() => switchMode(mode === 'signup' ? 'login' : 'signup')}
          className="text-[14px] font-semibold text-white underline underline-offset-4 decoration-white/70 hover:decoration-white transition-colors whitespace-nowrap shrink-0"
        >
          {mode === 'signup' ? 'Log in' : 'Create account'}
        </button>
      </header>

      {/* Centered Auth Card */}
      <main className="flex-1 flex items-center justify-center px-4 py-6">
        <div
          data-kc-auth-card="true"
          className="w-full max-w-[440px] rounded-[16px] px-6 py-7 sm:px-9 sm:py-9 shadow-[0_24px_64px_rgba(0,0,0,0.48)] border border-white/[0.06]"
        >
          <h1 className="text-[22px] font-bold text-white tracking-tight leading-snug mb-6">
            {heading}
          </h1>

          {!isConfigured && (
            <div
              role="alert"
              className="mb-4 px-3.5 py-3 rounded-[6px] bg-[#F5A623]/15 border border-[#F5A623]/40 text-[#FDE68A] text-[12.5px] flex items-start gap-2.5"
            >
              <AlertTriangle size={16} className="shrink-0 mt-0.5 text-[#F5A623]" />
              <div>
                <p className="font-semibold text-white">Supabase secrets not configured</p>
                <p className="mt-0.5 text-[#E5E5E5]">
                  Missing: {publicConfig.missingVars.join(', ')}. Add your existing Kadam Cloud
                  Supabase credentials in AI Studio Secrets and refresh.
                </p>
              </div>
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="mb-4 px-3.5 py-2.5 rounded-[6px] bg-[#D91B23]/15 border border-[#D91B23]/40 text-[#FCA5A5] text-[13px]"
            >
              <p>{error}</p>
              {mode === 'login' && error.includes('invalid_credentials') && (
                <p className="mt-1.5 text-[12px] text-[#E5E5E5]/85">
                  Verify your password, reset it below, or use Sign up if you have not registered
                  yet.
                </p>
              )}
            </div>
          )}

          {notice && (
            <div
              role="status"
              className="mb-4 px-3.5 py-2.5 rounded-[6px] bg-[#16A34A]/15 border border-[#16A34A]/40 text-[#86EFAC] text-[13px] flex items-start gap-2"
            >
              <CheckCircle2 size={16} className="shrink-0 mt-0.5" />
              <span>{notice}</span>
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            {mode === 'signup' && (
              <div>
                <label
                  htmlFor="kc-auth-name"
                  className="block text-[13px] font-semibold text-white mb-1.5"
                >
                  Full name
                </label>
                <input
                  id="kc-auth-name"
                  data-kc-auth-input="true"
                  type="text"
                  required
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  placeholder="Ajay Kadam"
                  className="w-full h-[46px] px-3.5 rounded-[6px] text-[14px] text-white placeholder-[#8A8A93] outline-none transition-colors"
                />
              </div>
            )}

            <div>
              <label
                htmlFor="kc-auth-email"
                className="block text-[13px] font-semibold text-white mb-1.5"
              >
                Email address
              </label>
              <input
                id="kc-auth-email"
                data-kc-auth-input="true"
                type="email"
                required
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="Email address"
                className="w-full h-[46px] px-3.5 rounded-[6px] text-[14px] text-white placeholder-[#8A8A93] outline-none transition-colors"
              />
            </div>

            {mode !== 'reset' && (
              <div>
                <label
                  htmlFor="kc-auth-password"
                  className="block text-[13px] font-semibold text-white mb-1.5"
                >
                  Password
                </label>
                <div className="relative">
                  <input
                    id="kc-auth-password"
                    data-kc-auth-input="true"
                    type={showPassword ? 'text' : 'password'}
                    required
                    autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
                    minLength={mode === 'signup' ? PASSWORD_MIN_LENGTH : 1}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder={
                      mode === 'signup'
                        ? `Minimum ${PASSWORD_MIN_LENGTH} characters`
                        : 'Password'
                    }
                    className="w-full h-[46px] pl-3.5 pr-11 rounded-[6px] text-[14px] text-white placeholder-[#8A8A93] outline-none transition-colors"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((v) => !v)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#9A9AA3] hover:text-white p-1.5 transition-colors"
                  >
                    {showPassword ? <EyeOff size={17} /> : <Eye size={17} />}
                  </button>
                </div>

                {mode === 'login' ? (
                  <div className="flex justify-end mt-2.5">
                    <button
                      type="button"
                      onClick={() => switchMode('reset')}
                      className="text-[13px] font-semibold text-[#5BA3FF] hover:text-[#7BB6FF] underline underline-offset-2 transition-colors"
                    >
                      Forgot password?
                    </button>
                  </div>
                ) : (
                  <p className="mt-1.5 text-[11.5px] text-[#9A9AA3]">{PASSWORD_POLICY_HINT}</p>
                )}
              </div>
            )}

            {mode === 'login' && (
              <label className="flex items-start gap-3 cursor-pointer select-none pt-1">
                <span className="relative flex items-center justify-center mt-0.5 shrink-0">
                  <input
                    type="checkbox"
                    checked={keepLoggedIn}
                    onChange={(e) => setKeepLoggedIn(e.target.checked)}
                    className="sr-only"
                  />
                  <span
                    data-kc-auth-check={keepLoggedIn ? 'checked' : 'unchecked'}
                    className="w-[22px] h-[22px] rounded-[4px] flex items-center justify-center transition-colors border"
                  >
                    {keepLoggedIn && <Check size={15} strokeWidth={3} className="text-[#111111]" />}
                  </span>
                </span>
                <span className="text-left">
                  <span className="block text-[13.5px] font-medium text-white leading-tight">
                    Keep me logged in
                  </span>
                  <span className="block text-[12px] text-[#9A9AA3] mt-0.5">
                    Use this for devices you trust
                  </span>
                </span>
              </label>
            )}

            <button
              type="submit"
              data-kc-auth-submit="true"
              disabled={loading || !isConfigured}
              className="w-full h-[46px] font-semibold text-[14.5px] rounded-[6px] transition-colors disabled:opacity-50 mt-3 cursor-pointer"
            >
              {loading
                ? mode === 'login'
                  ? 'Logging in...'
                  : mode === 'signup'
                    ? 'Creating account...'
                    : 'Sending reset link...'
                : mode === 'login'
                  ? 'Log in'
                  : mode === 'signup'
                    ? 'Create account'
                    : 'Send reset link'}
            </button>
          </form>

          <div className="mt-6 text-center text-[13.5px] text-[#C8C8D0]">
            {mode === 'login' ? (
              <>
                Don&apos;t have an account?{' '}
                <button
                  type="button"
                  onClick={() => switchMode('signup')}
                  className="font-semibold text-white underline underline-offset-2 hover:text-[#E5E5E5] transition-colors"
                >
                  Sign up
                </button>
              </>
            ) : (
              <>
                Already have an account?{' '}
                <button
                  type="button"
                  onClick={() => switchMode('login')}
                  className="font-semibold text-white underline underline-offset-2 hover:text-[#E5E5E5] transition-colors"
                >
                  Log in
                </button>
              </>
            )}
          </div>
        </div>
      </main>

      {/* Quiet Footer */}
      <footer className="w-full px-5 sm:px-8 py-4 flex items-center justify-between gap-4 text-[12.5px] text-[#A8A8B2] shrink-0">
        <span>© 2026 Kadam Cloud</span>
        <span>Personal encrypted cloud storage</span>
      </footer>
    </div>
  );
}
