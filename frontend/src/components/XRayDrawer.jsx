import React, { useState } from 'react';
import {
  Activity,
  ArrowDownRight,
  ArrowUpRight,
  CheckCircle2,
  Copy,
  Database,
  RefreshCw,
  ShieldCheck,
  Terminal,
  Trash2,
  Zap,
} from 'lucide-react';
import { useXRay } from '../context/XRayContext';
import { formatPaiseToINR, formatTimestamp, shortUuid } from '../lib/money';

export default function XRayDrawer() {
  const {
    drawerOpen,
    events,
    selectedJournal,
    loadingJournal,
    raceSimulation,
    clearTelemetry,
  } = useXRay();
  const [expandedEventId, setExpandedEventId] = useState(null);
  const [copiedKey, setCopiedKey] = useState(null);

  if (!drawerOpen) return null;

  const copyText = async (val) => {
    try {
      await navigator.clipboard.writeText(val);
      setCopiedKey(val);
      setTimeout(() => setCopiedKey(null), 1500);
    } catch {
      // ignore
    }
  };

  // Compute live double-entry zero-sum delta on selectedJournal
  let zeroSumDelta = 0n;
  if (selectedJournal?.entries?.length) {
    for (const entry of selectedJournal.entries) {
      const amt = BigInt(entry.amountPaise);
      zeroSumDelta += entry.direction === 'CREDIT' ? amt : -amt;
    }
  }

  return (
    <aside className="flex h-full w-full flex-col border-l border-[#1F2937] bg-[#0B0F19]">
      {/* X-Ray Header */}
      <div className="flex items-center justify-between border-b border-[#1F2937] bg-[#111827]/90 px-4 py-3">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-indigo-500/15 text-indigo-400">
            <Database className="h-4 w-4" />
          </div>
          <div>
            <h2 className="text-sm font-semibold text-slate-100">Core Banking & Ledger X-Ray</h2>
            <p className="text-[11px] text-slate-400">
              Live PostgreSQL Double-Entry, Idempotency & Concurrency Telemetry
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={clearTelemetry}
          title="Clear telemetry log"
          className="flex items-center gap-1 rounded-lg border border-[#1F2937] bg-[#0B0F19] px-2.5 py-1 text-xs text-slate-400 hover:border-slate-700 hover:text-slate-200"
        >
          <Trash2 className="h-3.5 w-3.5" />
          Clear
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        {/* 1. Double-Entry Journal Visualization */}
        <section className="rounded-xl border border-[#1F2937] bg-[#111827] p-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Activity className="h-4 w-4 text-indigo-400" />
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                Double-Entry Journal Visualization
              </h3>
            </div>
            {selectedJournal && (
              <span
                className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 font-mono-num text-[11px] font-semibold ${
                  zeroSumDelta === 0n && selectedJournal.entries?.length >= 2
                    ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                    : 'border-red-500/40 bg-red-500/10 text-red-300'
                }`}
              >
                <ShieldCheck className="h-3.5 w-3.5" />
                ZERO-SUM VERIFIED (Δ = {formatPaiseToINR(zeroSumDelta)})
              </span>
            )}
          </div>

          {loadingJournal ? (
            <div className="flex items-center gap-2 py-6 text-xs text-slate-400">
              <RefreshCw className="h-4 w-4 animate-spin text-indigo-400" />
              Fetching immutable ledger_entries from PostgreSQL…
            </div>
          ) : selectedJournal ? (
            <div className="space-y-3">
              {/* Journal Transaction Header */}
              <div className="rounded-lg border border-[#1F2937] bg-[#0B0F19] p-3 text-xs space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-slate-400">journal_transactions.id</span>
                  <button
                    type="button"
                    onClick={() => copyText(selectedJournal.journalId)}
                    className="flex items-center gap-1 font-mono-num text-indigo-300 hover:text-indigo-200"
                  >
                    {selectedJournal.journalId}
                    <Copy className="h-3 w-3" />
                  </button>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-slate-400">Type / Status</span>
                  <div className="flex items-center gap-1.5">
                    <span className="rounded bg-indigo-500/15 px-1.5 py-0.5 font-mono-num text-[11px] font-medium text-indigo-300">
                      {selectedJournal.type}
                    </span>
                    <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 font-mono-num text-[11px] font-medium text-emerald-300">
                      {selectedJournal.status}
                    </span>
                  </div>
                </div>
                {selectedJournal.idempotencyKeyId && (
                  <div className="flex items-center justify-between">
                    <span className="text-slate-400">idempotency_key_id</span>
                    <span className="font-mono-num text-slate-300">
                      {shortUuid(selectedJournal.idempotencyKeyId)}
                    </span>
                  </div>
                )}
                {selectedJournal.referenceNote && (
                  <div className="flex items-center justify-between">
                    <span className="text-slate-400">reference_note</span>
                    <span className="text-slate-200 truncate max-w-[260px]">
                      {selectedJournal.referenceNote}
                    </span>
                  </div>
                )}
              </div>

              {/* Directed Edges: DEBIT & CREDIT */}
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {(selectedJournal.entries || []).map((edge) => {
                  const isDebit = edge.direction === 'DEBIT';
                  return (
                    <div
                      key={edge.entryId}
                      className={`rounded-lg border p-3 ${
                        isDebit
                          ? 'border-red-500/30 bg-red-500/5'
                          : 'border-emerald-500/30 bg-emerald-500/5'
                      }`}
                    >
                      <div className="flex items-center justify-between">
                        <span
                          className={`inline-flex items-center gap-1 font-mono-num text-[11px] font-bold ${
                            isDebit ? 'text-red-400' : 'text-emerald-400'
                          }`}
                        >
                          {isDebit ? (
                            <ArrowUpRight className="h-3.5 w-3.5" />
                          ) : (
                            <ArrowDownRight className="h-3.5 w-3.5" />
                          )}
                          {edge.direction} EDGE
                        </span>
                        <span
                          className={`font-mono-num text-sm font-bold ${
                            isDebit ? 'text-red-300' : 'text-emerald-300'
                          }`}
                        >
                          {isDebit ? '-' : '+'}
                          {formatPaiseToINR(edge.amountPaise)}
                        </span>
                      </div>
                      <div className="mt-2 space-y-1 text-[11px]">
                        <div className="flex justify-between text-slate-400">
                          <span>account_id</span>
                          <span className="font-mono-num text-slate-200">{shortUuid(edge.accountId)}</span>
                        </div>
                        <div className="flex justify-between text-slate-400">
                          <span>running_balance</span>
                          <span className="font-mono-num font-semibold text-slate-100">
                            {formatPaiseToINR(edge.runningBalancePaise)}
                          </span>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : (
            <div className="rounded-lg border border-dashed border-[#1F2937] bg-[#0B0F19]/40 py-6 text-center text-xs text-slate-500">
              Execute any payment, registration deposit, collect approval, or refund on the left to inspect its
              atomic <code className="text-slate-300">journal_transactions</code> +{' '}
              <code className="text-slate-300">ledger_entries</code> pair here.
            </div>
          )}
        </section>

        {/* 2. Race Condition / Concurrency Simulator Output */}
        {raceSimulation && (
          <section className="rounded-xl border border-amber-500/30 bg-[#111827] p-4 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Zap className="h-4 w-4 text-amber-400" />
                <h3 className="text-xs font-semibold uppercase tracking-wider text-amber-300">
                  5× Concurrency Race Result ({raceSimulation.mode === 'SAME_KEY' ? 'Same Idempotency-Key' : 'Distinct Keys'})
                </h3>
              </div>
              <span className="font-mono-num text-[11px] text-slate-400">
                {raceSimulation.totalMs}ms total
              </span>
            </div>

            <div className="rounded-lg border border-[#1F2937] bg-[#0B0F19] p-2.5 text-xs text-slate-300">
              {raceSimulation.summary}
            </div>

            <div className="space-y-1.5">
              {raceSimulation.responses.map((r, idx) => {
                const isOk = r.status >= 200 && r.status < 300;
                return (
                  <div
                    key={idx}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#1F2937] bg-[#0B0F19] px-3 py-2 text-xs"
                  >
                    <div className="flex items-center gap-2">
                      <span className="font-mono-num text-slate-500">Req #{idx + 1}</span>
                      <span
                        className={`rounded px-1.5 py-0.5 font-mono-num text-[11px] font-semibold ${
                          isOk
                            ? 'bg-emerald-500/15 text-emerald-300'
                            : r.status === 409
                            ? 'bg-amber-500/15 text-amber-300'
                            : 'bg-red-500/15 text-red-300'
                        }`}
                      >
                        {r.status} {r.code || 'OK'}
                      </span>
                      {r.replayed && (
                        <span className="rounded bg-indigo-500/15 px-1.5 py-0.5 font-mono-num text-[10px] text-indigo-300">
                          X-Idempotent-Replay: true
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-2 font-mono-num text-[11px] text-slate-400">
                      {r.journalId && <span className="text-emerald-300">{shortUuid(r.journalId)}</span>}
                      <span>{r.durationMs}ms</span>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {/* 3. Live API & Idempotency Telemetry Feed */}
        <section className="rounded-xl border border-[#1F2937] bg-[#111827] p-4">
          <div className="mb-3 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Terminal className="h-4 w-4 text-emerald-400" />
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                Live Request & Idempotency Telemetry ({events.length})
              </h3>
            </div>
            {copiedKey && <span className="text-[11px] text-emerald-400">Copied!</span>}
          </div>

          {events.length === 0 ? (
            <p className="py-4 text-center text-xs text-slate-500">
              No requests recorded yet. Sign in or run a UPI transfer to stream telemetry.
            </p>
          ) : (
            <div className="space-y-2">
              {events.map((evt) => {
                const isExpanded = expandedEventId === evt.id;
                const statusBadge =
                  evt.status >= 200 && evt.status < 300
                    ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                    : evt.status === 409
                    ? 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                    : 'bg-red-500/15 text-red-300 border-red-500/30';

                return (
                  <div
                    key={evt.id}
                    className="rounded-lg border border-[#1F2937] bg-[#0B0F19] overflow-hidden"
                  >
                    <button
                      type="button"
                      onClick={() => setExpandedEventId(isExpanded ? null : evt.id)}
                      className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left hover:bg-slate-900/60"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className={`rounded border px-1.5 py-0.5 font-mono-num text-[10px] font-bold ${statusBadge}`}>
                            {evt.status}
                          </span>
                          <span className="font-mono-num text-[11px] font-semibold text-slate-200">
                            {evt.method}
                          </span>
                          <span className="truncate font-mono-num text-[11px] text-slate-400">
                            {evt.path}
                          </span>
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-2 text-[10px]">
                          {evt.idempotencyKey && (
                            <span className="font-mono-num text-indigo-300">
                              Key: {shortUuid(evt.idempotencyKey)}
                            </span>
                          )}
                          {evt.idempotencyKey && (
                            <span
                              className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-mono-num ${
                                evt.replayed
                                  ? 'bg-indigo-500/20 text-indigo-300'
                                  : 'bg-emerald-500/15 text-emerald-300'
                              }`}
                            >
                              {evt.replayed ? 'X-Idempotent-Replay: true' : 'Fresh Execution'}
                            </span>
                          )}
                          {evt.errorCode && (
                            <span className="font-mono-num text-red-400">{evt.errorCode}</span>
                          )}
                        </div>
                      </div>
                      <div className="shrink-0 text-right font-mono-num text-[10px] text-slate-500">
                        <div>{evt.durationMs}ms</div>
                        <div>{formatTimestamp(evt.timestamp)}</div>
                      </div>
                    </button>

                    {isExpanded && (
                      <div className="border-t border-[#1F2937] bg-[#070A12] p-3 text-[11px] space-y-2">
                        {evt.idempotencyKey && (
                          <div className="flex items-center justify-between">
                            <span className="text-slate-400">Full Idempotency-Key:</span>
                            <button
                              type="button"
                              onClick={() => copyText(evt.idempotencyKey)}
                              className="flex items-center gap-1 font-mono-num text-indigo-300 hover:underline"
                            >
                              {evt.idempotencyKey}
                              <Copy className="h-3 w-3" />
                            </button>
                          </div>
                        )}
                        {evt.requestBody && (
                          <div>
                            <div className="mb-1 text-slate-400">Request Body:</div>
                            <pre className="max-h-36 overflow-auto rounded bg-[#0B0F19] p-2 font-mono-num text-[10px] text-slate-300">
                              {JSON.stringify(evt.requestBody, null, 2)}
                            </pre>
                          </div>
                        )}
                        <div>
                          <div className="mb-1 text-slate-400">Response Body:</div>
                          <pre className="max-h-44 overflow-auto rounded bg-[#0B0F19] p-2 font-mono-num text-[10px] text-emerald-200/90">
                            {JSON.stringify(evt.responseBody, null, 2)}
                          </pre>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </aside>
  );
}
