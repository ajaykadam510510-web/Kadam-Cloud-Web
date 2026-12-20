import { FormEvent, useState } from 'react';
import { AlertTriangle, CheckCircle2, Eye, EyeOff, Lock, Mail, User } from 'lucide-react';
import { cloudClient } from '../lib/cloudClient';
import {
  PASSWORD_MIN_LENGTH,
  PASSWORD_POLICY_HINT,
  validateStrongPassword,
} from '../lib/passwordPolicy';
import { PublicConfig, UserProfile } from '../types/cloud';

interface AuthScreenProps {
  onAuthenticated: (user: UserProfile) => void;
  publicConfig: PublicConfig;
}

export function AuthScreen({ onAuthenticated, publicConfig }: AuthScreenProps) {
  const [mode, setMode] = useState<'login' | 'signup' | 'reset'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const isConfigured = publicConfig.configured;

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

  return (
    <div className="min-h-[100dvh] bg-[#141414] text-[#F3F3F3] flex items-center justify-center p-4">
      <div className="w-full max-w-[420px] bg-[#1E1E1E] border border-[#2D2D2D] rounded-[8px] p-5 sm:p-7 shadow-2xl">
        {/* Brand Header */}
        <div className="flex items-center gap-3 mb-6">
          <img src="https://raw.githubusercontent.com/ajaykadam510510-web/Kadam-Cloud/main/public/assets/aistudio/Glossy_White_Cloud-K_Logo_on_Crimson_Waves_3ed9ddec.png" alt="Kadam Cloud" className="w-8 h-8 rounded-[8px] object-cover shrink-0" />
          <div>
            <h1 className="text-[18px] font-bold text-white leading-tight">Kadam Cloud</h1>
            <p className="text-[12.5px] text-[#9A9A9A]">
              {mode === 'login'
                ? 'Sign in to your cloud drive'
                : mode === 'signup'
                  ? 'Create your personal cloud drive'
                  : 'Reset your account password'}
            </p>
          </div>
        </div>

        {/* Mode Switcher */}
        <div className="grid grid-cols-2 gap-1 p-1 bg-[#141414] border border-[#2C2C2C] rounded-[6px] mb-5">
          <button
            type="button"
            onClick={() => {
              setMode('login');
              setError(null);
              setNotice(null);
            }}
            className={`py-2 text-[13px] font-semibold rounded-[4px] transition-colors ${
              mode === 'login' || mode === 'reset'
                ? 'bg-[#2B2B2B] text-white'
                : 'text-[#9A9A9A] hover:text-white'
            }`}
          >
            Sign in
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('signup');
              setError(null);
              setNotice(null);
            }}
            className={`py-2 text-[13px] font-semibold rounded-[4px] transition-colors ${
              mode === 'signup' ? 'bg-[#2B2B2B] text-white' : 'text-[#9A9A9A] hover:text-white'
            }`}
          >
            Create account
          </button>
        </div>

        {!isConfigured && (
          <div
            role="alert"
            className="mb-4 px-3.5 py-3 rounded-[4px] bg-[#F5A623]/15 border border-[#F5A623]/40 text-[#FDE68A] text-[12.5px] flex items-start gap-2.5"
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
            className="mb-4 px-3.5 py-2.5 rounded-[4px] bg-[#D91B23]/15 border border-[#D91B23]/40 text-[#FCA5A5] text-[13px]"
          >
            <p>{error}</p>
            {mode === 'login' && error.includes('invalid_credentials') && (
              <p className="mt-1.5 text-[12px] text-[#E5E5E5]/85">
                Verify your password, reset it below, or use Create account if you have not
                registered on this project yet.
              </p>
            )}
          </div>
        )}

        {notice && (
          <div
            role="status"
            className="mb-4 px-3.5 py-2.5 rounded-[4px] bg-[#16A34A]/15 border border-[#16A34A]/40 text-[#86EFAC] text-[13px] flex items-start gap-2"
          >
            <CheckCircle2 size={16} className="shrink-0 mt-0.5" />
            <span>{notice}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          {mode === 'signup' && (
            <div>
              <label className="block text-[12.5px] font-medium text-[#D4D4D4] mb-1.5">
                Full name
              </label>
              <div className="relative">
                <User
                  size={16}
                  className="absolute left-3 top-1/2 -translate-y-1/2 text-[#7A7A7A]"
                />
                <input
                  type="text"
                  required
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  placeholder="Ajay Kadam"
                  className="w-full h-[44px] sm:h-[40px] pl-9 pr-3 bg-[#141414] border border-[#353535] focus:border-[#737373] rounded-[4px] text-[13.5px] text-white placeholder-[#666666] outline-none"
                />
              </div>
            </div>
          )}

          <div>
            <label className="block text-[12.5px] font-medium text-[#D4D4D4] mb-1.5">
              Email address
            </label>
            <div className="relative">
              <Mail
                size={16}
                className="absolute left-3 top-1/2 -translate-y-1/2 text-[#7A7A7A]"
              />
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                className="w-full h-[44px] sm:h-[40px] pl-9 pr-3 bg-[#141414] border border-[#353535] focus:border-[#737373] rounded-[4px] text-[13.5px] text-white placeholder-[#666666] outline-none"
              />
            </div>
          </div>

          {mode !== 'reset' && (
            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label className="block text-[12.5px] font-medium text-[#D4D4D4]">
                  Password
                </label>
                {mode === 'login' && (
                  <button
                    type="button"
                    onClick={() => {
                      setMode('reset');
                      setError(null);
                      setNotice(null);
                    }}
                    className="text-[12px] text-[#4A90E2] hover:text-[#66A3EA]"
                  >
                    Forgot password?
                  </button>
                )}
              </div>
              <div className="relative">
                <Lock
                  size={16}
                  className="absolute left-3 top-1/2 -translate-y-1/2 text-[#7A7A7A]"
                />
                <input
                  type={showPassword ? 'text' : 'password'}
                  required
                  minLength={mode === 'signup' ? PASSWORD_MIN_LENGTH : 1}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={
                    mode === 'signup'
                      ? `Minimum ${PASSWORD_MIN_LENGTH} characters (A-Z, a-z, 0-9, symbol)`
                      : 'Enter your password'
                  }
                  className="w-full h-[44px] sm:h-[40px] pl-9 pr-10 bg-[#141414] border border-[#353535] focus:border-[#737373] rounded-[4px] text-[13.5px] text-white placeholder-[#666666] outline-none"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#888888] hover:text-white p-1"
                >
                  {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
              {mode === 'signup' && (
                <p className="mt-1.5 text-[11.5px] text-[#9A9A9A]">{PASSWORD_POLICY_HINT}</p>
              )}
            </div>
          )}

          <button
            type="submit"
            disabled={loading || !isConfigured}
            className="w-full h-[44px] sm:h-[40px] bg-white hover:bg-[#E5E5E5] disabled:opacity-50 text-[#141414] font-semibold text-[14px] rounded-[4px] transition-colors mt-2"
          >
            {loading
              ? mode === 'login'
                ? 'Signing in...'
                : mode === 'signup'
                  ? 'Creating account...'
                  : 'Sending reset link...'
              : mode === 'login'
                ? 'Sign in'
                : mode === 'signup'
                  ? 'Create account'
                  : 'Send reset link'}
          </button>

          {mode === 'reset' && (
            <button
              type="button"
              onClick={() => {
                setMode('login');
                setError(null);
              }}
              className="w-full text-center text-[12.5px] text-[#9A9A9A] hover:text-white pt-1"
            >
              Back to sign in
            </button>
          )}
        </form>

        <p className="mt-5 text-[12px] text-[#7A7A7A] text-center">
          {isConfigured
            ? `Supabase Auth (${publicConfig.projectRef || 'connected'}) · Bucket: ${publicConfig.storageBucket}`
            : 'Waiting for Supabase URL & Anon/Publishable key'}
        </p>
      </div>
    </div>
  );
}
