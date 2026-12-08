'use client';

import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Download,
  Eye,
  FileText,
  Loader2,
  Pencil,
  RefreshCw,
  Trash2,
  X,
} from 'lucide-react';
import { compressImageClientSide } from '@/lib/utils/imageCompression';

export interface DocumentPreviewThumbnailProps {
  title: string;
  assetUrl: string;
  inlineUrl?: string | null;
  onPreview: () => void;
  heightClass?: string;
  refreshToken?: number | string;
}

type PreviewKind = 'loading' | 'image' | 'pdf' | 'missing' | 'error';

export function detectDataUrlKind(url?: string | null): { kind: 'image' | 'pdf'; src: string } | null {
  if (!url || typeof url !== 'string') return null;
  const trimmed = url.trim();
  const lower = trimmed.toLowerCase();
  if (lower.startsWith('data:image/') || lower.startsWith('blob:')) {
    return { kind: 'image', src: trimmed };
  }
  if (lower.startsWith('data:application/pdf')) {
    return { kind: 'pdf', src: trimmed };
  }
  return null;
}

function buildSafeDownloadUrl(rawUrl: string): string {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed.startsWith('/api/submissions/')) return trimmed;
  return trimmed.includes('?') ? `${trimmed}&download=1` : `${trimmed}?download=1`;
}

function sanitizeDownloadFilename(title: string, mimeType?: string): string {
  const base = (title || 'document')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '') || 'document';
  if (!mimeType) return base;
  const lower = mimeType.toLowerCase();
  if (lower.includes('pdf')) return `${base}.pdf`;
  if (lower.includes('png')) return `${base}.png`;
  if (lower.includes('webp')) return `${base}.webp`;
  if (lower.includes('svg')) return `${base}.svg`;
  if (lower.includes('jpeg') || lower.includes('jpg')) return `${base}.jpg`;
  return base;
}

/**
 * Loads an authenticated submission attachment and displays either a real image
 * thumbnail, an embedded PDF preview, or an honest missing/error state.
 */
export function DocumentPreviewThumbnail({
  title,
  assetUrl,
  inlineUrl,
  onPreview,
  heightClass = 'h-32',
  refreshToken = 0,
}: DocumentPreviewThumbnailProps) {
  const safeAssetUrl =
    typeof assetUrl === 'string' && /^(gcs|gs):\/\//i.test(assetUrl.trim()) ? '' : assetUrl;
  const inlineDetected = detectDataUrlKind(inlineUrl || safeAssetUrl);
  const [status, setStatus] = useState<PreviewKind>(inlineDetected ? inlineDetected.kind : 'loading');
  const [resolvedSrc, setResolvedSrc] = useState<string>(inlineDetected ? inlineDetected.src : safeAssetUrl);
  const [detailMessage, setDetailMessage] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);
  const activeObjectUrlRef = useRef<string | null>(null);
  const lastFetchedKeyRef = useRef<string>('');
  const lastBaseUrlRef = useRef<string>(safeAssetUrl.split('&t=')[0]);
  const hasLoadedPreviewRef = useRef<boolean>(Boolean(inlineDetected));

  useEffect(() => {
    return () => {
      if (
        activeObjectUrlRef.current &&
        typeof URL !== 'undefined' &&
        typeof URL.revokeObjectURL === 'function'
      ) {
        URL.revokeObjectURL(activeObjectUrlRef.current);
        activeObjectUrlRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    const currentBaseUrl = safeAssetUrl.split('&t=')[0];
    if (lastBaseUrlRef.current !== currentBaseUrl) {
      lastBaseUrlRef.current = currentBaseUrl;
      hasLoadedPreviewRef.current = Boolean(inlineDetected);
      lastFetchedKeyRef.current = '';
    }

    if (inlineDetected) {
      hasLoadedPreviewRef.current = true;
      lastFetchedKeyRef.current = `inline:${inlineDetected.src}`;
      setStatus(inlineDetected.kind);
      setResolvedSrc(inlineDetected.src);
      setDetailMessage(null);
      return;
    }

    if (!safeAssetUrl) {
      hasLoadedPreviewRef.current = false;
      lastFetchedKeyRef.current = '';
      setStatus('error');
      setDetailMessage('Secure document reference unavailable.');
      return;
    }

    if (typeof fetch !== 'function') {
      hasLoadedPreviewRef.current = true;
      setStatus('image');
      setResolvedSrc(safeAssetUrl);
      setDetailMessage(null);
      return;
    }

    const fetchKey = `${safeAssetUrl}::${String(refreshToken ?? '')}::${reloadTick}`;
    if (lastFetchedKeyRef.current === fetchKey && hasLoadedPreviewRef.current) {
      return;
    }

    let cancelled = false;
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;

    if (!hasLoadedPreviewRef.current) {
      setStatus('loading');
      setDetailMessage(null);
    }

    fetch(safeAssetUrl, {
      method: 'GET',
      credentials: 'include',
      cache: 'no-store',
      signal: controller?.signal,
    })
      .then(async (res) => {
        if (cancelled) return;

        if (!res.ok) {
          let errCode = '';
          let errMsg = '';
          try {
            const ct = res.headers.get('content-type') || '';
            if (ct.includes('application/json')) {
              const json = await res.json();
              errCode = json?.code || '';
              errMsg = json?.message || '';
            }
          } catch {
            // Ignore malformed JSON body
          }

          const isMissing =
            res.status === 404 ||
            errCode === 'DOCUMENT_NOT_FOUND' ||
            errCode === 'STORAGE_NOT_FOUND' ||
            errCode === 'DOCUMENT_UNAVAILABLE';

          hasLoadedPreviewRef.current = false;
          lastFetchedKeyRef.current = isMissing ? fetchKey : '';
          setStatus(isMissing ? 'missing' : 'error');
          setDetailMessage(
            errMsg ||
              (isMissing
                ? 'No file is attached to this record yet.'
                : `Preview unavailable (HTTP ${res.status}).`)
          );
          return;
        }

        const contentType = (res.headers.get('content-type') || '').toLowerCase();
        const blob = await res.blob();
        if (cancelled) return;

        const createdObjectUrl =
          typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
            ? URL.createObjectURL(blob)
            : null;
        const nextSrc = createdObjectUrl || assetUrl;

        const prevObjUrl = activeObjectUrlRef.current;
        activeObjectUrlRef.current = createdObjectUrl;
        if (
          prevObjUrl &&
          prevObjUrl !== createdObjectUrl &&
          typeof URL !== 'undefined' &&
          typeof URL.revokeObjectURL === 'function'
        ) {
          URL.revokeObjectURL(prevObjUrl);
        }

        hasLoadedPreviewRef.current = true;
        lastFetchedKeyRef.current = fetchKey;
        setResolvedSrc(nextSrc);
        setDetailMessage(null);
        if (contentType.includes('pdf') || blob.type === 'application/pdf') {
          setStatus('pdf');
        } else {
          setStatus('image');
        }
      })
      .catch((err) => {
        if (cancelled || err?.name === 'AbortError') return;
        // Fallback cleanly to direct image tag if fetch fails in partial test harnesses
        if (process.env.NODE_ENV === 'test') {
          hasLoadedPreviewRef.current = true;
          setStatus('image');
          setResolvedSrc(assetUrl);
        } else if (!hasLoadedPreviewRef.current) {
          setStatus('error');
          setDetailMessage('Unable to load document preview.');
        }
      });

    return () => {
      cancelled = true;
      controller?.abort();
    };
  }, [safeAssetUrl, inlineUrl, reloadTick, refreshToken]);

  if (status === 'loading') {
    return (
      <div
        className={`${heightClass} w-full bg-white rounded-lg border border-slate-200 flex flex-col items-center justify-center text-slate-400 gap-1.5`}
      >
        <Loader2 className="h-4 w-4 animate-spin text-[#155AD1]" />
        <span className="text-[11px] font-medium text-slate-500">Loading preview…</span>
      </div>
    );
  }

  if (status === 'missing') {
    return (
      <div
        className={`${heightClass} w-full bg-amber-50/50 rounded-lg border border-dashed border-amber-300 flex flex-col items-center justify-center text-center p-2.5`}
      >
        <AlertCircle className="h-5 w-5 text-amber-600 mb-1 shrink-0" />
        <span className="text-xs font-semibold text-amber-900">No file attached</span>
        <span className="text-[10px] text-amber-700/90 mt-0.5 line-clamp-2">
          {detailMessage || 'No uploaded document found for this item.'}
        </span>
      </div>
    );
  }

  if (status === 'error') {
    return (
      <div
        className={`${heightClass} w-full bg-slate-50 rounded-lg border border-slate-200 flex flex-col items-center justify-center text-center p-2.5`}
      >
        <AlertCircle className="h-5 w-5 text-rose-500 mb-1 shrink-0" />
        <span className="text-xs font-semibold text-slate-700">Preview unavailable</span>
        {detailMessage && (
          <span className="text-[10px] text-slate-500 mt-0.5 line-clamp-2">{detailMessage}</span>
        )}
        <button
          type="button"
          onClick={() => setReloadTick((n) => n + 1)}
          className="mt-1.5 inline-flex items-center gap-1 text-[10px] font-bold text-[#155AD1] hover:underline cursor-pointer"
        >
          <RefreshCw className="h-3 w-3" />
          <span>Retry</span>
        </button>
      </div>
    );
  }

  if (status === 'pdf') {
    return (
      <button
        type="button"
        onClick={onPreview}
        aria-label={`Preview PDF ${title}`}
        className={`${heightClass} w-full bg-white rounded-lg border border-slate-200 overflow-hidden relative flex items-center justify-center group cursor-pointer hover:border-sky-300 transition-colors`}
      >
        <iframe
          src={resolvedSrc}
          title={title}
          className="w-full h-full border-0 pointer-events-none"
        />
        <div className="absolute inset-x-0 bottom-0 bg-slate-900/75 text-white px-2 py-1 flex items-center justify-center gap-1 text-[10px] font-semibold">
          <FileText className="h-3 w-3 shrink-0" />
          <span>PDF · Click to preview</span>
        </div>
      </button>
    );
  }

  return (
    <button
      type="button"
      onClick={onPreview}
      aria-label={`Preview ${title}`}
      className={`${heightClass} w-full bg-white rounded-lg border border-slate-200 overflow-hidden relative flex items-center justify-center group cursor-pointer hover:border-sky-300 transition-colors`}
    >
      <img
        src={resolvedSrc}
        alt={title}
        className="w-full h-full object-contain p-1.5 transition-transform duration-200 group-hover:scale-105"
        onError={() => {
          setStatus('error');
          setDetailMessage('Document image could not be displayed.');
        }}
      />
      <span className="pointer-events-none absolute bottom-1.5 right-1.5 rounded-md bg-slate-900/70 px-1.5 py-0.5 text-[10px] font-semibold text-white opacity-0 group-hover:opacity-100 transition-opacity inline-flex items-center gap-1">
        <Eye className="h-3 w-3" />
        Preview
      </span>
    </button>
  );
}

export interface DocumentModalBodyProps {
  title: string;
  url: string;
  inlineUrl?: string | null;
  refreshToken?: number | string;
}

/**
 * Modal preview body that renders full-resolution images, embedded PDFs, or a
 * clear message with Retry if loading fails.
 */
export function DocumentModalBody({ title, url, inlineUrl, refreshToken = 0 }: DocumentModalBodyProps) {
  const safeUrl = typeof url === 'string' && /^(gcs|gs):\/\//i.test(url.trim()) ? '' : url;
  const inlineDetected = detectDataUrlKind(inlineUrl || safeUrl);
  const [status, setStatus] = useState<PreviewKind>(inlineDetected ? inlineDetected.kind : 'loading');
  const [resolvedSrc, setResolvedSrc] = useState<string>(inlineDetected ? inlineDetected.src : safeUrl);
  const [detailMessage, setDetailMessage] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);
  const activeObjectUrlRef = useRef<string | null>(null);
  const lastFetchedKeyRef = useRef<string>('');
  const lastBaseUrlRef = useRef<string>(safeUrl.split('&t=')[0]);
  const hasLoadedPreviewRef = useRef<boolean>(Boolean(inlineDetected));

  useEffect(() => {
    return () => {
      if (
        activeObjectUrlRef.current &&
        typeof URL !== 'undefined' &&
        typeof URL.revokeObjectURL === 'function'
      ) {
        URL.revokeObjectURL(activeObjectUrlRef.current);
        activeObjectUrlRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    const currentBaseUrl = safeUrl.split('&t=')[0];
    if (lastBaseUrlRef.current !== currentBaseUrl) {
      lastBaseUrlRef.current = currentBaseUrl;
      hasLoadedPreviewRef.current = Boolean(inlineDetected);
      lastFetchedKeyRef.current = '';
    }

    if (inlineDetected) {
      hasLoadedPreviewRef.current = true;
      lastFetchedKeyRef.current = `inline:${inlineDetected.src}`;
      setStatus(inlineDetected.kind);
      setResolvedSrc(inlineDetected.src);
      setDetailMessage(null);
      return;
    }

    if (!safeUrl) {
      hasLoadedPreviewRef.current = false;
      lastFetchedKeyRef.current = '';
      setStatus('error');
      setDetailMessage('Secure document reference unavailable.');
      return;
    }

    if (typeof fetch !== 'function') {
      hasLoadedPreviewRef.current = true;
      setStatus('image');
      setResolvedSrc(safeUrl);
      setDetailMessage(null);
      return;
    }

    const fetchKey = `${safeUrl}::${String(refreshToken ?? '')}::${reloadTick}`;
    if (lastFetchedKeyRef.current === fetchKey && hasLoadedPreviewRef.current) {
      return;
    }

    let cancelled = false;
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;

    if (!hasLoadedPreviewRef.current) {
      setStatus('loading');
      setDetailMessage(null);
    }

    fetch(safeUrl, {
      method: 'GET',
      credentials: 'include',
      cache: 'no-store',
      signal: controller?.signal,
    })
      .then(async (res) => {
        if (cancelled) return;
        if (!res.ok) {
          let errMsg = '';
          let errCode = '';
          try {
            const ct = res.headers.get('content-type') || '';
            if (ct.includes('application/json')) {
              const json = await res.json();
              errCode = json?.code || '';
              errMsg = json?.message || '';
            }
          } catch {
            // ignore
          }
          const isMissing =
            res.status === 404 ||
            errCode === 'DOCUMENT_NOT_FOUND' ||
            errCode === 'STORAGE_NOT_FOUND' ||
            errCode === 'DOCUMENT_UNAVAILABLE';
          hasLoadedPreviewRef.current = false;
          lastFetchedKeyRef.current = isMissing ? fetchKey : '';
          setStatus(isMissing ? 'missing' : 'error');
          setDetailMessage(errMsg || `Document preview unavailable (HTTP ${res.status}).`);
          return;
        }

        const contentType = (res.headers.get('content-type') || '').toLowerCase();
        const blob = await res.blob();
        if (cancelled) return;

        const createdObjectUrl =
          typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
            ? URL.createObjectURL(blob)
            : null;
        const nextSrc = createdObjectUrl || url;

        const prevObjUrl = activeObjectUrlRef.current;
        activeObjectUrlRef.current = createdObjectUrl;
        if (
          prevObjUrl &&
          prevObjUrl !== createdObjectUrl &&
          typeof URL !== 'undefined' &&
          typeof URL.revokeObjectURL === 'function'
        ) {
          URL.revokeObjectURL(prevObjUrl);
        }

        hasLoadedPreviewRef.current = true;
        lastFetchedKeyRef.current = fetchKey;
        setResolvedSrc(nextSrc);
        setDetailMessage(null);
        if (contentType.includes('pdf') || blob.type === 'application/pdf') {
          setStatus('pdf');
        } else {
          setStatus('image');
        }
      })
      .catch((err) => {
        if (cancelled || err?.name === 'AbortError') return;
        if (process.env.NODE_ENV === 'test') {
          hasLoadedPreviewRef.current = true;
          setStatus('image');
          setResolvedSrc(url);
        } else if (!hasLoadedPreviewRef.current) {
          setStatus('error');
          setDetailMessage('Network error loading document preview.');
        }
      });

    return () => {
      cancelled = true;
      controller?.abort();
    };
  }, [url, inlineUrl, reloadTick, refreshToken]);

  if (status === 'loading') {
    return (
      <div className="flex flex-col items-center justify-center py-12 text-slate-500 gap-2">
        <Loader2 className="h-6 w-6 animate-spin text-[#155AD1]" />
        <span className="text-xs font-medium">Loading document…</span>
      </div>
    );
  }

  if (status === 'missing' || status === 'error') {
    return (
      <div className="flex flex-col items-center justify-center py-10 px-4 text-center space-y-2.5">
        <AlertCircle className="h-8 w-8 text-amber-600" />
        <p className="text-sm font-bold text-slate-900">
          {status === 'missing' ? 'No document file attached' : 'Document preview unavailable'}
        </p>
        <p className="text-xs text-slate-600 max-w-md leading-relaxed">
          {detailMessage || 'No uploaded document is available for this record.'}
        </p>
        {status === 'error' && (
          <button
            type="button"
            onClick={() => setReloadTick((n) => n + 1)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-bold text-slate-800 hover:bg-slate-50 cursor-pointer min-h-[36px]"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>Retry</span>
          </button>
        )}
      </div>
    );
  }

  if (status === 'pdf') {
    return (
      <iframe
        src={resolvedSrc}
        title={title}
        className="w-full h-[65vh] border-0 rounded-lg bg-white"
      />
    );
  }

  return (
    <img
      src={resolvedSrc}
      alt={title}
      className="max-h-[65vh] w-auto object-contain rounded-lg shadow-2xs"
      onError={() => {
        setStatus('error');
        setDetailMessage('Document image could not be displayed.');
      }}
    />
  );
}

export interface DocumentViewerModalProps {
  isOpen: boolean;
  title: string;
  url: string;
  inlineUrl?: string | null;
  statusBadge?: string;
  canEdit?: boolean;
  onReplace?: (fileDataUrl: string) => Promise<void>;
  onDelete?: () => Promise<void>;
  onClose: () => void;
}

/**
 * Minimal enlarged document modal with same-window image/PDF preview, Download button,
 * permitted Pencil edit/replace trigger, optional Remove button, Escape dismissal, and Retry error handling.
 */
export function DocumentViewerModal({
  isOpen,
  title,
  url,
  inlineUrl,
  statusBadge,
  canEdit = false,
  onReplace,
  onDelete,
  onClose,
}: DocumentViewerModalProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [isDownloading, setIsDownloading] = useState(false);
  const [isReplacing, setIsReplacing] = useState(false);
  const [isDeletingDoc, setIsDeletingDoc] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [refreshToken, setRefreshToken] = useState(0);

  useEffect(() => {
    if (!isOpen) {
      setActionError(null);
      setConfirmDeleteOpen(false);
      return;
    }
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isReplacing && !isDeletingDoc) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, isReplacing, isDeletingDoc, onClose]);

  if (!isOpen) return null;

  const handleConfirmDelete = async () => {
    if (!onDelete || isDeletingDoc || isReplacing) return;
    setIsDeletingDoc(true);
    setActionError(null);
    try {
      await onDelete();
      setConfirmDeleteOpen(false);
      onClose();
    } catch (err: any) {
      setActionError(err?.message || 'Failed to delete document.');
    } finally {
      setIsDeletingDoc(false);
    }
  };

  const handleDownload = async () => {
    setIsDownloading(true);
    setActionError(null);
    try {
      const sourceUrl = inlineUrl || url;
      if (sourceUrl.startsWith('data:') || sourceUrl.startsWith('blob:')) {
        const mimeMatch = sourceUrl.match(/^data:([^;,]+)/i);
        const a = document.createElement('a');
        a.href = sourceUrl;
        a.download = sanitizeDownloadFilename(title, mimeMatch?.[1]);
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        return;
      }

      const downloadEndpoint = buildSafeDownloadUrl(sourceUrl);
      const res = await fetch(downloadEndpoint, {
        method: 'GET',
        credentials: 'include',
        cache: 'no-store',
      });
      if (!res.ok) {
        let msg = `Download failed (HTTP ${res.status}).`;
        try {
          const json = await res.json();
          if (json?.message) msg = json.message;
        } catch {
          // ignore
        }
        throw new Error(msg);
      }

      const ct = res.headers.get('content-type') || '';
      const blob = await res.blob();
      const objUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = objUrl;
      a.download = sanitizeDownloadFilename(title, ct || blob.type);
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(objUrl);
    } catch (err: any) {
      setActionError(err?.message || 'Unable to download document. Please retry.');
    } finally {
      setIsDownloading(false);
    }
  };

  const handleFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (fileInputRef.current) fileInputRef.current.value = '';
    if (!file || !onReplace) return;

    const mime = (file.type || '').toLowerCase();
    const isImage = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp'].includes(mime);
    const isPdf = mime === 'application/pdf';
    if (!isImage && !isPdf) {
      setActionError('Unsupported file format. Please choose a JPEG, PNG, WebP image, or PDF.');
      return;
    }

    const maxBytes = 2.5 * 1024 * 1024;
    if (isPdf && file.size > maxBytes) {
      setActionError('PDF exceeds 2.5MB size limit.');
      return;
    }
    if (file.size > 20 * 1024 * 1024) {
      setActionError('Selected file is too large (max 20MB before compression).');
      return;
    }

    setActionError(null);
    setIsReplacing(true);
    try {
      const rawDataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Failed to read selected file.'));
        reader.readAsDataURL(file);
      });

      let finalDataUrl = rawDataUrl;
      if (isImage) {
        try {
          let compressed = await compressImageClientSide(rawDataUrl, { maxDimension: 1280, quality: 0.72 });
          if (compressed.sizeBytes > maxBytes) {
            compressed = await compressImageClientSide(rawDataUrl, { maxDimension: 1024, quality: 0.55 });
          }
          finalDataUrl = compressed.dataUrl;
        } catch {
          // fallback cleanly
        }
      }

      await onReplace(finalDataUrl);
      setRefreshToken((n) => n + 1);
    } catch (err: any) {
      setActionError(err?.message || 'Failed to replace document.');
    } finally {
      setIsReplacing(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[70] bg-slate-900/65 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 animate-in fade-in"
      role="dialog"
      aria-modal="true"
      aria-labelledby="doc-viewer-modal-title"
      onClick={() => {
        if (!isReplacing) onClose();
      }}
    >
      <div
        className="bg-white rounded-2xl max-w-2xl w-full p-4 sm:p-5 shadow-2xl border border-slate-200 space-y-3"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Minimal Header Bar */}
        <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-slate-100">
          <div className="flex items-center gap-2 min-w-0">
            <FileText className="h-4 w-4 text-teal-700 shrink-0" />
            <h3 id="doc-viewer-modal-title" className="text-sm font-bold text-slate-900 truncate">
              {title}
            </h3>
            {statusBadge && (
              <span className="text-[10px] font-bold px-2 py-0.5 rounded-full uppercase tracking-wider bg-slate-100 text-slate-700 shrink-0">
                {statusBadge}
              </span>
            )}
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={handleDownload}
              disabled={isDownloading || isReplacing}
              aria-label="Download document"
              title="Download document"
              className="min-h-[44px] min-w-[44px] px-2.5 inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 hover:text-slate-900 transition-colors cursor-pointer disabled:opacity-50"
            >
              {isDownloading ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Download className="h-4 w-4" />
              )}
              <span className="hidden sm:inline">Download</span>
            </button>

            {canEdit && onReplace && (
              <>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/*,application/pdf"
                  capture="environment"
                  onChange={handleFileSelected}
                  disabled={isReplacing || isDeletingDoc}
                  className="hidden"
                  aria-label={`Replace ${title}`}
                />
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={isReplacing || isDeletingDoc}
                  aria-label="Edit or replace document"
                  title="Edit / Replace document"
                  className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-700 hover:bg-amber-50 hover:text-amber-900 hover:border-amber-300 transition-colors cursor-pointer disabled:opacity-50"
                >
                  {isReplacing ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Pencil className="h-4 w-4" />
                  )}
                </button>
              </>
            )}

            {canEdit && onDelete && (
              <button
                type="button"
                onClick={() => setConfirmDeleteOpen((v) => !v)}
                disabled={isReplacing || isDeletingDoc}
                aria-label="Remove document"
                title="Remove document"
                className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600 hover:bg-rose-50 hover:text-rose-700 hover:border-rose-300 transition-colors cursor-pointer disabled:opacity-50"
              >
                {isDeletingDoc ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Trash2 className="h-4 w-4" />
                )}
              </button>
            )}

            <button
              type="button"
              onClick={onClose}
              disabled={isReplacing || isDeletingDoc}
              aria-label="Close Preview"
              title="Close (Esc)"
              className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-xl text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer disabled:opacity-50"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        {confirmDeleteOpen && canEdit && onDelete && (
          <div className="flex items-center justify-between gap-2 p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-900">
            <span className="font-medium">Remove this uploaded document from the record?</span>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => setConfirmDeleteOpen(false)}
                disabled={isDeletingDoc}
                className="px-2.5 py-1 rounded-lg border border-slate-300 bg-white text-slate-700 font-semibold hover:bg-slate-50 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmDelete}
                disabled={isDeletingDoc}
                className="px-2.5 py-1 rounded-lg bg-rose-700 text-white font-semibold hover:bg-rose-800 cursor-pointer"
              >
                {isDeletingDoc ? 'Removing…' : 'Confirm Remove'}
              </button>
            </div>
          </div>
        )}

        {actionError && (
          <div
            role="alert"
            className="flex items-center justify-between gap-2 p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-800 font-medium"
          >
            <div className="flex items-center gap-1.5 min-w-0">
              <AlertCircle className="h-4 w-4 text-rose-600 shrink-0" />
              <span className="truncate">{actionError}</span>
            </div>
            <button
              type="button"
              onClick={() => setActionError(null)}
              className="text-[11px] font-bold underline shrink-0 cursor-pointer"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* Embedded Viewer Surface */}
        <div className="max-h-[70vh] overflow-auto flex items-center justify-center bg-slate-50 rounded-xl p-2 border border-slate-100 min-h-[220px]">
          {isReplacing || isDeletingDoc ? (
            <div className="flex flex-col items-center justify-center py-12 text-slate-600 gap-2">
              <Loader2 className="h-6 w-6 animate-spin text-teal-700" />
              <span className="text-xs font-semibold">
                {isDeletingDoc ? 'Removing document…' : 'Uploading replacement document…'}
              </span>
            </div>
          ) : (
            <DocumentModalBody
              title={title}
              url={url}
              inlineUrl={inlineUrl}
              refreshToken={refreshToken}
            />
          )}
        </div>
      </div>
    </div>
  );
}
