'use client';

import React, { useEffect, useState, useCallback } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { Volume2, VolumeX, ArrowRight, X } from 'lucide-react';
import { cosmicSound } from '@/lib/audio/cosmicSoundEngine';
import {
  SERVER_CONFIRMATION_EVENT,
  type ConfirmationCueKind,
  type ServerConfirmedCelebrationPayload,
} from '@/lib/audio/confirmationCue';

const COPY_MAP: Record<
  ConfirmationCueKind,
  {
    enTitle: string;
    hiTitle: string;
    enSubtitle: string;
    hiSubtitle: string;
  }
> = {
  submit: {
    enTitle: 'Survey submitted',
    hiTitle: 'सर्वेक्षण जमा हो गया',
    enSubtitle: 'Confirmed on central server.',
    hiSubtitle: 'केंद्रीय सर्वर पर पुष्टि हो गई।',
  },
  revision: {
    enTitle: 'Revision submitted',
    hiTitle: 'संशोधन जमा हो गया',
    enSubtitle: 'Updated record saved safely on central server.',
    hiSubtitle: 'अद्यतन रिकॉर्ड केंद्रीय सर्वर पर सुरक्षित हो गया।',
  },
  sync: {
    enTitle: 'Survey synced',
    hiTitle: 'सर्वेक्षण सिंक हो गया',
    enSubtitle: 'Queued survey confirmed on central server.',
    hiSubtitle: 'कतारबद्ध सर्वेक्षण केंद्रीय सर्वर पर पुष्टि हो गया।',
  },
  otp: {
    enTitle: 'OTP verified',
    hiTitle: 'ओटीपी सत्यापित',
    enSubtitle: 'Verification confirmed by server.',
    hiSubtitle: 'सर्वर द्वारा सत्यापन पूरा हुआ।',
  },
  signin: {
    enTitle: 'Signed in',
    hiTitle: 'साइन इन सफल',
    enSubtitle: 'Welcome back to Childcare Support.',
    hiSubtitle: 'चाइल्डकेयर सपोर्ट में पुनः स्वागत है।',
  },
};

function resolveCurrentLang(): 'en' | 'hi' {
  if (typeof window === 'undefined') return 'en';
  try {
    const stored =
      window.localStorage.getItem('app_language') ||
      window.localStorage.getItem('child_nutrition_language') ||
      document.documentElement.lang ||
      'en';
    return stored.toLowerCase().startsWith('hi') ? 'hi' : 'en';
  } catch {
    return 'en';
  }
}

export function SubmissionConfirmationOverlay() {
  const router = useRouter();
  const pathname = usePathname();
  const [active, setActive] = useState<ServerConfirmedCelebrationPayload | null>(null);
  const [soundEnabled, setSoundEnabled] = useState<boolean>(() => cosmicSound.isEnabled());
  const [lang, setLang] = useState<'en' | 'hi'>('en');

  useEffect(() => {
    setSoundEnabled(cosmicSound.isEnabled());
    return cosmicSound.subscribe((enabled) => {
      setSoundEnabled(enabled);
    });
  }, []);

  useEffect(() => {
    const handleConfirmation = (evt: Event) => {
      const detail = (evt as CustomEvent<ServerConfirmedCelebrationPayload>)?.detail;
      if (!detail || !detail.serverConfirmed) return;
      setLang(resolveCurrentLang());
      setActive(detail);
    };

    window.addEventListener(SERVER_CONFIRMATION_EVENT, handleConfirmation);
    return () => {
      window.removeEventListener(SERVER_CONFIRMATION_EVENT, handleConfirmation);
    };
  }, []);

  useEffect(() => {
    if (!active) return;
    const autoDismissMs = active.kind === 'otp' || active.kind === 'signin' ? 2800 : 5200;
    const timer = window.setTimeout(() => {
      setActive(null);
    }, autoDismissMs);
    return () => window.clearTimeout(timer);
  }, [active]);

  const handleToggleSound = useCallback(() => {
    const next = !cosmicSound.isEnabled();
    cosmicSound.setEnabled(next);
    if (next) {
      cosmicSound.primeFromGesture();
      cosmicSound.playConfirmationChime(active?.kind || 'submit');
    }
  }, [active?.kind]);

  const handleViewSubmitted = useCallback(() => {
    setActive(null);
    if (!pathname?.startsWith('/assessment/sync')) {
      router.push('/assessment/sync?tab=synced');
    }
  }, [pathname, router]);

  if (!active) return null;

  const copy = COPY_MAP[active.kind] || COPY_MAP.submit;
  const title = lang === 'hi' ? copy.hiTitle : copy.enTitle;
  const subtitle =
    lang === 'hi'
      ? active.subtitleHi || copy.hiSubtitle
      : active.subtitleEn || copy.enSubtitle;
  const surveyIdBadge = active.displayRef || active.remoteSubmissionId;
  const showSurveyCta =
    active.kind === 'submit' || active.kind === 'revision' || active.kind === 'sync';

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="server-confirmation-overlay"
      className="fixed inset-x-0 bottom-4 sm:bottom-6 z-[90] px-3.5 sm:px-6 flex justify-center pointer-events-none"
    >
      <style>{`
        @keyframes cscRingPop {
          0% { transform: scale(0.72); opacity: 0; }
          65% { transform: scale(1.06); opacity: 1; }
          100% { transform: scale(1); opacity: 1; }
        }
        @keyframes cscDrawCheck {
          0% { stroke-dashoffset: 48; }
          100% { stroke-dashoffset: 0; }
        }
        @keyframes cscLeafFloatA {
          0% { transform: translate(0px, 8px) scale(0.6) rotate(-12deg); opacity: 0; }
          35% { opacity: 0.95; }
          100% { transform: translate(-14px, -22px) scale(1) rotate(14deg); opacity: 0; }
        }
        @keyframes cscLeafFloatB {
          0% { transform: translate(0px, 8px) scale(0.6) rotate(14deg); opacity: 0; }
          35% { opacity: 0.95; }
          100% { transform: translate(16px, -24px) scale(1) rotate(-18deg); opacity: 0; }
        }
        @keyframes cscCardRise {
          0% { transform: translateY(18px) scale(0.96); opacity: 0; }
          100% { transform: translateY(0) scale(1); opacity: 1; }
        }
        .csc-confirm-card { opacity: 1; transform: translateY(0) scale(1); }
        .csc-check-stroke { stroke-dasharray: 48; stroke-dashoffset: 0; }
        @media (prefers-reduced-motion: no-preference) {
          .csc-confirm-card { animation: cscCardRise 0.34s cubic-bezier(0.22, 1, 0.36, 1) forwards; }
          .csc-ring-halo { animation: cscRingPop 0.52s cubic-bezier(0.22, 1, 0.36, 1) forwards; }
          .csc-check-stroke { animation: cscDrawCheck 0.65s 0.14s cubic-bezier(0.22, 1, 0.36, 1) both; }
          .csc-petal-a { animation: cscLeafFloatA 1.35s 0.2s cubic-bezier(0.22, 1, 0.36, 1) both; }
          .csc-petal-b { animation: cscLeafFloatB 1.4s 0.25s cubic-bezier(0.22, 1, 0.36, 1) both; }
        }
        @media (prefers-reduced-motion: reduce) {
          .csc-petal-a, .csc-petal-b { display: none; }
        }
      `}</style>

      <div className="csc-confirm-card pointer-events-auto relative w-full max-w-md rounded-2xl border border-emerald-200 bg-gradient-to-br from-[#F4FBF7] via-white to-[#FFFBEB] p-4 shadow-[0_20px_48px_-14px_rgba(5,150,105,0.28)]">
        <div className="flex items-start gap-3.5">
          {/* Garden Sunburst + Soft Emerald Ring + Self-Drawing Checkmark */}
          <div className="relative flex h-12 w-12 shrink-0 items-center justify-center">
            <span
              aria-hidden="true"
              className="csc-ring-halo absolute inset-0 rounded-full bg-gradient-to-tr from-emerald-100 via-emerald-50 to-amber-100 ring-2 ring-emerald-300/70"
            />
            <svg
              viewBox="0 0 48 48"
              className="relative h-11 w-11 overflow-visible"
              aria-hidden="true"
            >
              {/* Soft sun & rising garden petals */}
              <circle cx="24" cy="24" r="19" fill="none" stroke="#A7F3D0" strokeWidth="2.2" />
              <path
                className="csc-petal-a"
                d="M12 16 C9 11, 14 7, 17 11 C18 14, 15 17, 12 16 Z"
                fill="#34D399"
              />
              <path
                className="csc-petal-b"
                d="M36 16 C39 11, 34 7, 31 11 C30 14, 33 17, 36 16 Z"
                fill="#FBBF24"
              />
              {/* Checkmark stroke */}
              <path
                className="csc-check-stroke"
                d="M15 24.5 L21.5 31 L34 18"
                fill="none"
                stroke="#059669"
                strokeWidth="3.4"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </div>

          <div className="min-w-0 flex-1 space-y-1.5">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h4 className="text-sm font-extrabold text-emerald-950 tracking-tight">
                  {title}
                </h4>
                <p className="text-xs text-slate-600 leading-snug">{subtitle}</p>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={handleToggleSound}
                  aria-label={soundEnabled ? 'Mute confirmation sounds' : 'Unmute confirmation sounds'}
                  title={soundEnabled ? 'Sound On' : 'Sound Muted'}
                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 cursor-pointer"
                >
                  {soundEnabled ? <Volume2 className="h-3.5 w-3.5 text-emerald-700" /> : <VolumeX className="h-3.5 w-3.5 text-slate-400" />}
                </button>
                <button
                  type="button"
                  onClick={() => setActive(null)}
                  aria-label="Close confirmation"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700 cursor-pointer"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
              {surveyIdBadge && (
                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 border border-emerald-200 px-2.5 py-0.5 text-[11px] font-mono font-bold text-emerald-900">
                  ID: {surveyIdBadge}
                </span>
              )}

              {showSurveyCta && (
                <button
                  type="button"
                  onClick={handleViewSubmitted}
                  className="ml-auto inline-flex items-center gap-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 px-3 py-1.5 text-[11px] font-bold text-white shadow-2xs transition-colors cursor-pointer min-h-[36px]"
                >
                  <span>{lang === 'hi' ? 'जमा किए गए सर्वेक्षण देखें' : 'View submitted surveys'}</span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
