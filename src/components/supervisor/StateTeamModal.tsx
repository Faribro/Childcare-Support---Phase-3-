'use client';

import React, { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import {
  Users,
  Shield,
  Mail,
  Building,
  MapPin,
  Search,
  X,
  Loader2,
  AlertCircle,
  CheckCircle2,
  FileText,
  ExternalLink,
} from 'lucide-react';

export interface StateTeamCoordinatorSummary {
  id: string;
  firstName: string;
  lastName: string;
  workEmail: string;
  organization: string;
  assignedState?: string | null;
  requestedState: string;
  status: string;
}

export interface StateFieldWorkerEntry {
  id: string;
  googleSub: string;
  email: string;
  name: string;
  assignedState: string;
  assignedDistrict: string;
  srName: string;
  ssrName: string;
  status: string;
  onboardedAt: string | null;
  totalSubmissions: number;
  lastSubmittedAt: string | null;
}

interface StateTeamModalProps {
  isOpen: boolean;
  stateName: string | null;
  coordinators: StateTeamCoordinatorSummary[];
  onClose: () => void;
}

function getCoordinatorBadge(status: string): { label: string; className: string } {
  if (status === 'APPROVED') {
    return {
      label: 'Active',
      className: 'bg-emerald-100 text-emerald-800 border-emerald-200',
    };
  }
  if (status === 'PENDING' || status === 'PENDING_APPROVAL') {
    return {
      label: 'Pending',
      className: 'bg-amber-100 text-amber-800 border-amber-200',
    };
  }
  return {
    label: status || 'Inactive',
    className: 'bg-rose-100 text-rose-800 border-rose-200',
  };
}

/**
 * Displays all State Team coordinators and onboarded field workers for a state.
 */
export function StateTeamModal({
  isOpen,
  stateName,
  coordinators,
  onClose,
}: StateTeamModalProps) {
  const [fieldWorkers, setFieldWorkers] = useState<StateFieldWorkerEntry[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');

  useEffect(() => {
    if (!isOpen || !stateName) {
      return;
    }

    const controller = new AbortController();
    setSearchQuery('');
    setIsLoading(true);
    setError(null);

    fetch(`/api/supervisor/field-workers?state=${encodeURIComponent(stateName)}`, {
      credentials: 'include',
      cache: 'no-store',
      signal: controller.signal,
    })
      .then(async (res) => {
        const json = await res.json().catch(() => null);
        if (!res.ok) {
          throw new Error(json?.error || `Failed to load ${stateName} team (${res.status})`);
        }
        setFieldWorkers(Array.isArray(json?.data?.fieldWorkers) ? json.data.fieldWorkers : []);
      })
      .catch((err) => {
        if ((err as { name?: string })?.name === 'AbortError') return;
        setError(err instanceof Error ? err.message : `Unable to load ${stateName} team.`);
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setIsLoading(false);
        }
      });

    return () => controller.abort();
  }, [isOpen, stateName]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  const normalizedQuery = searchQuery.trim().toLowerCase();

  const filteredCoordinators = useMemo(() => {
    const sorted = [...coordinators].sort((a, b) => {
      if (a.status === 'APPROVED' && b.status !== 'APPROVED') return -1;
      if (a.status !== 'APPROVED' && b.status === 'APPROVED') return 1;
      return `${a.firstName} ${a.lastName}`.localeCompare(`${b.firstName} ${b.lastName}`);
    });
    if (!normalizedQuery) return sorted;
    return sorted.filter((c) =>
      `${c.firstName} ${c.lastName} ${c.workEmail} ${c.organization}`
        .toLowerCase()
        .includes(normalizedQuery)
    );
  }, [coordinators, normalizedQuery]);

  const filteredWorkers = useMemo(() => {
    const sorted = [...fieldWorkers].sort(
      (a, b) => (b.totalSubmissions || 0) - (a.totalSubmissions || 0)
    );
    if (!normalizedQuery) return sorted;
    return sorted.filter((w) =>
      `${w.name} ${w.email} ${w.assignedDistrict} ${w.srName} ${w.ssrName}`
        .toLowerCase()
        .includes(normalizedQuery)
    );
  }, [fieldWorkers, normalizedQuery]);

  if (!isOpen || !stateName) {
    return null;
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="state-team-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="bg-white rounded-3xl border border-sky-100 shadow-2xl w-full max-w-3xl max-h-[88vh] flex flex-col overflow-hidden">
        {/* Modal Header */}
        <div className="px-6 py-4 border-b border-slate-200 bg-slate-50/90 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <h2
              id="state-team-modal-title"
              className="text-base sm:text-lg font-bold text-slate-900 flex items-center gap-2 truncate"
            >
              <Users className="w-5 h-5 text-[#155AD1] shrink-0" />
              <span className="truncate">{stateName} Team</span>
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              State Team coordinators ({coordinators.length}) and Field Workers ({fieldWorkers.length})
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close team viewer"
            className="h-9 w-9 rounded-full border border-slate-200 bg-white hover:bg-slate-100 text-slate-600 flex items-center justify-center transition-colors shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Search Filter */}
        <div className="px-6 py-3 border-b border-slate-100 bg-white">
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={`Search coordinators or field workers in ${stateName}...`}
              aria-label={`Search ${stateName} team`}
              className="w-full pl-9 pr-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#155AD1]"
            />
          </div>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-6">
          {/* State Team Coordinators Section */}
          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-600 flex items-center gap-1.5">
                <Shield className="w-3.5 h-3.5 text-[#155AD1]" />
                State Team Coordinators ({filteredCoordinators.length})
              </h3>
            </div>

            {filteredCoordinators.length === 0 ? (
              <div className="rounded-2xl border border-slate-200 bg-slate-50/70 p-4 text-xs text-slate-500 text-center">
                No State Team coordinators match your search for {stateName}.
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {filteredCoordinators.map((coord) => {
                  const badge = getCoordinatorBadge(coord.status);
                  return (
                    <div
                      key={coord.id}
                      className="rounded-2xl border border-slate-200 bg-slate-50/60 p-3.5 space-y-1.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-sm font-bold text-slate-900 truncate">
                          {`${coord.firstName} ${coord.lastName}`.trim() || coord.workEmail}
                        </span>
                        <span
                          className={`text-[11px] font-semibold px-2 py-0.5 rounded-full border shrink-0 ${badge.className}`}
                        >
                          {badge.label}
                        </span>
                      </div>
                      <div className="text-xs text-slate-600 flex items-center gap-1.5 truncate">
                        <Mail className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                        <span className="truncate">{coord.workEmail}</span>
                      </div>
                      {coord.organization && (
                        <div className="text-xs text-slate-600 flex items-center gap-1.5 truncate">
                          <Building className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                          <span className="truncate">{coord.organization}</span>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Field Workers Section */}
          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-600 flex items-center gap-1.5">
                <Users className="w-3.5 h-3.5 text-emerald-600" />
                Field Workers ({filteredWorkers.length})
              </h3>
            </div>

            {isLoading ? (
              <div className="rounded-2xl border border-slate-200 bg-slate-50/60 p-6 flex items-center justify-center gap-2 text-xs text-slate-500">
                <Loader2 className="w-4 h-4 animate-spin text-[#155AD1]" />
                Loading {stateName} field workers...
              </div>
            ) : error ? (
              <div className="rounded-2xl border border-rose-200 bg-rose-50 p-4 text-xs text-rose-700 flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{error}</span>
              </div>
            ) : filteredWorkers.length === 0 ? (
              <div className="rounded-2xl border border-slate-200 bg-slate-50/70 p-6 text-center text-xs text-slate-500">
                No onboarded field workers recorded yet for {stateName}.
              </div>
            ) : (
              <div className="divide-y divide-slate-100 rounded-2xl border border-slate-200 overflow-hidden bg-white">
                {filteredWorkers.map((worker) => (
                  <div
                    key={worker.id}
                    className="p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-slate-50/80 transition-colors"
                  >
                    <div className="space-y-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-sm font-bold text-slate-900">
                          {worker.name || worker.email || 'Field Worker'}
                        </span>
                        <span className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">
                          <CheckCircle2 className="w-3 h-3" />
                          {worker.status || 'Active'}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600">
                        {worker.email && (
                          <span className="inline-flex items-center gap-1">
                            <Mail className="w-3.5 h-3.5 text-slate-400" />
                            {worker.email}
                          </span>
                        )}
                        {worker.assignedDistrict && (
                          <span className="inline-flex items-center gap-1">
                            <MapPin className="w-3.5 h-3.5 text-[#155AD1]" />
                            {worker.assignedDistrict}
                          </span>
                        )}
                        {(worker.srName || worker.ssrName) && (
                          <span className="inline-flex items-center gap-1">
                            <Building className="w-3.5 h-3.5 text-slate-400" />
                            {[worker.srName, worker.ssrName].filter(Boolean).join(' / ')}
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-3 shrink-0 text-xs">
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-sky-50 text-[#093282] border border-sky-200 font-semibold">
                        <FileText className="w-3.5 h-3.5 text-[#155AD1]" />
                        {worker.totalSubmissions} {worker.totalSubmissions === 1 ? 'survey' : 'surveys'}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>

        {/* Footer with direct path to full Field Workers Directory */}
        <div className="px-6 py-3 border-t border-slate-200 bg-slate-50/90 flex items-center justify-between gap-3">
          <Link
            href="/supervisor/field-workers"
            onClick={onClose}
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#155AD1] hover:text-[#093282] transition-colors"
          >
            <span>Open Field Workers Directory</span>
            <ExternalLink className="w-3.5 h-3.5" />
          </Link>
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-100 text-xs font-semibold text-slate-700 cursor-pointer"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
