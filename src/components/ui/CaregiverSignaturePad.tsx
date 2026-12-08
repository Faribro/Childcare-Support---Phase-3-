'use client';

import React, { useRef, useState, useEffect, useCallback } from 'react';
import { Button } from './Button';
import {
  saveCaregiverSignatureBlob,
  getCaregiverSignatureBlob,
  deleteCaregiverSignatureBlob,
} from '@/lib/db/dexieDb';
import {
  PenTool,
  RotateCcw,
  CheckCircle2,
  Trash2,
  FileCheck,
  ShieldCheck,
  Undo2,
  Lock,
} from 'lucide-react';

interface Point {
  x: number;
  y: number;
  pressure: number;
  time: number;
}

interface Stroke {
  points: Point[];
  color: string;
  baseWidth: number;
}

interface CaregiverSignaturePadProps {
  submissionUuid: string;
  caregiverName: string;
  caregiverRelationship: string;
  initialSignatureUrl?: string;
  fallbackUuid?: string;
  onSignatureChange?: (dataUrl: string) => void;
  onSignatureSaved?: (blob: Blob) => void;
  onSignatureCleared?: () => void;
  isSaved?: boolean;
  /** Defaults to true when initialSignatureUrl is non-empty (Edit Mode locked preview). */
  lockedPreviewByDefault?: boolean;
}

function getOptimizedSignatureDataUrl(canvas: HTMLCanvasElement): string {
  try {
    if (typeof document === 'undefined') return canvas.toDataURL('image/png');
    const maxWidth = 480;
    if (canvas.width <= maxWidth) {
      return canvas.toDataURL('image/png');
    }
    const scale = maxWidth / canvas.width;
    const targetW = maxWidth;
    const targetH = Math.max(1, Math.round(canvas.height * scale));
    const offscreen = document.createElement('canvas');
    offscreen.width = targetW;
    offscreen.height = targetH;
    const ctx = offscreen.getContext('2d');
    if (!ctx) return canvas.toDataURL('image/png');
    ctx.drawImage(canvas, 0, 0, targetW, targetH);
    return offscreen.toDataURL('image/png');
  } catch {
    return canvas.toDataURL('image/png');
  }
}

export function CaregiverSignaturePad({
  submissionUuid,
  caregiverName,
  caregiverRelationship,
  initialSignatureUrl,
  fallbackUuid,
  onSignatureChange,
  onSignatureSaved,
  onSignatureCleared,
  isSaved: externalIsSaved,
  lockedPreviewByDefault,
}: CaregiverSignaturePadProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const strokesRef = useRef<Stroke[]>([]);
  const currentStrokeRef = useRef<Stroke | null>(null);
  const activePointerIdRef = useRef<number | null>(null);
  const activePointersRef = useRef<Set<number>>(new Set());
  const hasUserReplacedRef = useRef<boolean>(false);
  const preservedInitialUrlRef = useRef<string>(initialSignatureUrl?.trim() || '');

  useEffect(() => {
    const trimmed = initialSignatureUrl?.trim() || '';
    if (trimmed && !hasUserReplacedRef.current) {
      preservedInitialUrlRef.current = trimmed;
    }
  }, [initialSignatureUrl]);

  const effectiveInitialUrl = (initialSignatureUrl?.trim() || preservedInitialUrlRef.current || '').trim();
  const hasSavedInitialUrl = effectiveInitialUrl.length > 0;
  const useLockedPreview = lockedPreviewByDefault ?? hasSavedInitialUrl;

  const [isEditingSignature, setIsEditingSignature] = useState(!useLockedPreview);
  const [showReplaceConfirm, setShowReplaceConfirm] = useState(false);
  const [isCanvasArmed, setIsCanvasArmed] = useState(false);
  const [isDrawing, setIsDrawing] = useState(false);
  const [strokeCount, setStrokeCount] = useState(0);
  const [isSavedLocal, setIsSavedLocal] = useState(false);
  const [inkColor, setInkColor] = useState('#0F172A'); // Midnight Navy or Royal Blue
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [showClearConfirm, setShowClearConfirm] = useState(false);

  useEffect(() => {
    if (hasSavedInitialUrl && !hasUserReplacedRef.current && strokesRef.current.length === 0) {
      setIsEditingSignature(!useLockedPreview);
      setShowReplaceConfirm(false);
    }
  }, [hasSavedInitialUrl, useLockedPreview]);

  // Redraw all strokes onto canvas with high-DPI scaling
  const redraw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    const width = rect.width;
    const height = rect.height;

    ctx.clearRect(0, 0, width, height);

    // Render baseline signing guide
    const lineY = Math.round(height * 0.72);
    ctx.save();
    ctx.strokeStyle = 'rgba(203, 213, 225, 0.75)'; // slate-300
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(16, lineY);
    ctx.lineTo(width - 16, lineY);
    ctx.stroke();

    // Small 'x' mark at the left of baseline
    ctx.setLineDash([]);
    ctx.font = 'bold 12px sans-serif';
    ctx.fillStyle = 'rgba(148, 163, 184, 0.85)';
    ctx.fillText('✕', 18, lineY - 4);
    ctx.restore();

    // Render all saved strokes with smooth Bézier interpolation
    const allStrokes = [...strokesRef.current];
    if (currentStrokeRef.current) {
      allStrokes.push(currentStrokeRef.current);
    }

    for (const stroke of allStrokes) {
      const pts = stroke.points;
      if (pts.length === 0) continue;

      ctx.save();
      ctx.strokeStyle = stroke.color;
      ctx.fillStyle = stroke.color;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      if (pts.length === 1) {
        // Single dot tap
        ctx.beginPath();
        ctx.arc(pts[0].x, pts[0].y, stroke.baseWidth * 0.7, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
        continue;
      }

      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);

      for (let i = 1; i < pts.length - 1; i++) {
        const midX = (pts[i].x + pts[i + 1].x) / 2;
        const midY = (pts[i].y + pts[i + 1].y) / 2;
        ctx.lineWidth = stroke.baseWidth;
        ctx.quadraticCurveTo(pts[i].x, pts[i].y, midX, midY);
      }

      // Final segment
      const last = pts[pts.length - 1];
      ctx.lineWidth = stroke.baseWidth;
      ctx.lineTo(last.x, last.y);
      ctx.stroke();
      ctx.restore();
    }
  }, []);

  // Synchronize internal canvas dimensions with client rect and pixel ratio
  const syncCanvasDimensions = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;

    const displayWidth = Math.max(Math.round(rect.width), 300);
    const displayHeight = Math.max(Math.round(rect.height), 180);

    if (canvas.width !== displayWidth * dpr || canvas.height !== displayHeight * dpr) {
      canvas.width = displayWidth * dpr;
      canvas.height = displayHeight * dpr;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.resetTransform?.();
        ctx.scale(dpr, dpr);
      }
      redraw();
    }
  }, [redraw]);

  // Handle window resize and initial load
  useEffect(() => {
    syncCanvasDimensions();
    const handleResize = () => {
      syncCanvasDimensions();
    };
    window.addEventListener('resize', handleResize);
    return () => {
      window.removeEventListener('resize', handleResize);
      if (autoSaveTimerRef.current) clearTimeout(autoSaveTimerRef.current);
    };
  }, [syncCanvasDimensions]);

  // Load existing signature from IndexedDB or initialSignatureUrl when not in locked preview mode
  useEffect(() => {
    if (!isEditingSignature || useLockedPreview) {
      return;
    }
    let active = true;
    async function loadExisting() {
      try {
        let stored = submissionUuid ? await getCaregiverSignatureBlob(submissionUuid) : undefined;
        if (!stored && fallbackUuid) {
          stored = await getCaregiverSignatureBlob(fallbackUuid);
        }

        if (stored && stored.blob && active) {
          setIsSavedLocal(true);
          const url = URL.createObjectURL(stored.blob);
          const img = new Image();
          img.onload = () => {
            if (!active) return;
            syncCanvasDimensions();
            const canvas = canvasRef.current;
            if (canvas) {
              const ctx = canvas.getContext('2d');
              if (ctx) {
                const rect = canvas.getBoundingClientRect();
                ctx.drawImage(img, 0, 0, rect.width, rect.height);
                setStrokeCount(1);
              }
            }
          };
          img.src = url;
          if (onSignatureSaved) onSignatureSaved(stored.blob);
          return;
        }
      } catch (err) {
        console.error('Failed to load caregiver signature:', err);
      }
    }
    loadExisting();
    return () => {
      active = false;
    };
  }, [isEditingSignature, useLockedPreview, submissionUuid, fallbackUuid, onSignatureSaved, syncCanvasDimensions]);

  // Precise pointer coordinate getter
  const getPointerPos = (e: React.PointerEvent<HTMLCanvasElement>): Point => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0, pressure: 0.5, time: Date.now() };
    const rect = canvas.getBoundingClientRect();
    return {
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
      pressure: e.pressure && e.pressure > 0 ? e.pressure : 0.5,
      time: Date.now(),
    };
  };

  const cancelActiveStrokeForMultiTouch = useCallback(() => {
    if (activePointerIdRef.current !== null && canvasRef.current) {
      try {
        if (canvasRef.current.hasPointerCapture?.(activePointerIdRef.current)) {
          canvasRef.current.releasePointerCapture(activePointerIdRef.current);
        }
      } catch (_) {}
    }
    activePointerIdRef.current = null;
    currentStrokeRef.current = null;
    setIsDrawing(false);
    redraw();
  }, [redraw]);

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!isEditingSignature) return;
    activePointersRef.current.add(e.pointerId);

    // Multi-touch or secondary finger: cancel in-progress stroke and allow clean scroll/pinch recovery
    if (!e.isPrimary || activePointersRef.current.size > 1 || (activePointerIdRef.current !== null && activePointerIdRef.current !== e.pointerId)) {
      cancelActiveStrokeForMultiTouch();
      return;
    }

    // In touch mode while idle/unarmed, keep vertical page scroll free instead of trapping touches
    if (e.pointerType === 'touch' && !isCanvasArmed) {
      return;
    }

    e.preventDefault();
    activePointerIdRef.current = e.pointerId;
    if (!isCanvasArmed) {
      setIsCanvasArmed(true);
    }
    try {
      e.currentTarget.setPointerCapture?.(e.pointerId);
    } catch (_) {}

    const canvas = canvasRef.current;
    if (!canvas) return;

    setIsDrawing(true);
    setIsSavedLocal(false);
    setStatusMessage(null);

    const pt = getPointerPos(e);
    currentStrokeRef.current = {
      points: [pt],
      color: inkColor,
      baseWidth: e.pointerType === 'pen' ? 2.2 + pt.pressure * 2.0 : 2.6,
    };

    redraw();
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (activePointersRef.current.size > 1 || e.pointerId !== activePointerIdRef.current) {
      return;
    }
    if (!isDrawing || !currentStrokeRef.current) return;
    e.preventDefault();

    const pt = getPointerPos(e);
    const pts = currentStrokeRef.current.points;
    const last = pts[pts.length - 1];

    // Throttle micro movements for ultra-smooth curve computation
    const dist = Math.hypot(pt.x - last.x, pt.y - last.y);
    if (dist < 1.5) return;

    pts.push(pt);
    redraw();
  };

  const autoSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Save signature to offline Dexie DB (used for both manual and auto-save)
  const saveSignatureInternal = useCallback(async (silent = true) => {
    const canvas = canvasRef.current;
    if (!canvas || strokesRef.current.length === 0) return;

    canvas.toBlob(async (blob) => {
      if (!blob) {
        if (!silent) setStatusMessage('Failed to render signature image.');
        return;
      }
      try {
        if (submissionUuid) {
          await saveCaregiverSignatureBlob(
            submissionUuid,
            blob,
            caregiverName || 'Caregiver',
            caregiverRelationship || 'Approved Caregiver'
          );
        }
        if (fallbackUuid && fallbackUuid !== submissionUuid) {
          await saveCaregiverSignatureBlob(
            fallbackUuid,
            blob,
            caregiverName || 'Caregiver',
            caregiverRelationship || 'Approved Caregiver'
          );
        }
        setIsSavedLocal(true);
        if (!silent) {
          setStatusMessage('Signature captured & saved securely to offline database.');
        }
        if (onSignatureSaved) onSignatureSaved(blob);
        if (onSignatureChange) onSignatureChange(getOptimizedSignatureDataUrl(canvas));
      } catch (err) {
        console.error('Error saving signature Blob:', err);
        if (!silent) setStatusMessage('Error saving signature to local storage.');
      }
    }, 'image/png');
  }, [submissionUuid, fallbackUuid, caregiverName, caregiverRelationship, onSignatureSaved, onSignatureChange]);

  const finishDrawing = () => {
    if (!isDrawing) return;
    setIsDrawing(false);

    if (currentStrokeRef.current && currentStrokeRef.current.points.length > 0) {
      strokesRef.current.push(currentStrokeRef.current);
      currentStrokeRef.current = null;
      setStrokeCount(strokesRef.current.length);

      // Notify parent of updated data URL
      const canvas = canvasRef.current;
      if (canvas && onSignatureChange) {
        try {
          const dataUrl = getOptimizedSignatureDataUrl(canvas);
          onSignatureChange(dataUrl);
        } catch (_) {}
      }

      // Auto-save signature seamlessly on stroke completion
      if (autoSaveTimerRef.current) clearTimeout(autoSaveTimerRef.current);
      autoSaveTimerRef.current = setTimeout(() => {
        saveSignatureInternal(true);
      }, 300);
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    activePointersRef.current.delete(e.pointerId);
    if (e.pointerId !== activePointerIdRef.current) {
      return;
    }
    activePointerIdRef.current = null;
    try {
      if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch (_) {}
    finishDrawing();
  };

  const handlePointerCancel = (e?: React.PointerEvent<HTMLCanvasElement>) => {
    if (e) {
      activePointersRef.current.delete(e.pointerId);
      if (e.pointerId === activePointerIdRef.current) {
        try {
          if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
            e.currentTarget.releasePointerCapture(e.pointerId);
          }
        } catch (_) {}
        cancelActiveStrokeForMultiTouch();
      }
      return;
    }
    activePointersRef.current.clear();
    cancelActiveStrokeForMultiTouch();
  };

  // Undo the last stroke
  const handleUndo = () => {
    if (strokesRef.current.length === 0) return;
    strokesRef.current.pop();
    setStrokeCount(strokesRef.current.length);
    setIsSavedLocal(false);
    setStatusMessage(null);
    redraw();

    const canvas = canvasRef.current;
    if (canvas && onSignatureChange) {
      onSignatureChange(strokesRef.current.length > 0 ? getOptimizedSignatureDataUrl(canvas) : '');
    }

    if (autoSaveTimerRef.current) clearTimeout(autoSaveTimerRef.current);
    if (strokesRef.current.length > 0) {
      autoSaveTimerRef.current = setTimeout(() => {
        saveSignatureInternal(true);
      }, 300);
    } else {
      handleClear();
    }
  };

  // Clear all strokes (never wipes original server signature until user saves revision)
  const handleClear = async () => {
    if (autoSaveTimerRef.current) clearTimeout(autoSaveTimerRef.current);
    strokesRef.current = [];
    currentStrokeRef.current = null;
    setStrokeCount(0);
    setIsSavedLocal(false);
    setStatusMessage(null);
    setShowClearConfirm(false);
    redraw();

    if (!hasSavedInitialUrl) {
      if (submissionUuid) await deleteCaregiverSignatureBlob(submissionUuid);
      if (fallbackUuid && fallbackUuid !== submissionUuid) await deleteCaregiverSignatureBlob(fallbackUuid);
      if (onSignatureCleared) onSignatureCleared();
    }
    if (onSignatureChange) onSignatureChange('');
  };

  const handleConfirmChangeSignature = () => {
    hasUserReplacedRef.current = true;
    strokesRef.current = [];
    currentStrokeRef.current = null;
    setStrokeCount(0);
    setIsSavedLocal(false);
    setShowReplaceConfirm(false);
    setIsEditingSignature(true);
    setIsCanvasArmed(true);
    setStatusMessage(null);
    setTimeout(() => {
      syncCanvasDimensions();
      redraw();
    }, 0);
  };

  const handleCancelKeepExisting = () => {
    if (autoSaveTimerRef.current) clearTimeout(autoSaveTimerRef.current);
    hasUserReplacedRef.current = false;
    strokesRef.current = [];
    currentStrokeRef.current = null;
    activePointersRef.current.clear();
    activePointerIdRef.current = null;
    setStrokeCount(0);
    setIsCanvasArmed(false);
    setShowReplaceConfirm(false);
    setShowClearConfirm(false);
    setIsEditingSignature(false);
    setStatusMessage(null);
    if (effectiveInitialUrl && onSignatureChange) {
      onSignatureChange(effectiveInitialUrl);
    }
  };

  // Manual trigger for saving
  const handleSaveSignature = async () => {
    if (strokeCount === 0) {
      setStatusMessage('Please draw a signature before saving.');
      return;
    }
    await saveSignatureInternal(false);
  };

  const hasContent = strokeCount > 0;

  return (
    <div ref={containerRef} className="bg-white rounded-2xl border border-slate-200 p-4 sm:p-5 shadow-xs space-y-3.5 select-none">
      {/* Top Header Row */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 pb-2.5 border-b border-slate-100">
        <div className="flex items-center space-x-2">
          <div className="flex items-center justify-center w-7 h-7 rounded-lg bg-purple-100 text-purple-700 shrink-0">
            <PenTool className="h-4 w-4" />
          </div>
          <div>
            <h3 className="text-xs sm:text-sm font-bold text-slate-900">Caregiver Digital Signature *</h3>
            <p className="text-[11px] text-slate-500">
              Sign smoothly inside the box using finger, stylus, or mouse.
            </p>
          </div>
        </div>

        {/* Signatory Metadata Badge */}
        <div className="inline-flex items-center space-x-1.5 bg-slate-50 border border-slate-200 px-2.5 py-1.5 rounded-xl text-xs whitespace-nowrap self-start sm:self-auto">
          <span className="text-slate-400 text-[10px] uppercase font-bold">Signatory:</span>
          <span className="font-bold text-slate-900">{caregiverName || 'Caregiver'}</span>
          {caregiverRelationship ? (
            <span className="text-slate-500 text-[11px]">({caregiverRelationship})</span>
          ) : null}
        </div>
      </div>

      {/* Locked Preview (Edit Mode) OR Scroll-Safe Signature Pad */}
      {!isEditingSignature && hasSavedInitialUrl ? (
        <div
          data-testid="signature-locked-preview"
          className="relative rounded-xl border border-slate-200 bg-[#FAFBFD] p-3.5 space-y-3"
          style={{ touchAction: 'pan-y' }}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-[11px] font-bold text-emerald-800 bg-emerald-50 border border-emerald-200 px-2.5 py-1 rounded-full">
              <Lock className="w-3.5 h-3.5 text-emerald-600" />
              <span>Saved Signature Locked (Scroll Safe)</span>
            </span>
          </div>
          <div className="h-[170px] w-full flex items-center justify-center bg-white rounded-lg border border-slate-200 overflow-hidden" style={{ touchAction: 'pan-y' }}>
            <img
              src={effectiveInitialUrl}
              alt="Saved caregiver signature preview"
              className="max-h-full max-w-full object-contain pointer-events-none select-none"
            />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            {!showReplaceConfirm ? (
              <button
                type="button"
                onClick={() => setShowReplaceConfirm(true)}
                className="min-h-[48px] inline-flex items-center gap-2 px-4 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-xs font-bold transition-colors cursor-pointer"
              >
                <PenTool className="w-4 h-4 text-purple-600" />
                <span>Change signature</span>
              </button>
            ) : (
              <div className="flex flex-wrap items-center gap-2 bg-amber-50 border border-amber-200 rounded-xl p-2.5 w-full">
                <span className="text-xs font-semibold text-amber-950 flex-1">
                  Replace saved caregiver signature? Your existing signature stays safe until you save this revision.
                </span>
                <button
                  type="button"
                  onClick={handleConfirmChangeSignature}
                  className="min-h-[48px] px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold cursor-pointer"
                >
                  Confirm replace
                </button>
                <button
                  type="button"
                  onClick={() => setShowReplaceConfirm(false)}
                  className="min-h-[48px] px-4 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold cursor-pointer"
                >
                  Keep existing
                </button>
              </div>
            )}
          </div>
        </div>
      ) : (
        <>
          <div
            className={`relative border-2 border-dashed rounded-xl bg-[#FAFBFD] overflow-hidden transition-colors ${
              isCanvasArmed
                ? 'border-purple-400 touch-none'
                : 'border-slate-300 hover:border-purple-400 touch-pan-y'
            }`}
            style={{ touchAction: isCanvasArmed ? 'none' : 'pan-y' }}
          >
            <canvas
              ref={canvasRef}
              className={`w-full h-[190px] sm:h-[210px] cursor-crosshair bg-transparent block ${
                isCanvasArmed ? 'touch-none' : 'touch-pan-y'
              }`}
              style={{ touchAction: isCanvasArmed ? 'none' : 'pan-y' }}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerCancel={handlePointerCancel}
              onLostPointerCapture={() => {
                activePointerIdRef.current = null;
                finishDrawing();
              }}
            />

            {/* Touch-scroll safety overlay: leaves vertical scroll untrapped until user taps to sign */}
            {!isCanvasArmed && !hasContent && (
              <div
                className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-slate-500 pointer-events-none"
                style={{ touchAction: 'pan-y' }}
              >
                <button
                  type="button"
                  data-testid="arm-signature-pad-btn"
                  onClick={() => setIsCanvasArmed(true)}
                  className="pointer-events-auto min-h-[48px] inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-white/95 hover:bg-purple-50 border border-purple-200 text-purple-800 text-xs font-bold shadow-xs cursor-pointer"
                >
                  <PenTool className="h-4 w-4 text-purple-600" />
                  <span>Tap to Sign Inside Box</span>
                </button>
                <span className="text-[11px] font-medium text-slate-500 bg-[#FAFBFD]/95 px-2.5 py-0.5 rounded-full text-center max-w-[90%] leading-tight">
                  Swipe to scroll page; tap button above to sign
                </span>
              </div>
            )}

            {isCanvasArmed && (
              <div className="absolute top-2.5 left-2.5 flex items-center gap-1.5 z-10">
                <button
                  type="button"
                  onClick={() => setIsCanvasArmed(false)}
                  className="min-h-[36px] inline-flex items-center gap-1 bg-white/95 hover:bg-slate-50 text-slate-700 border border-slate-200 px-2.5 py-1 rounded-full text-[11px] font-bold shadow-2xs cursor-pointer"
                >
                  <Lock className="h-3 w-3 text-slate-500" />
                  <span>Done Signing (Scroll Page)</span>
                </button>
              </div>
            )}

            {/* Verified & Saved Badge */}
            {(isSavedLocal || externalIsSaved) && (
              <div className="absolute top-2.5 right-2.5 flex items-center space-x-1.5 bg-emerald-50 text-emerald-800 border border-emerald-300/90 px-3 py-1 rounded-full text-[11px] font-bold shadow-xs">
                <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                <span>Signature Verified &amp; Saved</span>
              </div>
            )}

            {/* Ink Color Picker */}
            <div className="absolute bottom-2 left-2 flex items-center space-x-1.5 bg-white/90 backdrop-blur-xs border border-slate-200 rounded-lg px-2 py-1 text-[10px] font-bold text-slate-600 shadow-2xs">
              <span>Ink:</span>
              <button
                type="button"
                onClick={() => setInkColor('#0F172A')}
                title="Midnight Slate"
                className={`w-4 h-4 rounded-full bg-[#0F172A] transition-transform ${inkColor === '#0F172A' ? 'ring-2 ring-purple-500 scale-110' : 'opacity-70'}`}
              />
              <button
                type="button"
                onClick={() => setInkColor('#1E3A8A')}
                title="Royal Blue Ink"
                className={`w-4 h-4 rounded-full bg-[#1E3A8A] transition-transform ${inkColor === '#1E3A8A' ? 'ring-2 ring-purple-500 scale-110' : 'opacity-70'}`}
              />
            </div>
          </div>

          {/* Action Buttons Toolbar */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 pt-1">
            {showClearConfirm ? (
              <div className="flex items-center gap-2 bg-rose-50 border border-rose-200 p-2 rounded-xl text-xs">
                <span className="text-rose-800 font-semibold">Clear signature?</span>
                <button
                  type="button"
                  onClick={handleClear}
                  className="min-h-[44px] px-3 py-1.5 rounded-lg bg-rose-600 text-white font-bold hover:bg-rose-700 cursor-pointer"
                >
                  Yes, Clear
                </button>
                <button
                  type="button"
                  onClick={() => setShowClearConfirm(false)}
                  className="min-h-[44px] px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-slate-700 font-semibold hover:bg-slate-50 cursor-pointer"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleUndo}
                  disabled={!hasContent}
                  className="min-h-[44px] touch-target inline-flex items-center justify-center space-x-1 px-3 py-2 rounded-xl border border-slate-200 text-slate-700 bg-white hover:bg-slate-50 text-xs font-semibold disabled:opacity-40 disabled:cursor-not-allowed transition-all cursor-pointer"
                >
                  <Undo2 className="h-4 w-4 text-slate-500" />
                  <span>Undo</span>
                </button>

                <button
                  type="button"
                  onClick={() => setShowClearConfirm(true)}
                  disabled={!hasContent}
                  className="min-h-[48px] touch-target-48 inline-flex items-center justify-center space-x-1.5 px-3.5 py-2 rounded-xl border border-rose-200 text-rose-700 bg-white hover:bg-rose-50 text-xs font-bold disabled:opacity-40 disabled:cursor-not-allowed transition-all cursor-pointer"
                >
                  <Trash2 className="h-4 w-4 text-rose-500" />
                  <span>Clear</span>
                </button>

                {hasSavedInitialUrl && (
                  <button
                    type="button"
                    onClick={handleCancelKeepExisting}
                    className="min-h-[48px] inline-flex items-center justify-center px-3.5 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold cursor-pointer"
                  >
                    Cancel / Keep existing
                  </button>
                )}
              </div>
            )}

            <button
              type="button"
              onClick={handleSaveSignature}
              disabled={!hasContent}
              className={`min-h-[48px] touch-target-48 inline-flex items-center justify-center space-x-2 px-5 py-2.5 rounded-xl text-xs font-bold transition-all cursor-pointer shadow-xs ${
                isSavedLocal
                  ? 'bg-emerald-600 text-white hover:bg-emerald-700'
                  : 'bg-purple-600 text-white hover:bg-purple-700 disabled:opacity-50 disabled:cursor-not-allowed'
              }`}
            >
              <CheckCircle2 className="h-4 w-4" />
              <span>{isSavedLocal ? 'Signature Confirmed' : 'Save & Confirm Signature'}</span>
            </button>
          </div>
        </>
      )}

      {/* Accessible Alternative Protocol Note */}
      <div className="pt-2 border-t border-slate-100 flex items-start gap-2 text-[11px] text-slate-500">
        <ShieldCheck className="w-4 h-4 text-slate-400 shrink-0 mt-0.5" />
        <span>
          <strong>Consent Protocol:</strong> If the caregiver is unable to provide a digital touch signature, record spoken verbal consent or document witnessed thumb impression as authorized under clinical supervisor guidelines.
        </span>
      </div>

      {/* Status Alert */}
      {statusMessage && (
        <p className={`text-xs font-semibold px-3 py-2 rounded-lg ${
          isSavedLocal
            ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
            : 'bg-amber-50 text-amber-800 border border-amber-200'
        }`}>
          {statusMessage}
        </p>
      )}
    </div>
  );
}
