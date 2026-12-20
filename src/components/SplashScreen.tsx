import { Loader2, ShieldCheck } from 'lucide-react';
import { PublicConfig } from '../types/cloud';
import { KadamCloudMark } from './BrandMark';

export type BootStage = 'config' | 'session' | 'workspace';

interface SplashScreenProps {
  stage: BootStage;
  publicConfig: PublicConfig;
}

const STAGE_META: Record<BootStage, { label: string; progress: number }> = {
  config: {
    label: 'Connecting to cloud environment...',
    progress: 35,
  },
  session: {
    label: 'Verifying encrypted session...',
    progress: 70,
  },
  workspace: {
    label: 'Loading your drive & collections...',
    progress: 92,
  },
};

export function SplashScreen({ stage, publicConfig }: SplashScreenProps) {
  const { label, progress } = STAGE_META[stage];

  return (
    <main className="min-h-[100dvh] w-full bg-[#F9F9FB] text-[#1D1D1F] font-sans antialiased selection:bg-[#D91E36] selection:text-white flex flex-col justify-between p-6 sm:p-10 lg:p-12">
      {/* Subtle Top Architectural Bar */}
      <header className="flex items-center justify-between gap-4">
        <span className="font-mono text-[12px] leading-[16px] font-medium tracking-wide text-[#6A6A6F]">
          PERSONAL CLOUD VAULT
        </span>
        <span className="hidden sm:inline-flex items-center gap-1.5 font-mono text-[12px] leading-[16px] font-medium text-[#6A6A6F] tabular-nums">
          <ShieldCheck size={14} className="text-[#B10024]" aria-hidden="true" />
          <span>TLS 1.3 · Row-Level Security</span>
        </span>
      </header>

      {/* Centered Brand & Boot Card */}
      <div className="my-auto py-10 flex items-center justify-center">
        <section
          aria-label="Kadam Cloud startup"
          className="w-full max-w-[390px] bg-[#FFFFFF] border border-[#E5E5EA] rounded-[24px] p-8 sm:p-10 shadow-lg flex flex-col items-center text-center gap-6"
        >
          <KadamCloudMark size="lg" />

          <div className="flex flex-col gap-1">
            <h1 className="text-[24px] leading-[30px] font-bold tracking-tight text-[#1D1D1F]">
              Kadam Cloud
            </h1>
            <p className="font-mono text-[12px] leading-[16px] font-medium tracking-wider uppercase text-[#6A6A6F]">
              Web &amp; Android Workspace
            </p>
          </div>

          <div className="w-full flex flex-col gap-3 pt-1">
            <div
              role="progressbar"
              aria-label="Loading Kadam Cloud"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={progress}
              className="w-full h-1.5 rounded-full bg-[#F5F5F7] border border-[#E5E5EA]/80 overflow-hidden"
            >
              <div
                className="h-full rounded-full bg-gradient-to-r from-[#B10024] to-[#D91E36] transition-[width] duration-300 ease-out"
                style={{ width: `${progress}%` }}
              />
            </div>

            <div
              role="status"
              aria-live="polite"
              className="flex items-center justify-center gap-2 text-[13px] leading-[18px] font-medium text-[#6A6A6F]"
            >
              <Loader2
                size={15}
                className="animate-spin text-[#D91E36] shrink-0"
                aria-hidden="true"
              />
              <span>{label}</span>
            </div>
          </div>
        </section>
      </div>

      {/* Bottom Runtime Footer */}
      <footer className="pt-5 border-t border-[#E5E5EA] flex flex-col sm:flex-row items-center justify-between gap-2 text-center sm:text-left">
        <span className="font-mono text-[12px] leading-[16px] font-medium text-[#6A6A6F] tabular-nums">
          {publicConfig.configured
            ? `Supabase Auth (${publicConfig.projectRef || 'connected'}) · Bucket: ${publicConfig.storageBucket}`
            : 'Initializing Kadam Cloud'}
        </span>
        <span className="font-mono text-[12px] leading-[16px] font-medium text-[#6A6A6F] tabular-nums">
          Private Cloud Storage
        </span>
      </footer>
    </main>
  );
}
