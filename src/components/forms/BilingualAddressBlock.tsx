'use client';

import React, { useState, useRef, useEffect } from 'react';
import { INDIAN_STATES_AND_UTS } from '@/lib/constants/indianStates';
import { getDistrictsForState, validatePinCodeMatch } from '@/lib/constants/indianDistricts';
import { lookupPincodeAsync, preloadPincodeDirectory } from '@/lib/constants/pincodeDirectory';
import { LocationFetchButton, type LocationResult } from '@/components/ui/LocationFetchButton';
import { canonicalizeStateName } from '@/lib/constants/stateNormalization';
import { Building2, AlertCircle } from 'lucide-react';

export interface AddressFormData {
  residenceType: 'Owned' | 'Rented' | 'Others' | '';
  doorAndColony: string;
  street: string;
  villageCity: string;
  talukMandalBlock: string;
  landmark: string;
  state: string;
  district: string;
  pinCode: string;
  contactNumber?: string;
  noPhoneAvailable?: boolean;
  alternateContactNumber?: string;
}

interface BilingualAddressBlockProps {
  data: AddressFormData;
  onChange: (updates: Partial<AddressFormData>) => void;
  errors?: Record<string, string | undefined>;
  /** When set (e.g. worker's assigned state), State / UT is pre-filled and locked against manual, GPS, or PIN edits. */
  lockedState?: string;
}

export function BilingualAddressBlock({
  data,
  onChange,
  errors = {},
  lockedState,
}: BilingualAddressBlockProps) {
  const [autoFilledFields, setAutoFilledFields] = useState<Set<string>>(new Set());
  const [pinCodeWarning, setPinCodeWarning] = useState<string | null>(null);
  const canonicalLockedState = lockedState ? (canonicalizeStateName(lockedState) || lockedState) : '';
  const effectiveState = canonicalLockedState || data.state;
  const latestPinRef = useRef<string>(data.pinCode || '');
  const latestDataRef = useRef<AddressFormData>(data);
  latestDataRef.current = data;

  useEffect(() => {
    preloadPincodeDirectory();
  }, []);

  // Available districts for the currently selected state
  const rawAvailableDistricts = effectiveState ? getDistrictsForState(effectiveState) : [];
  const availableDistricts =
    data.district && rawAvailableDistricts.length > 0 && !rawAvailableDistricts.includes(data.district)
      ? [data.district, ...rawAvailableDistricts]
      : rawAvailableDistricts;

  // ── 5. Progressive Hydration: Fill pincode/state/district first, then street/village ──
  const handleProgressiveFill = (partial: Partial<LocationResult>, stage: 'postal' | 'full') => {
    const newlyFilled = new Set<string>();
    const updates: Partial<AddressFormData> = {};

    if (stage === 'postal') {
      const partialCanonicalState = partial.state ? (canonicalizeStateName(partial.state) || partial.state) : '';
      const canFillLockedStateDistrict =
        !canonicalLockedState || !partialCanonicalState || partialCanonicalState === canonicalLockedState;

      if (partial.pinCode) {
        updates.pinCode = partial.pinCode;
        newlyFilled.add('pinCode');
      }
      if (partial.state && !canonicalLockedState) {
        updates.state = partial.state;
        newlyFilled.add('state');
      }
      if (partial.district && canFillLockedStateDistrict) {
        updates.district = partial.district;
        newlyFilled.add('district');
      }
      if (partial.talukMandalBlock && canFillLockedStateDistrict) {
        updates.talukMandalBlock = partial.talukMandalBlock;
        newlyFilled.add('talukMandalBlock');
      }
    } else {
      if (partial.doorAndColony) {
        updates.doorAndColony = partial.doorAndColony;
        newlyFilled.add('doorAndColony');
      }
      if (partial.street) {
        updates.street = partial.street;
        newlyFilled.add('street');
      }
      if (partial.villageCity) {
        updates.villageCity = partial.villageCity;
        newlyFilled.add('villageCity');
      }
      if (partial.landmark) {
        updates.landmark = partial.landmark;
        newlyFilled.add('landmark');
      }
    }

    setAutoFilledFields((prev) => new Set([...Array.from(prev), ...Array.from(newlyFilled)]));
    onChange(updates);
  };

  // Full location fetched callback
  const handleLocationFetched = (geo: LocationResult) => {
    const newlyFilled = new Set<string>();
    const updates: Partial<AddressFormData> = {};
    const geoCanonicalState = geo.state ? (canonicalizeStateName(geo.state) || geo.state) : '';
    const matchesLockedState =
      !canonicalLockedState || !geoCanonicalState || geoCanonicalState === canonicalLockedState;

    if (geo.state && !canonicalLockedState && !data.state) {
      updates.state = geo.state;
      newlyFilled.add('state');
    }
    if (geo.district && !data.district && matchesLockedState) {
      updates.district = geo.district;
      newlyFilled.add('district');
    }
    if (geo.pinCode && !data.pinCode) {
      updates.pinCode = geo.pinCode;
      newlyFilled.add('pinCode');
    }
    if (geo.villageCity && !data.villageCity) {
      updates.villageCity = geo.villageCity;
      newlyFilled.add('villageCity');
    }
    if (geo.talukMandalBlock && !data.talukMandalBlock && matchesLockedState) {
      updates.talukMandalBlock = geo.talukMandalBlock;
      newlyFilled.add('talukMandalBlock');
    }
    if (geo.street && !data.street) {
      updates.street = geo.street;
      newlyFilled.add('street');
    }
    if (geo.doorAndColony && !data.doorAndColony) {
      updates.doorAndColony = geo.doorAndColony;
      newlyFilled.add('doorAndColony');
    }

    setAutoFilledFields((prev) => new Set([...Array.from(prev), ...Array.from(newlyFilled)]));
    onChange(updates);
  };

  // ── 4. Lazy Pincode -> { postOffice, taluk, district, state } Exact 6-Digit Lookup ──
  const handlePinCodeChange = (raw: string) => {
    const val = raw.replace(/\D/g, '').slice(0, 6);
    latestPinRef.current = val;
    onChange({ pinCode: val });

    if (val.length === 6) {
      if (effectiveState) {
        const match = validatePinCodeMatch(val, effectiveState);
        setPinCodeWarning(!match.valid && match.message ? match.message : null);
      }

      void lookupPincodeAsync(val).then((resolved) => {
        if (latestPinRef.current !== val || !resolved) return;

        const current = latestDataRef.current;
        const updates: Partial<AddressFormData> = {};
        const newlyFilled: string[] = [];
        const resolvedCanonicalState = resolved.state ? (canonicalizeStateName(resolved.state) || resolved.state) : '';
        const pinMatchesLockedState =
          !canonicalLockedState || !resolvedCanonicalState || resolvedCanonicalState === canonicalLockedState;

        if (resolved.state && !canonicalLockedState && !current.state) {
          updates.state = resolved.state;
          newlyFilled.push('state');
        }
        if (resolved.district && !current.district && pinMatchesLockedState) {
          updates.district = resolved.district;
          newlyFilled.push('district');
        }
        if (resolved.taluk && !current.talukMandalBlock && pinMatchesLockedState) {
          updates.talukMandalBlock = resolved.taluk;
          newlyFilled.push('talukMandalBlock');
        }

        if (newlyFilled.length > 0) {
          setAutoFilledFields((prev) => new Set([...Array.from(prev), ...newlyFilled]));
          onChange(updates);
        }

        const activeState = canonicalLockedState || updates.state || current.state;
        if (activeState) {
          const match = validatePinCodeMatch(val, activeState);
          setPinCodeWarning(!match.valid && match.message ? match.message : null);
        }
      });
    } else {
      setPinCodeWarning(null);
    }
  };

  const isAutoFilled = (field: string) => autoFilledFields.has(field);

  return (
    <div className="space-y-6" id="demographics-fullAddress">
      {/* Hidden canonical address input for backward compatibility & test registry */}
      <input
        type="hidden"
        id="demographics-fullAddress-input"
        name="fullAddress"
        value={data.doorAndColony ? `${data.doorAndColony}, ${data.street}` : ''}
      />

      {/* Top Header Bar with Compact Right-Aligned Location Button */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 pb-3 border-b border-purple-100">
        <div>
          <h4 className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
            <Building2 className="w-4 h-4 text-purple-600 shrink-0" />
            <span>Residential Address</span>
            <span className="text-xs font-normal text-slate-500">(Paper Form A12)</span>
          </h4>
          <p className="text-xs text-slate-500 mt-0.5">
            Enter physical residence details or fetch live GNSS location.
          </p>
        </div>
        <LocationFetchButton
          onLocationFetched={handleLocationFetched}
          onProgressiveFill={handleProgressiveFill}
        />
      </div>

      {/* Field 1: Type of Residence (Owned / Rented / Others) */}
      <div className="space-y-1.5" id="q-residence-type">
        <label className="text-[11px] font-black uppercase tracking-wider text-slate-600 block">
          Type of Residence <span className="text-rose-500">*</span>
          {isAutoFilled('residenceType') && (
            <span className="ml-2 text-[10px] font-medium text-amber-600 bg-amber-50 px-1.5 py-0.5 rounded border border-amber-200">
              Please verify
            </span>
          )}
        </label>
        <div className="grid grid-cols-3 gap-2 sm:gap-3">
          {[
            { value: 'Owned', label: '1. Owned' },
            { value: 'Rented', label: '2. Rented' },
            { value: 'Others', label: '3. Others' },
          ].map((opt) => {
            const isSelected = data.residenceType === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                onClick={() => {
                  setAutoFilledFields((prev) => {
                    const next = new Set(prev);
                    next.delete('residenceType');
                    return next;
                  });
                  onChange({ residenceType: opt.value as any });
                }}
                className={`flex items-center justify-center py-2.5 px-3 rounded-xl border-2 text-center transition-all cursor-pointer ${
                  isSelected
                    ? 'border-purple-600 bg-purple-50/80 text-purple-950 font-bold shadow-xs'
                    : 'border-slate-200 hover:border-slate-300 bg-white text-slate-700'
                }`}
              >
                <span className="text-xs sm:text-sm font-semibold">{opt.label}</span>
              </button>
            );
          })}
        </div>
        {errors['demographics-residenceType'] && (
          <p role="alert" className="text-xs font-semibold text-rose-600">
            {errors['demographics-residenceType']}
          </p>
        )}
      </div>

      {/* Field 2: Door No / Ward No / House Name / Colony / Apartment */}
      <div className="space-y-1.5" id="q-door-colony">
        <div className="flex items-center justify-between">
          <label htmlFor="addr-door-colony" className="text-[11px] font-black uppercase tracking-wider text-slate-600 block">
            Door No / Ward No / House Name / Colony / Apartment <span className="text-rose-500">*</span>
          </label>
          {isAutoFilled('doorAndColony') && (
            <span className="text-[10px] font-medium text-amber-600 bg-amber-50 px-1.5 py-0.5 rounded border border-amber-200">
              Please verify
            </span>
          )}
        </div>
        <input
          id="addr-door-colony"
          type="text"
          value={data.doorAndColony}
          onChange={(e) => {
            setAutoFilledFields((prev) => {
              const next = new Set(prev);
              next.delete('doorAndColony');
              return next;
            });
            onChange({ doorAndColony: e.target.value });
          }}
          placeholder="e.g. Flat 302, Vardhaman Apts, Ward 12"
          className={`w-full h-11 px-3 text-sm text-slate-900 bg-white border rounded-xl transition-all shadow-2xs focus:outline-none ${
            errors['demographics-doorAndColony']
              ? 'border-rose-400 focus:ring-2 focus:ring-rose-200'
              : 'border-slate-300 focus:border-purple-600 focus:ring-2 focus:ring-purple-200'
          }`}
        />
        {errors['demographics-doorAndColony'] && (
          <p role="alert" className="text-xs font-semibold text-rose-600">
            {errors['demographics-doorAndColony']}
          </p>
        )}
      </div>

      {/* Field 3: Street */}
      <div className="space-y-1.5" id="q-street">
        <div className="flex items-center justify-between">
          <label htmlFor="addr-street" className="text-[11px] font-black uppercase tracking-wider text-slate-600 block">
            Street <span className="text-rose-500">*</span>
          </label>
          {isAutoFilled('street') && (
            <span className="text-[10px] font-medium text-amber-600 bg-amber-50 px-1.5 py-0.5 rounded border border-amber-200">
              Please verify
            </span>
          )}
        </div>
        <input
          id="addr-street"
          type="text"
          value={data.street}
          onChange={(e) => {
            setAutoFilledFields((prev) => {
              const next = new Set(prev);
              next.delete('street');
              return next;
            });
            onChange({ street: e.target.value });
          }}
          placeholder="e.g. Mahatma Gandhi Road"
          className={`w-full h-11 px-3 text-sm text-slate-900 bg-white border rounded-xl transition-all shadow-2xs focus:outline-none ${
            errors['demographics-street']
              ? 'border-rose-400 focus:ring-2 focus:ring-rose-200'
              : 'border-slate-300 focus:border-purple-600 focus:ring-2 focus:ring-purple-200'
          }`}
        />
        {errors['demographics-street'] && (
          <p role="alert" className="text-xs font-semibold text-rose-600">
            {errors['demographics-street']}
          </p>
        )}
      </div>

      {/* Grid: Village / City & Taluk / Mandal / Block */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        {/* Field 4: Village / City */}
        <div className="space-y-1.5" id="q-village-city">
          <div className="flex items-center justify-between">
            <label htmlFor="addr-village-city" className="text-[11px] font-black uppercase tracking-wider text-slate-600 block">
              Village / City <span className="text-rose-500">*</span>
            </label>
            {isAutoFilled('villageCity') && (
              <span className="text-[10px] font-medium text-amber-600 bg-amber-50 px-1.5 py-0.5 rounded border border-amber-200">
                Please verify
              </span>
            )}
          </div>
          <input
            id="addr-village-city"
            type="text"
            value={data.villageCity}
            onChange={(e) => {
              setAutoFilledFields((prev) => {
                const next = new Set(prev);
                next.delete('villageCity');
                return next;
              });
              onChange({ villageCity: e.target.value });
            }}
            placeholder="e.g. Shivajinagar / Pune"
            className={`w-full h-11 px-3 text-sm text-slate-900 bg-white border rounded-xl transition-all shadow-2xs focus:outline-none ${
              errors['demographics-villageCity']
                ? 'border-rose-400 focus:ring-2 focus:ring-rose-200'
                : 'border-slate-300 focus:border-purple-600 focus:ring-2 focus:ring-purple-200'
            }`}
          />
          {errors['demographics-villageCity'] && (
            <p role="alert" className="text-xs font-semibold text-rose-600">
              {errors['demographics-villageCity']}
            </p>
          )}
        </div>

        {/* Field 5: Taluk / Mandal / Block (Editable, left blank if not found) */}
        <div className="space-y-1.5" id="q-taluk-mandal-block">
          <div className="flex items-center justify-between">
            <label htmlFor="addr-taluk" className="text-[11px] font-black uppercase tracking-wider text-slate-600 block">
              Taluk / Mandal / Block <span className="text-rose-500">*</span>
            </label>
            {isAutoFilled('talukMandalBlock') && (
              <span className="text-[10px] font-medium text-amber-600 bg-amber-50 px-1.5 py-0.5 rounded border border-amber-200">
                Please verify
              </span>
            )}
          </div>
          <input
            id="addr-taluk"
            type="text"
            value={data.talukMandalBlock}
            onChange={(e) => {
              setAutoFilledFields((prev) => {
                const next = new Set(prev);
                next.delete('talukMandalBlock');
                return next;
              });
              onChange({ talukMandalBlock: e.target.value });
            }}
            placeholder="e.g. Haveli / Pune City"
            className={`w-full h-11 px-3 text-sm text-slate-900 bg-white border rounded-xl transition-all shadow-2xs focus:outline-none ${
              errors['demographics-talukMandalBlock']
                ? 'border-rose-400 focus:ring-2 focus:ring-rose-200'
                : 'border-slate-300 focus:border-purple-600 focus:ring-2 focus:ring-purple-200'
            }`}
          />
          {errors['demographics-talukMandalBlock'] && (
            <p role="alert" className="text-xs font-semibold text-rose-600">
              {errors['demographics-talukMandalBlock']}
            </p>
          )}
        </div>
      </div>

      {/* Field 6: Landmark (Optional) */}
      <div className="space-y-1.5" id="q-landmark">
        <div className="flex items-center justify-between">
          <label htmlFor="addr-landmark" className="text-[11px] font-black uppercase tracking-wider text-slate-600 block">
            Landmark <span className="text-xs font-normal text-slate-400 normal-case">(Optional)</span>
          </label>
          {isAutoFilled('landmark') && (
            <span className="text-[10px] font-medium text-amber-600 bg-amber-50 px-1.5 py-0.5 rounded border border-amber-200">
              Please verify
            </span>
          )}
        </div>
        <input
          id="addr-landmark"
          type="text"
          value={data.landmark}
          onChange={(e) => {
            setAutoFilledFields((prev) => {
              const next = new Set(prev);
              next.delete('landmark');
              return next;
            });
            onChange({ landmark: e.target.value });
          }}
          placeholder="e.g. Near Primary Health Center / Opposite Water Tank"
          className="w-full h-11 px-3 text-sm text-slate-900 bg-white border border-slate-300 rounded-xl transition-all shadow-2xs focus:outline-none focus:border-purple-600 focus:ring-2 focus:ring-purple-200"
        />
      </div>

      {/* Grid: State & District */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        {/* Field 8: State (Locked to assigned state when present) */}
        <div className="space-y-1.5" id="demographics-state-wrapper">
          <div className="flex items-center justify-between">
            <label htmlFor="demographics-state" className="text-[11px] font-black uppercase tracking-wider text-slate-600 block">
              State / Union Territory <span className="text-rose-500">*</span>
            </label>
            {canonicalLockedState ? (
              <span className="text-[10px] font-semibold text-purple-700 bg-purple-50 px-1.5 py-0.5 rounded border border-purple-200">
                Assigned state (locked)
              </span>
            ) : isAutoFilled('state') ? (
              <span className="text-[10px] font-medium text-amber-600 bg-amber-50 px-1.5 py-0.5 rounded border border-amber-200">
                Please verify
              </span>
            ) : null}
          </div>
          <select
            id="demographics-state"
            value={effectiveState}
            disabled={Boolean(canonicalLockedState)}
            aria-readonly={canonicalLockedState ? true : undefined}
            onChange={(e) => {
              if (canonicalLockedState) return;
              const nextState = e.target.value;
              setAutoFilledFields((prev) => {
                const next = new Set(prev);
                next.delete('state');
                return next;
              });
              onChange({ state: nextState, district: '' });
            }}
            className={`w-full h-11 px-3 text-sm border rounded-xl transition-all shadow-2xs focus:outline-none ${
              canonicalLockedState
                ? 'bg-slate-100 text-slate-700 border-slate-200 cursor-not-allowed font-medium'
                : errors['demographics-state']
                ? 'bg-white text-slate-900 border-rose-400 focus:ring-2 focus:ring-rose-200 cursor-pointer'
                : 'bg-white text-slate-900 border-slate-300 focus:border-purple-600 focus:ring-2 focus:ring-purple-200 cursor-pointer'
            }`}
          >
            <option value="">Select State / UT...</option>
            {INDIAN_STATES_AND_UTS.map((st) => (
              <option key={st} value={st}>
                {st}
              </option>
            ))}
          </select>
          {canonicalLockedState && (
            <p className="text-[11px] text-slate-500 font-medium">
              Locked to your assigned state ({canonicalLockedState}).
            </p>
          )}
          {errors['demographics-state'] && (
            <p role="alert" className="text-xs font-semibold text-rose-600">
              {errors['demographics-state']}
            </p>
          )}
        </div>

        {/* Field 7: District (LGD advisory dropdown dependent on State) */}
        <div className="space-y-1.5" id="demographics-district-wrapper">
          <div className="flex items-center justify-between">
            <label htmlFor="demographics-district" className="text-[11px] font-black uppercase tracking-wider text-slate-600 block">
              District <span className="text-rose-500">*</span>
            </label>
            {isAutoFilled('district') && (
              <span className="text-[10px] font-medium text-amber-600 bg-amber-50 px-1.5 py-0.5 rounded border border-amber-200">
                Please verify
              </span>
            )}
          </div>
          {availableDistricts.length > 0 ? (
            <select
              id="demographics-district"
              value={data.district}
              onChange={(e) => {
                setAutoFilledFields((prev) => {
                  const next = new Set(prev);
                  next.delete('district');
                  return next;
                });
                onChange({ district: e.target.value });
              }}
              className={`w-full h-11 px-3 text-sm text-slate-900 bg-white border rounded-xl transition-all shadow-2xs focus:outline-none cursor-pointer ${
                errors['demographics-district']
                  ? 'border-rose-400 focus:ring-2 focus:ring-rose-200'
                  : 'border-slate-300 focus:border-purple-600 focus:ring-2 focus:ring-purple-200'
              }`}
            >
              <option value="">Select District...</option>
              {availableDistricts.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
          ) : (
            <input
              id="demographics-district"
              type="text"
              value={data.district}
              onChange={(e) => onChange({ district: e.target.value })}
              placeholder={data.state ? 'Enter district name' : 'Select state first'}
              disabled={!data.state}
              className={`w-full h-11 px-3 text-sm text-slate-900 bg-white border rounded-xl transition-all shadow-2xs focus:outline-none ${
                errors['demographics-district']
                  ? 'border-rose-400 focus:ring-2 focus:ring-rose-200'
                  : 'border-slate-300 focus:border-purple-600 focus:ring-2 focus:ring-purple-200'
              }`}
            />
          )}
          {errors['demographics-district'] && (
            <p role="alert" className="text-xs font-semibold text-rose-600">
              {errors['demographics-district']}
            </p>
          )}
        </div>
      </div>

      {/* Pin Code (6 digits) */}
      <div className="space-y-1.5" id="q-pincode">
        <div className="flex items-center justify-between">
          <label htmlFor="addr-pincode" className="text-[11px] font-black uppercase tracking-wider text-slate-600 block">
            Pin Code <span className="text-rose-500">*</span>
          </label>
          {isAutoFilled('pinCode') && (
            <span className="text-[10px] font-medium text-amber-600 bg-amber-50 px-1.5 py-0.5 rounded border border-amber-200">
              Please verify
            </span>
          )}
        </div>
        <input
          id="addr-pincode"
          type="text"
          inputMode="numeric"
          pattern="[0-9]*"
          maxLength={6}
          value={data.pinCode}
          onChange={(e) => handlePinCodeChange(e.target.value)}
          placeholder="6-digit Indian PIN Code (e.g. 411001)"
          className={`w-full h-11 px-3 text-sm font-mono text-slate-900 bg-white border rounded-xl transition-all shadow-2xs focus:outline-none ${
            errors['demographics-pinCode'] || pinCodeWarning
              ? 'border-amber-400 focus:ring-2 focus:ring-amber-200'
              : 'border-slate-300 focus:border-purple-600 focus:ring-2 focus:ring-purple-200'
          }`}
        />
        {pinCodeWarning && (
          <p className="text-[11px] text-amber-700 flex items-center gap-1 font-medium">
            <AlertCircle className="w-3.5 h-3.5 shrink-0" />
            <span>{pinCodeWarning}</span>
          </p>
        )}
        {errors['demographics-pinCode'] && (
          <p role="alert" className="text-xs font-semibold text-rose-600">
            {errors['demographics-pinCode']}
          </p>
        )}
      </div>
    </div>
  );
}
