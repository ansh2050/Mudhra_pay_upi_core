import React, { useState } from 'react';
import { CheckCircle2, Copy, Eye, RefreshCw, X } from 'lucide-react';
import { formatPaiseToINR, formatTimestamp, shortUuid } from '../lib/money';

export default function PaymentReceiptModal({
  receipt,
  onClose,
  onInspectXRay,
  onReplayIdempotent,
}) {
  const [copied, setCopied] = useState(false);
  const [replaying, setReplaying] = useState(false);

  if (!receipt) return null;

  const copyId = async (val) => {
    try {
      await navigator.clipboard.writeText(val);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore
    }
  };

  const handleReplay = async () => {
    if (!onReplayIdempotent) return;
    setReplaying(true);
    try {
      await onReplayIdempotent(receipt);
    } finally {
      setReplaying(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
      <div className="w-full max-w-sm rounded-2xl border border-emerald-500/30 bg-[#111827] shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between border-b border-[#1F2937] bg-[#0B0F19]/80 px-5 py-3.5">
          <span className="text-xs font-semibold uppercase tracking-wider text-emerald-400">
            UPI Settlement Confirmed
          </span>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-200"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="px-5 py-6 text-center">
          <div className="mx-auto mb-3 flex h-14 w-14 items-center justify-center rounded-full bg-emerald-500/15 ring-4 ring-emerald-500/10">
            <CheckCircle2 className="h-8 w-8 text-emerald-400" />
          </div>
          <div className="font-mono-num text-3xl font-bold text-slate-50">
            {formatPaiseToINR(receipt.amountPaise)}
          </div>
          <p className="mt-1 text-sm text-slate-300">
            Paid to <span className="font-semibold text-indigo-300">{receipt.receiverVpa || shortUuid(receipt.creditAccountId)}</span>
          </p>
          {receipt.replayed && (
            <span className="mt-2 inline-flex items-center gap-1 rounded-full border border-indigo-500/40 bg-indigo-500/15 px-2.5 py-0.5 font-mono-num text-[11px] font-medium text-indigo-300">
              X-Idempotent-Replay: true
            </span>
          )}
        </div>

        <div className="mx-5 mb-4 rounded-xl border border-[#1F2937] bg-[#0B0F19] p-3.5 space-y-2 text-xs">
          <div className="flex items-center justify-between">
            <span className="text-slate-400">Journal ID</span>
            <button
              type="button"
              onClick={() => copyId(receipt.journalId)}
              className="flex items-center gap-1 font-mono-num text-slate-200 hover:text-indigo-300"
            >
              {shortUuid(receipt.journalId)}
              <Copy className="h-3 w-3" />
            </button>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-slate-400">Idempotency-Key</span>
            <span className="font-mono-num text-indigo-300">{shortUuid(receipt.idempotencyKey)}</span>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-slate-400">Closing Balance</span>
            <span className="font-mono-num font-semibold text-emerald-400">
              {formatPaiseToINR(receipt.senderClosingBalancePaise)}
            </span>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-slate-400">Settled At</span>
            <span className="text-slate-300">{formatTimestamp(receipt.createdAt)}</span>
          </div>
          {copied && <div className="text-right text-[11px] text-emerald-400">Copied to clipboard!</div>}
        </div>

        <div className="flex flex-col gap-2 border-t border-[#1F2937] bg-[#0B0F19]/60 px-5 py-4">
          <button
            type="button"
            onClick={() => onInspectXRay?.(receipt.journalId)}
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-indigo-600 py-2.5 text-sm font-semibold text-white hover:bg-indigo-500"
          >
            <Eye className="h-4 w-4" />
            Inspect Double-Entry in X-Ray
          </button>
          {onReplayIdempotent && (
            <button
              type="button"
              disabled={replaying}
              onClick={handleReplay}
              className="flex w-full items-center justify-center gap-2 rounded-xl border border-[#1F2937] bg-[#111827] py-2 text-xs font-semibold text-slate-200 hover:border-indigo-500/40 hover:text-indigo-300 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${replaying ? 'animate-spin' : ''}`} />
              {replaying ? 'Replaying Same Key…' : 'Replay Same Idempotency-Key (Verify Zero Double-Debit)'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
