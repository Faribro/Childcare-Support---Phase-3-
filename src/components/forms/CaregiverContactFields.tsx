'use client';

import React from 'react';

export interface CaregiverContactFieldsProps {
  contactNumber: string;
  noPhoneAvailable?: boolean;
  alternateContactNumber?: string;
  onChange: (updates: {
    contactNumber?: string;
    noPhoneAvailable?: boolean;
    alternateContactNumber?: string;
  }) => void;
  error?: string;
  highlightClass?: string;
  wrapperId?: string;
  /** Render Alternate Contact Number & No Phone checkbox below primary number (default true) */
  showNoPhoneAndAlternate?: boolean;
}

/**
 * Shared Caregiver Contact Number block rendered in Section 1 (Consent & Caregiver)
 * directly after Relationship to Child. Preserves canonical DOM IDs
 * (`#demographics-contactNumber`, `#demographics-contactNumber-input`, `#addr-alt-phone`)
 * and stored field keys without altering any backend payload or Sheet mapping.
 */
export function CaregiverContactFields({
  contactNumber,
  noPhoneAvailable = false,
  alternateContactNumber = '',
  onChange,
  error,
  highlightClass = '',
  wrapperId = 'q-caregiver-contact',
  showNoPhoneAndAlternate = true,
}: CaregiverContactFieldsProps) {
  return (
    <div
      id={wrapperId}
      className={`sm:col-span-2 flex flex-col space-y-2 ${highlightClass}`.trim()}
    >
      <div className="space-y-1.5" id="demographics-contactNumber">
        <label
          htmlFor="demographics-contactNumber-input"
          className="text-[10.5px] font-black uppercase tracking-[0.16em] text-slate-500 block"
        >
          Caregiver Contact Number <span className="text-rose-500 ml-0.5">*</span>
        </label>
        <div className="relative">
          <span className="absolute left-3 top-3 text-xs font-bold text-slate-400">+91</span>
          <input
            id="demographics-contactNumber-input"
            type="tel"
            inputMode="numeric"
            maxLength={10}
            disabled={Boolean(noPhoneAvailable)}
            value={contactNumber}
            onChange={(e) => {
              const val = e.target.value.replace(/\D/g, '').slice(0, 10);
              onChange({ contactNumber: val });
            }}
            placeholder={noPhoneAvailable ? 'No phone available' : 'e.g. 9822055667 (10 digits)'}
            className={`w-full h-11 pl-11 pr-3 text-sm font-mono text-slate-900 bg-white border rounded-xl transition-all shadow-2xs focus:outline-none ${
              noPhoneAvailable
                ? 'bg-slate-100 border-slate-200 text-slate-400 cursor-not-allowed'
                : error
                ? 'border-rose-400 focus:ring-2 focus:ring-rose-200'
                : 'border-black focus:border-purple-600 focus:ring-2 focus:ring-purple-400/40'
            }`}
          />
        </div>

        {showNoPhoneAndAlternate && (
          <>
            <div className="flex items-center justify-between pt-1">
              <label className="flex items-center gap-2 cursor-pointer select-none text-xs text-slate-600">
                <input
                  id="demographics-noPhoneAvailable"
                  type="checkbox"
                  checked={Boolean(noPhoneAvailable)}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    onChange({
                      noPhoneAvailable: checked,
                      contactNumber: checked ? '' : contactNumber,
                    });
                  }}
                  className="w-4 h-4 text-purple-600 border-slate-300 rounded focus:ring-purple-500"
                />
                <span>No phone available</span>
              </label>
            </div>

            <div className="pt-1">
              <label
                htmlFor="addr-alt-phone"
                className="text-[10.5px] font-medium text-slate-500 block mb-1"
              >
                Alternate Contact Number{' '}
                <span className="text-slate-400">(Neighbour / Relative)</span>
              </label>
              <div className="relative">
                <span className="absolute left-3 top-2.5 text-xs font-bold text-slate-400">+91</span>
                <input
                  id="addr-alt-phone"
                  type="tel"
                  inputMode="numeric"
                  maxLength={10}
                  value={alternateContactNumber || ''}
                  onChange={(e) => {
                    const val = e.target.value.replace(/\D/g, '').slice(0, 10);
                    onChange({ alternateContactNumber: val });
                  }}
                  placeholder="Optional 10-digit number"
                  className="w-full h-9 pl-11 pr-3 text-xs font-mono text-slate-900 bg-white border border-slate-300 rounded-lg focus:border-purple-600 focus:ring-1 focus:ring-purple-200 focus:outline-none"
                />
              </div>
            </div>
          </>
        )}

        {error && !noPhoneAvailable && (
          <p role="alert" className="text-xs font-semibold text-rose-600">
            {error}
          </p>
        )}
      </div>
    </div>
  );
}
