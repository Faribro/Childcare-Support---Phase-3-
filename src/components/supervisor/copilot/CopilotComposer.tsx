'use client';

import React, { useRef, useState } from 'react';
import {
  Mic,
  MicOff,
  Paperclip,
  Send,
  Square,
  X,
  FileText,
} from 'lucide-react';
import type { CopilotMode } from '@/features/copilot/copilotTypes';
import { sanitizeCopilotText } from '@/lib/security/piiRedactor';

interface CopilotComposerProps {
  value: string;
  onChange: (val: string) => void;
  mode: CopilotMode;
  onModeChange: (mode: CopilotMode) => void;
  onSubmit: (attachedNotes?: string) => void;
  onStop?: () => void;
  isGenerating: boolean;
}

const MODE_LABELS: Array<{ id: CopilotMode; label: string }> = [
  { id: 'auto', label: 'Auto (Smart Tools)' },
  { id: 'leadership_26q', label: '26-Q Leadership Brief' },
  { id: 'clinical_kyc', label: 'Clinical & KYC Audit' },
  { id: 'offline', label: 'Offline Deterministic' },
];

export function CopilotComposer({
  value,
  onChange,
  mode,
  onModeChange,
  onSubmit,
  onStop,
  isGenerating,
}: CopilotComposerProps) {
  const [notesOpen, setNotesOpen] = useState(false);
  const [attachedNotes, setAttachedNotes] = useState('');
  const [isListening, setIsListening] = useState(false);
  const [speechLang, setSpeechLang] = useState<'en-IN' | 'hi-IN'>('en-IN');
  const recognitionRef = useRef<any>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const toggleVoiceInput = () => {
    if (typeof window === 'undefined') return;
    const SpeechRec =
      (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SpeechRec) return;

    if (isListening && recognitionRef.current) {
      recognitionRef.current.stop();
      setIsListening(false);
      return;
    }

    const rec = new SpeechRec();
    rec.lang = speechLang;
    rec.interimResults = false;
    rec.maxAlternatives = 1;
    rec.onresult = (event: any) => {
      const transcript = event?.results?.[0]?.[0]?.transcript || '';
      if (transcript) {
        onChange(value ? `${value} ${transcript}` : transcript);
      }
    };
    rec.onend = () => setIsListening(false);
    rec.onerror = () => setIsListening(false);
    recognitionRef.current = rec;
    setIsListening(true);
    rec.start();
  };

  const handleNotesFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const raw = await file.text();
      setAttachedNotes(sanitizeCopilotText(raw.slice(0, 8000)));
      setNotesOpen(true);
    } finally {
      e.target.value = '';
    }
  };

  const handleSend = () => {
    if (isGenerating) return;
    const cleanedNotes = attachedNotes.trim() ? sanitizeCopilotText(attachedNotes.trim()) : undefined;
    if (!value.trim() && !cleanedNotes) return;
    onSubmit(cleanedNotes);
    setAttachedNotes('');
    setNotesOpen(false);
  };

  return (
    <div className="border-t border-slate-200 bg-white p-3 space-y-2">
      {/* Mode Selector Row */}
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <div className="flex flex-wrap items-center gap-1">
          {MODE_LABELS.map((m) => (
            <button
              key={m.id}
              type="button"
              onClick={() => onModeChange(m.id)}
              className={`rounded-full px-2.5 py-0.5 text-[10px] font-bold transition-colors cursor-pointer ${
                mode === m.id
                  ? 'bg-[#155AD1] text-white shadow-2xs'
                  : 'bg-slate-100 text-slate-600 hover:bg-sky-50 hover:text-[#093282]'
              }`}
            >
              {m.label}
            </button>
          ))}
        </div>

        <button
          type="button"
          onClick={() => setSpeechLang((l) => (l === 'en-IN' ? 'hi-IN' : 'en-IN'))}
          className="text-[10px] font-semibold text-slate-500 hover:text-[#155AD1] cursor-pointer"
          title="Toggle voice dictation language (English / Hindi)"
        >
          Mic: {speechLang === 'en-IN' ? 'EN' : 'हिन्दी'}
        </button>
      </div>

      {/* Expandable Field Notes Drawer inside Composer */}
      {notesOpen && (
        <div className="rounded-xl border border-indigo-200 bg-indigo-50/40 p-2.5 space-y-1.5">
          <div className="flex items-center justify-between text-[11px] font-bold text-indigo-950">
            <span className="inline-flex items-center gap-1">
              <FileText className="h-3.5 w-3.5 text-indigo-600" />
              Attach / Paste Field Notes (Privacy-Scrubbed Before Extraction)
            </span>
            <button
              type="button"
              onClick={() => setNotesOpen(false)}
              className="text-slate-400 hover:text-slate-700 cursor-pointer"
              aria-label="Close field notes box"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <textarea
            rows={2}
            value={attachedNotes}
            onChange={(e) => setAttachedNotes(e.target.value)}
            placeholder="Paste Hindi/English interview notes (e.g., age 9, weight 22.5 kg, height 124 cm, Hb 6.8, school fees 4500)..."
            className="w-full rounded-lg border border-indigo-200 bg-white px-2.5 py-1.5 text-xs text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-400"
          />
        </div>
      )}

      {/* Gemini-Style Floating Pill Composer */}
      <div className="flex items-end gap-2 rounded-2xl border border-slate-300 bg-slate-50/70 focus-within:bg-white focus-within:border-[#155AD1] focus-within:ring-2 focus-within:ring-sky-500/20 px-3 py-2 transition-all">
        <input
          ref={fileInputRef}
          type="file"
          accept=".txt,.md,.csv,.json"
          className="hidden"
          onChange={handleNotesFile}
        />

        <button
          type="button"
          onClick={() => setNotesOpen((v) => !v)}
          onDoubleClick={() => fileInputRef.current?.click()}
          title="Paste interview notes or attach .txt field note (click to toggle)"
          aria-label="Attach or paste field notes"
          className={`p-1.5 rounded-full transition-colors cursor-pointer shrink-0 ${
            notesOpen || attachedNotes.trim()
              ? 'bg-indigo-100 text-indigo-700'
              : 'text-slate-500 hover:bg-slate-200/70 hover:text-slate-800'
          }`}
        >
          <Paperclip className="h-4 w-4" />
        </button>

        <textarea
          data-testid="copilot-composer-input"
          rows={1}
          value={value}
          onChange={(e) => {
            onChange(e.target.value);
            e.target.style.height = 'auto';
            e.target.style.height = `${Math.min(e.target.scrollHeight, 120)}px`;
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              handleSend();
            }
          }}
          placeholder="Ask about pending docs, clinical risks, 26-Q metrics, or filter table..."
          aria-label="Ask Childcare Intelligence Copilot"
          className="flex-1 resize-none bg-transparent py-1 text-xs sm:text-[13px] text-slate-900 placeholder:text-slate-400 focus:outline-none max-h-[120px]"
        />

        <button
          type="button"
          onClick={toggleVoiceInput}
          title="Voice input (English / Hindi)"
          aria-label="Voice input"
          className={`p-1.5 rounded-full transition-colors cursor-pointer shrink-0 ${
            isListening
              ? 'bg-rose-100 text-rose-700 animate-pulse'
              : 'text-slate-500 hover:bg-slate-200/70 hover:text-slate-800'
          }`}
        >
          {isListening ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
        </button>

        {isGenerating ? (
          <button
            type="button"
            onClick={onStop}
            aria-label="Stop generating"
            className="inline-flex items-center gap-1 rounded-full bg-rose-600 hover:bg-rose-700 px-3 py-1.5 text-xs font-bold text-white shadow-2xs cursor-pointer shrink-0"
          >
            <Square className="h-3 w-3 fill-current" />
            <span>Stop</span>
          </button>
        ) : (
          <button
            type="button"
            data-testid="copilot-send-button"
            onClick={handleSend}
            disabled={!value.trim() && !attachedNotes.trim()}
            aria-label="Send message"
            className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-[#155AD1] hover:bg-[#093282] text-white disabled:opacity-40 transition-colors cursor-pointer shrink-0"
          >
            <Send className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
    </div>
  );
}
