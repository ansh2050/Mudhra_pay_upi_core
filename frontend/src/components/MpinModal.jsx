import React, { useEffect, useState } from 'react';
import { AlertTriangle, Delete, Lock, ShieldCheck, X, Zap } from 'lucide-react';
import { formatPaiseToINR, shortUuid } from '../lib/money';

export default function MpinModal({
  open,
  title = 'Authorize UPI Payment',
  subtitle,
  amountPaise,
  recipientLabel,
  idempotencyKey,
  allowRaceSimulation = false,
  onClose,
  onConfirm,
  onSimulateRace,
}) {
  const [mpin, setMpin] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [simulating, setSimulating] = useState(false);
  const [raceMode, setRaceMode] = useState('SAME_KEY'); // 'SAME_KEY' | 'DISTINCT_KEYS'
  const [error, setError] = useState(null);

  useEffect(() => {
    if (open) {
      setMpin('');
      setError(null);
      setSubmitting(false);
      setSimulating(false);
    }
  }, [open]);

  useEffect(() => {
    if (!open) return undefined;
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        onClose?.();
      } else if (/^\d$/.test(e.key)) {
        setMpin((prev) => (prev.length < 6 ? prev + e.key : prev));
        setError(null);
      } else if (e.key === 'Backspace') {
        setMpin((prev) => prev.slice(0, -1));
        setError(null);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const appendDigit = (d) => {
    if (submitting || simulating) return;
    setError(null);
    setMpin((prev) => (prev.length < 6 ? prev + d : prev));
  };

  const handleSubmit = async () => {
    if (mpin.length !== 6) {
      setError({ code: 'INVALID_MPIN_FORMAT', message: 'Enter your 6-digit UPI MPIN.' });
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await onConfirm(mpin);
    } catch (err) {
      setError({ code: err.code || 'ERROR', message: err.message, details: err.details });
      setMpin('');
    } finally {
      setSubmitting(false);
    }
  };

  const handleRace = async () => {
    if (!onSimulateRace) return;
    if (mpin.length !== 6) {
      setError({ code: 'INVALID_MPIN_FORMAT', message: 'Enter your 6-digit MPIN first to run the 5× concurrency test.' });
      return;
    }
    setSimulating(true);
    setError(null);
    try {
      await onSimulateRace(mpin, raceMode);
    } catch (err) {
      setError({ code: err.code || 'ERROR', message: err.message });
    } finally {
      setSimulating(false);
    }
  };

  const digits = ['1', '2', '3', '4', '5', '6', '7', '8', '9'];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
      <div className="w-full max-w-sm rounded-2xl border border-[#1F2937] bg-[#111827] shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[#1F2937] bg-[#0B0F19]/80 px-5 py-3.5">
          <div className="flex items-center gap-2">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-indigo-500/15 text-indigo-400">
              <Lock className="h-4 w-4" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-slate-100">{title}</h3>
              {subtitle && <p className="text-xs text-slate-400">{subtitle}</p>}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-200"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Summary Strip */}
        {(amountPaise || recipientLabel || idempotencyKey) && (
          <div className="border-b border-[#1F2937] bg-[#0B0F19]/50 px-5 py-3 space-y-1.5">
            {recipientLabel && (
              <div className="flex items-center justify-between text-xs">
                <span className="text-slate-400">To</span>
                <span className="font-medium text-slate-200 truncate max-w-[220px]">{recipientLabel}</span>
              </div>
            )}
            {amountPaise && (
              <div className="flex items-center justify-between">
                <span className="text-xs text-slate-400">Amount</span>
                <span className="font-mono-num text-lg font-bold text-emerald-400">
                  {formatPaiseToINR(amountPaise)}
                </span>
              </div>
            )}
            {idempotencyKey && (
              <div className="flex items-center justify-between text-[11px]">
                <span className="text-slate-500">Idempotency-Key</span>
                <span className="font-mono-num text-indigo-300">{shortUuid(idempotencyKey)}</span>
              </div>
            )}
          </div>
        )}

        {/* 6-Digit PIN Dots */}
        <div className="px-5 pt-5 pb-3">
          <p className="mb-3 text-center text-xs font-medium uppercase tracking-wider text-slate-400">
            Enter 6-Digit UPI MPIN
          </p>
          <div className="flex justify-center gap-2.5">
            {[0, 1, 2, 3, 4, 5].map((idx) => {
              const filled = idx < mpin.length;
              return (
                <div
                  key={idx}
                  className={`flex h-11 w-10 items-center justify-center rounded-xl border transition-all ${
                    filled
                      ? 'border-indigo-500 bg-indigo-500/15 shadow-[0_0_12px_rgba(99,102,241,0.25)]'
                      : 'border-[#1F2937] bg-[#0B0F19]'
                  }`}
                >
                  <div
                    className={`h-2.5 w-2.5 rounded-full transition-transform ${
                      filled ? 'scale-100 bg-indigo-400' : 'scale-75 bg-slate-700'
                    }`}
                  />
                </div>
              );
            })}
          </div>

          {error && (
            <div className="mt-3 flex items-start gap-2 rounded-xl border border-red-500/30 bg-red-500/10 p-2.5 text-xs text-red-300">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
              <div>
                <div className="font-mono-num font-semibold text-red-200">{error.code}</div>
                <div>{error.message}</div>
              </div>
            </div>
          )}
        </div>

        {/* Numeric Keypad */}
        <div className="grid grid-cols-3 gap-2 px-5 pb-4">
          {digits.map((d) => (
            <button
              key={d}
              type="button"
              onClick={() => appendDigit(d)}
              className="h-11 rounded-xl border border-[#1F2937] bg-[#0B0F19] font-mono-num text-base font-semibold text-slate-100 transition hover:border-slate-600 hover:bg-slate-800 active:scale-95"
            >
              {d}
            </button>
          ))}
          <button
            type="button"
            onClick={() => {
              setMpin('');
              setError(null);
            }}
            className="h-11 rounded-xl border border-[#1F2937] bg-[#0B0F19] text-xs font-medium text-slate-400 hover:bg-slate-800 hover:text-slate-200"
          >
            CLEAR
          </button>
          <button
            type="button"
            onClick={() => appendDigit('0')}
            className="h-11 rounded-xl border border-[#1F2937] bg-[#0B0F19] font-mono-num text-base font-semibold text-slate-100 transition hover:border-slate-600 hover:bg-slate-800 active:scale-95"
          >
            0
          </button>
          <button
            type="button"
            onClick={() => setMpin((prev) => prev.slice(0, -1))}
            className="flex h-11 items-center justify-center rounded-xl border border-[#1F2937] bg-[#0B0F19] text-slate-300 hover:bg-slate-800"
          >
            <Delete className="h-4 w-4" />
          </button>
        </div>

        {/* Actions */}
        <div className="space-y-2.5 border-t border-[#1F2937] bg-[#0B0F19]/60 px-5 py-4">
          <button
            type="button"
            disabled={submitting || simulating || mpin.length !== 6}
            onClick={handleSubmit}
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-indigo-600 py-2.5 text-sm font-semibold text-white transition hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-45"
          >
            <ShieldCheck className="h-4 w-4" />
            {submitting ? 'Verifying & Settling…' : 'Confirm with MPIN'}
          </button>

          {allowRaceSimulation && onSimulateRace && (
            <div className="rounded-xl border border-amber-500/25 bg-amber-500/5 p-2.5 space-y-2">
              <div className="flex items-center justify-between text-[11px]">
                <span className="font-semibold text-amber-300">Concurrency Stress Demo</span>
                <div className="flex rounded-lg border border-[#1F2937] bg-[#0B0F19] p-0.5">
                  <button
                    type="button"
                    onClick={() => setRaceMode('SAME_KEY')}
                    className={`rounded-md px-2 py-0.5 text-[10px] font-medium ${
                      raceMode === 'SAME_KEY' ? 'bg-indigo-600 text-white' : 'text-slate-400'
                    }`}
                  >
                    5× Same Key
                  </button>
                  <button
                    type="button"
                    onClick={() => setRaceMode('DISTINCT_KEYS')}
                    className={`rounded-md px-2 py-0.5 text-[10px] font-medium ${
                      raceMode === 'DISTINCT_KEYS' ? 'bg-indigo-600 text-white' : 'text-slate-400'
                    }`}
                  >
                    5× Distinct
                  </button>
                </div>
              </div>
              <button
                type="button"
                disabled={submitting || simulating || mpin.length !== 6}
                onClick={handleRace}
                className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/15 py-2 text-xs font-semibold text-amber-200 transition hover:bg-amber-500/25 disabled:cursor-not-allowed disabled:opacity-45"
              >
                <Zap className="h-3.5 w-3.5" />
                {simulating ? 'Firing 5 Concurrent Requests…' : 'Simulate Double-Tap / Race Condition (5×)'}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
