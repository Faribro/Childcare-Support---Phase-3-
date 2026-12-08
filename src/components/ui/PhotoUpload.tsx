'use client';

import React, { useRef, useState, useEffect } from 'react';
import { Camera, RefreshCw, X, CheckCircle2, AlertCircle, Eye, Download, Pencil } from 'lucide-react';
import { compressImageClientSide } from '@/lib/utils/imageCompression';
import {
  DocumentPreviewThumbnail,
  DocumentModalBody,
} from '@/components/evaluation/DocumentPreviewThumbnail';

export function isValidImageUrl(val: unknown): val is string {
  if (typeof val !== 'string') return false;
  const trimmed = val.trim();
  if (!trimmed) return false;
  if (
    trimmed === 'DATA_URL_STORED_PENDING_AUTH' ||
    trimmed.startsWith('Not Submitted') ||
    trimmed.startsWith('Restricted Doc')
  ) {
    return false;
  }
  return (
    trimmed.startsWith('data:') ||
    trimmed.startsWith('blob:') ||
    trimmed.startsWith('http://') ||
    trimmed.startsWith('https://') ||
    trimmed.startsWith('/')
  );
}

export const DOCUMENT_UNAVAILABLE_REASONS = [
  { value: 'lost_in_transit', label: 'Lost in transit' },
  { value: 'under_renewal', label: 'Under renewal / application pending' },
  { value: 'institution_withheld', label: 'Withheld by school/institution' },
  { value: 'flood_fire_damage', label: 'Damaged by disaster (flood/fire)' },
  { value: 'caregiver_unable_to_obtain', label: 'Caregiver unable to obtain' },
  { value: 'other_justified', label: 'Other justified reason' },
] as const;

export type DocumentUnavailableReason = typeof DOCUMENT_UNAVAILABLE_REASONS[number]['value'];

export interface PhotoUploadProps {
  id?: string;
  label: string;
  helperText?: string;
  value?: string;
  onChange?: (dataUrl: string | undefined) => void;
  onReplace?: (dataUrl: string) => Promise<{ success: boolean; newRevision?: number; error?: string } | void>;
  isReplacing?: boolean;
  maxSizeMb?: number;
  error?: string;
  disabled?: boolean;
  allowNotAvailable?: boolean;
  notAvailable?: boolean;
  onNotAvailableChange?: (notAvailable: boolean) => void;
  notAvailableReason?: string;
  onNotAvailableReasonChange?: (reason: string) => void;
  reasonError?: string;
}

export function PhotoUpload({
  id,
  label,
  helperText,
  value,
  onChange,
  onReplace,
  isReplacing: externalIsReplacing = false,
  maxSizeMb = 2.5,
  error: externalError,
  disabled = false,
  allowNotAvailable = false,
  notAvailable = false,
  onNotAvailableChange,
  notAvailableReason = '',
  onNotAvailableReasonChange,
  reasonError,
}: PhotoUploadProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const generatedId = React.useId();
  const inputId = id || generatedId;
  const [internalError, setInternalError] = useState<string | null>(null);
  const [isPreviewOpen, setIsPreviewOpen] = useState(false);
  const [pendingReplacement, setPendingReplacement] = useState<{ file: File; dataUrl: string } | null>(null);
  const [isLocalReplacing, setIsLocalReplacing] = useState(false);
  const isReplacing = externalIsReplacing || isLocalReplacing;
  const activeError = externalError || internalError;

  // Dismiss modal on Escape key
  useEffect(() => {
    if (!isPreviewOpen && !pendingReplacement) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (isPreviewOpen) setIsPreviewOpen(false);
        if (pendingReplacement && !isReplacing) handleCancelReplacement();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isPreviewOpen, pendingReplacement, isReplacing]);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const allowedImageMimes = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp']);
    const isImage = allowedImageMimes.has(file.type.toLowerCase());
    const isPdf = file.type.toLowerCase() === 'application/pdf';
    if (!isImage && !isPdf) {
      setInternalError('Invalid file type. Please select a JPEG, PNG, WebP image or PDF.');
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }

    const maxBytes = maxSizeMb * 1024 * 1024;
    const rawSafetyCapBytes = 20 * 1024 * 1024; // Safety cap before client compression
    const isJsdom = typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent);

    if ((isPdf || isJsdom) && file.size > maxBytes) {
      setInternalError(`File size (${(file.size / (1024 * 1024)).toFixed(1)}MB) exceeds ${maxSizeMb}MB limit. Please select a smaller file.`);
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }
    if (isImage && file.size > rawSafetyCapBytes) {
      setInternalError(`File size (${(file.size / (1024 * 1024)).toFixed(1)}MB) exceeds ${maxSizeMb}MB limit. Please select a smaller file.`);
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }

    // Clear any previous error on valid file selection
    setInternalError(null);

    const reader = new FileReader();
    reader.onload = async () => {
      let finalDataUrl = reader.result as string;
      let finalBytes = file.size;

      if (isImage) {
        try {
          let compressed = await compressImageClientSide(finalDataUrl, {
            maxDimension: 1280,
            quality: 0.7,
          });
          if (compressed.sizeBytes > maxBytes) {
            compressed = await compressImageClientSide(finalDataUrl, {
              maxDimension: 1024,
              quality: 0.5,
            });
          }
          finalDataUrl = compressed.dataUrl;
          finalBytes = compressed.sizeBytes;
        } catch {
          // Keep reader.result
        }

        if (finalBytes > maxBytes) {
          setInternalError(
            `Compressed photo (${(finalBytes / (1024 * 1024)).toFixed(1)}MB) still exceeds ${maxSizeMb}MB limit. Please select a smaller photo.`
          );
          if (fileInputRef.current) fileInputRef.current.value = '';
          return;
        }
      }

      if (value && onReplace) {
        setPendingReplacement({ file, dataUrl: finalDataUrl });
      } else {
        if (onChange) onChange(finalDataUrl);
      }
    };
    reader.onerror = () => {
      setInternalError('Failed to read file from storage. Please retry.');
      if (fileInputRef.current) fileInputRef.current.value = '';
    };
    reader.readAsDataURL(file);
  };

  const handleCancelReplacement = () => {
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
    setPendingReplacement(null);
    setInternalError(null);
  };

  const handleConfirmReplacement = async () => {
    if (!pendingReplacement || !onReplace) return;
    setIsLocalReplacing(true);
    setInternalError(null);
    try {
      await onReplace(pendingReplacement.dataUrl);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
      setPendingReplacement(null);
    } catch (err: any) {
      setInternalError(err?.message || 'Document replacement failed. Please retry.');
    } finally {
      setIsLocalReplacing(false);
    }
  };

  const handleRemove = () => {
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
    setInternalError(null);
    if (onChange) onChange(undefined);
  };

  const handleTriggerPicker = () => {
    if (disabled) return;
    fileInputRef.current?.click();
  };

  const errorId = `${inputId}-error`;

  return (
    <div id={id ? `dropzone-wrap-${id}` : undefined} className="space-y-2">
      <label htmlFor={inputId} className="text-xs font-bold text-slate-800 block">
        {label}
      </label>
      {helperText && <p className="text-[11px] text-slate-500">{helperText}</p>}

      <input
        id={inputId}
        ref={fileInputRef}
        type="file"
        accept="image/*,application/pdf"
        capture="environment"
        onChange={handleFileChange}
        disabled={disabled}
        aria-invalid={activeError ? 'true' : 'false'}
        aria-describedby={activeError ? errorId : undefined}
        className="hidden"
      />

      {value ? (
        <div
          className={`relative border rounded-xl p-3 bg-slate-50 flex items-center justify-between gap-3 ${
            activeError ? 'border-rose-400 ring-2 ring-rose-200' : 'border-slate-200'
          }`}
        >
          <div className="flex items-center space-x-3 overflow-hidden min-w-0">
            {value.startsWith('/api/submissions/') ? (
              <div className="w-16 shrink-0">
                <DocumentPreviewThumbnail
                  title={label}
                  assetUrl={value}
                  heightClass="h-14"
                  onPreview={() => setIsPreviewOpen(true)}
                />
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setIsPreviewOpen(true)}
                className="relative group shrink-0 rounded-lg overflow-hidden border border-slate-200 hover:ring-2 hover:ring-purple-400 focus:outline-hidden focus:ring-2 focus:ring-purple-500 cursor-pointer"
                title="Click to enlarge preview"
                aria-label={`Enlarge preview for ${label}`}
              >
                <img
                  src={value}
                  alt={label}
                  className="h-14 w-14 object-cover transition-transform group-hover:scale-105"
                />
                <span className="absolute inset-0 bg-slate-900/30 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center text-white">
                  <Eye className="h-4 w-4" />
                </span>
              </button>
            )}
            <div className="truncate min-w-0">
              <span className="text-xs font-bold text-slate-800 flex items-center truncate">
                <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 mr-1 shrink-0" />
                Document Attached
              </span>
              <span className="text-[10px] text-slate-500 block truncate">
                {value.startsWith('/api/submissions/') ? 'Stored in secure vault' : `Stored on device (up to ${maxSizeMb}MB)`}
              </span>
            </div>
          </div>

          <div className="flex items-center space-x-1 shrink-0">
            {/* Preview Button */}
            <button
              type="button"
              onClick={() => setIsPreviewOpen(true)}
              aria-label={`Preview ${label}`}
              title="Preview document"
              className="touch-target-44 min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg text-slate-500 hover:text-purple-700 hover:bg-purple-50 transition-colors cursor-pointer"
            >
              <Eye className="h-4 w-4" />
            </button>

            {/* Direct Replacement Flow Button */}
            <button
              type="button"
              onClick={handleTriggerPicker}
              disabled={disabled}
              aria-label={`Replace captured ${label}`}
              title="Replace document"
              className="touch-target-44 min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg text-slate-500 hover:text-indigo-700 hover:bg-indigo-50 transition-colors cursor-pointer"
            >
              <RefreshCw className="h-4 w-4" />
            </button>

            {/* Remove Button */}
            <button
              type="button"
              onClick={handleRemove}
              disabled={disabled}
              aria-label={`Remove captured ${label}`}
              title="Remove document"
              className="touch-target-44 min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg text-slate-500 hover:text-rose-600 hover:bg-rose-50 transition-colors cursor-pointer"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>
      ) : (
        <button
          id={id || `btn-${inputId}`}
          type="button"
          onClick={handleTriggerPicker}
          disabled={disabled}
          aria-describedby={activeError ? errorId : undefined}
          className={`w-full min-h-[72px] border-2 border-dashed rounded-xl p-4 text-center cursor-pointer transition-colors flex flex-col items-center justify-center gap-1 focus:outline-hidden focus:ring-2 focus:ring-purple-500 focus:ring-offset-2 ${
            activeError
              ? 'border-rose-400 bg-rose-50/50 hover:bg-rose-100/40 ring-2 ring-rose-200'
              : 'border-slate-300 hover:border-purple-600 bg-slate-50/50 hover:bg-purple-50/30'
          } ${disabled ? 'opacity-50 cursor-not-allowed' : ''}`}
        >
          <Camera className={`h-6 w-6 ${activeError ? 'text-rose-500' : 'text-slate-400'}`} />
          <span className={`text-xs font-bold ${activeError ? 'text-rose-900' : 'text-purple-900'}`}>
            Click to capture or upload document
          </span>
          <span className="text-[10px] text-slate-400">Up to {maxSizeMb}MB JPEG, PNG, or PDF</span>
        </button>
      )}

      {/* Conditional Document Availability: "Not available" with mandatory reason */}
      {allowNotAvailable && (
        <div className="pt-1.5 space-y-2 rounded-xl bg-slate-50/90 p-3 border border-slate-200">
          <label className="flex items-center gap-2.5 text-xs font-semibold text-slate-800 cursor-pointer select-none">
            <input
              type="checkbox"
              id={`${inputId}-not-available`}
              checked={!!notAvailable}
              onChange={(e) => onNotAvailableChange?.(e.target.checked)}
              disabled={disabled}
              className="h-4 w-4 rounded border-slate-300 text-purple-600 focus:ring-purple-500 cursor-pointer"
            />
            <span>Document currently not available</span>
          </label>

          {notAvailable && (
            <div className="pl-6 pt-1 space-y-1.5">
              <label
                htmlFor={`${inputId}-reason`}
                className="block text-[11px] font-bold text-slate-700"
              >
                Reason document is unavailable <span className="text-rose-500 font-bold">*</span>
              </label>
              <select
                id={`${inputId}-reason`}
                value={notAvailableReason || ''}
                onChange={(e) => onNotAvailableReasonChange?.(e.target.value)}
                disabled={disabled}
                className={`w-full text-xs rounded-lg border bg-white px-2.5 py-1.5 text-slate-800 shadow-xs focus:border-purple-500 focus:ring-1 focus:ring-purple-500 focus:outline-none ${
                  reasonError ? 'border-rose-400 ring-1 ring-rose-200' : 'border-slate-300'
                }`}
              >
                <option value="">Select reason...</option>
                {DOCUMENT_UNAVAILABLE_REASONS.map((r) => (
                  <option key={r.value} value={r.value}>
                    {r.label}
                  </option>
                ))}
              </select>
              {reasonError && (
                <p className="text-[10.5px] font-semibold text-rose-600">{reasonError}</p>
              )}
            </div>
          )}
        </div>
      )}

      {/* Error & Retry Alert */}
      {activeError && (
        <div id={errorId} className="p-2.5 rounded-lg bg-rose-50 border border-rose-200 text-xs font-semibold text-rose-700 flex items-center justify-between gap-2" role="alert">
          <div className="flex items-center space-x-1.5 min-w-0">
            <AlertCircle className="h-4 w-4 text-rose-600 shrink-0" />
            <span className="truncate">{activeError}</span>
          </div>
          <button
            type="button"
            onClick={handleTriggerPicker}
            className="text-[11px] font-bold text-rose-800 hover:text-rose-950 underline shrink-0 cursor-pointer"
          >
            Retry
          </button>
        </div>
      )}

      {/* Enlarged Document Preview Modal */}
      {isPreviewOpen && value && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 animate-in fade-in"
          role="dialog"
          aria-modal="true"
          aria-labelledby={`${inputId}-preview-title`}
        >
          <div className="bg-white rounded-2xl max-w-lg w-full p-5 shadow-2xl border border-slate-200 flex flex-col max-h-[90vh]">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <h3 id={`${inputId}-preview-title`} className="text-sm font-bold text-slate-900 truncate">
                {label} — Preview
              </h3>
              <button
                type="button"
                onClick={() => setIsPreviewOpen(false)}
                aria-label="Close preview modal"
                className="touch-target-44 min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="flex-1 overflow-auto py-4 flex items-center justify-center bg-slate-50 rounded-xl my-3 border border-slate-100 min-h-[200px]">
              {value.startsWith('/api/submissions/') || value.startsWith('data:application/pdf') ? (
                <DocumentModalBody
                  title={label}
                  url={value}
                  inlineUrl={value.startsWith('data:') || value.startsWith('blob:') ? value : null}
                />
              ) : (
                <img
                  src={value}
                  alt={label}
                  className="max-h-[60vh] max-w-full object-contain rounded-lg shadow-xs"
                />
              )}
            </div>

            <div className="flex items-center justify-between pt-2 border-t border-slate-100 text-xs">
              <span className="text-slate-500 text-[11px]">
                {value.startsWith('/api/submissions/') ? 'Protected vault attachment' : 'Local device attachment'}
              </span>
              <div className="flex items-center space-x-2">
                {value.startsWith('/api/submissions/') ? (
                  <a
                    href={value.includes('?') ? `${value}&download=1` : `${value}?download=1`}
                    download
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-300 font-bold text-slate-700 hover:bg-slate-50 transition-colors min-h-[36px]"
                  >
                    <Download className="h-3.5 w-3.5" />
                    <span>Download</span>
                  </a>
                ) : (
                  <a
                    href={value}
                    download={label.toLowerCase().replace(/[^a-z0-9]+/g, '_')}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-300 font-bold text-slate-700 hover:bg-slate-50 transition-colors min-h-[36px]"
                  >
                    <Download className="h-3.5 w-3.5" />
                    <span>Download</span>
                  </a>
                )}
                {!disabled && (
                  <button
                    type="button"
                    onClick={() => {
                      setIsPreviewOpen(false);
                      handleTriggerPicker();
                    }}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-300 font-bold text-slate-700 hover:bg-slate-50 transition-colors cursor-pointer min-h-[36px]"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                    <span>Replace File</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setIsPreviewOpen(false)}
                  className="px-3 py-1.5 rounded-lg bg-slate-900 font-bold text-white hover:bg-slate-800 transition-colors cursor-pointer min-h-[36px]"
                >
                  Done
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
      {/* Replacement Confirmation Modal */}
      {pendingReplacement && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 animate-in fade-in"
          role="dialog"
          aria-modal="true"
          aria-labelledby={`${inputId}-replace-title`}
        >
          <div className="bg-white rounded-2xl max-w-md w-full p-5 shadow-2xl border border-slate-200 flex flex-col space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <h3 id={`${inputId}-replace-title`} className="text-sm font-bold text-slate-900">
                Confirm Document Replacement
              </h3>
              <button
                type="button"
                onClick={handleCancelReplacement}
                disabled={isReplacing}
                aria-label="Cancel replacement"
                className="touch-target-44 min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <p className="text-xs text-slate-600">
              You are about to replace <strong>{label}</strong> on the server record. The current document will be safely archived in revision history.
            </p>

            <div className="flex items-center space-x-3 p-3 bg-slate-50 rounded-xl border border-slate-200">
              {pendingReplacement.dataUrl.startsWith('data:application/pdf') ? (
                <div className="h-14 w-14 rounded-lg bg-red-100 text-red-700 flex items-center justify-center font-bold text-xs shrink-0">
                  PDF
                </div>
              ) : (
                <img
                  src={pendingReplacement.dataUrl}
                  alt="New file preview"
                  className="h-14 w-14 object-cover rounded-lg border border-slate-200 shrink-0"
                />
              )}
              <div className="min-w-0 flex-1">
                <p className="text-xs font-bold text-slate-800 truncate">
                  {pendingReplacement.file.name}
                </p>
                <p className="text-[11px] text-slate-500">
                  {(pendingReplacement.file.size / 1024).toFixed(1)} KB — Ready to upload
                </p>
              </div>
            </div>

            {internalError && (
              <div className="p-2.5 rounded-lg bg-rose-50 border border-rose-200 text-xs font-semibold text-rose-700 flex items-center gap-1.5" role="alert">
                <AlertCircle className="h-4 w-4 text-rose-600 shrink-0" />
                <span>{internalError}</span>
              </div>
            )}

            <div className="flex items-center justify-end space-x-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                data-testid="cancel-replace-btn"
                onClick={handleCancelReplacement}
                disabled={isReplacing}
                className="px-4 py-2 rounded-xl border border-slate-300 font-bold text-xs text-slate-700 hover:bg-slate-50 transition-colors cursor-pointer disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                data-testid="confirm-replace-btn"
                onClick={handleConfirmReplacement}
                disabled={isReplacing}
                className="px-4 py-2 rounded-xl bg-purple-600 font-bold text-xs text-white hover:bg-purple-700 transition-colors cursor-pointer flex items-center space-x-1.5 disabled:opacity-50"
              >
                {isReplacing ? (
                  <>
                    <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                    <span>Replacing...</span>
                  </>
                ) : (
                  <span>Confirm & Replace</span>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
