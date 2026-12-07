import React, { useCallback, useEffect, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import {
  AlertTriangle,
  ArrowDownLeft,
  CheckCircle2,
  Copy,
  QrCode,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Store,
  TrendingUp,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useXRay } from '../context/XRayContext';
import { api } from '../lib/api';
import { formatPaiseToINR, formatTimestamp, parseRupeesToPaise, shortUuid } from '../lib/money';
import SplitLayout from '../components/SplitLayout';

export default function MerchantPage() {
  const { user, activeAccount, refreshAccounts } = useAuth();
  const { addToast, inspectJournal, setDrawerOpen } = useXRay();

  const [dashboard, setDashboard] = useState(null);
  const [loading, setLoading] = useState(false);
  const [dashError, setDashError] = useState(null);

  // Dynamic QR Generator state
  const [amountRupees, setAmountRupees] = useState('');
  const [orderRef, setOrderRef] = useState(() => `ORD-${Math.random().toString(36).slice(2, 8).toUpperCase()}`);
  const [note, setNote] = useState('');
  const [generatedQr, setGeneratedQr] = useState(null);
  const [qrError, setQrError] = useState(null);
  const [tamperResult, setTamperResult] = useState(null);
  const [copiedUri, setCopiedUri] = useState(false);
  const [refundingId, setRefundingId] = useState(null);

  const loadDashboard = useCallback(async () => {
    if (!activeAccount?.id || user?.role !== 'MERCHANT') return;
    setLoading(true);
    setDashError(null);
    try {
      const { data } = await api.merchant.getDashboard(activeAccount.id);
      setDashboard(data);
    } catch (err) {
      setDashError(`${err.code}: ${err.message}`);
    } finally {
      setLoading(false);
    }
  }, [activeAccount?.id, user?.role]);

  useEffect(() => {
    loadDashboard();
  }, [loadDashboard]);

  const handleGenerateQr = async (e) => {
    e.preventDefault();
    setQrError(null);
    setTamperResult(null);
    try {
      const amountPaise = parseRupeesToPaise(amountRupees);
      const { data } = await api.qr.createMerchantDynamic({
        merchantAccountId: activeAccount.id,
        amountPaise: amountPaise.toString(),
        orderRef: orderRef.trim(),
        note: note.trim() || null,
        expiresInMinutes: 15,
      });
      setGeneratedQr(data);
      setOrderRef(`ORD-${Math.random().toString(36).slice(2, 8).toUpperCase()}`);
      addToast({
        title: 'HMAC-Signed Dynamic QR Created',
        message: `Order ${data.orderRef} signed for ${formatPaiseToINR(data.amountPaise)}.`,
        tone: 'emerald',
      });
    } catch (err) {
      setQrError(`${err.code}: ${err.message}`);
    }
  };

  const handleTamperTest = async () => {
    if (!generatedQr?.upiUri) return;
    setTamperResult(null);
    const tamperedUri = generatedQr.upiUri.replace(/am=\d+/, 'am=1');
    try {
      await api.qr.verify(tamperedUri);
      setTamperResult({ rejected: false, message: 'Unexpectedly accepted!' });
    } catch (err) {
      setTamperResult({
        rejected: true,
        code: err.code,
        message: err.message,
        tamperedUri,
      });
      setDrawerOpen(true);
    }
  };

  const handleRefund = async (journalId) => {
    if (!activeAccount?.id) return;
    setRefundingId(journalId);
    try {
      const { data } = await api.merchant.issueRefund({
        merchantAccountId: activeAccount.id,
        originalJournalId: journalId,
        reason: 'Merchant studio full refund',
      });
      await Promise.all([loadDashboard(), refreshAccounts()]);
      inspectJournal(data.journalId);
      setDrawerOpen(true);
      addToast({
        title: 'Full Refund Settled',
        message: `Immutable REVERSAL journal ${shortUuid(data.journalId)} created.`,
        tone: 'emerald',
      });
    } catch (err) {
      addToast({
        title: `Refund Failed (${err.code})`,
        message: err.message,
        tone: 'red',
      });
    } finally {
      setRefundingId(null);
    }
  };

  if (user?.role !== 'MERCHANT') {
    return (
      <SplitLayout>
        <div className="rounded-2xl border border-red-500/30 bg-[#111827] p-6 text-center space-y-2">
          <ShieldAlert className="mx-auto h-8 w-8 text-red-400" />
          <h2 className="text-base font-semibold text-white">Merchant Role Required</h2>
          <p className="text-xs text-slate-400">
            Current role is <code className="text-indigo-300">{user?.role}</code>. Register or sign in as a{' '}
            <code className="text-emerald-300">MERCHANT</code> to access Merchant Studio.
          </p>
        </div>
      </SplitLayout>
    );
  }

  return (
    <SplitLayout wideMain>
      <div className="space-y-4">
        {/* Header & Revenue Cards */}
        <section className="rounded-2xl border border-[#1F2937] bg-[#111827] p-5">
          <div className="mb-4 flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-indigo-500/15 text-indigo-400">
                <Store className="h-5 w-5" />
              </div>
              <div>
                <h1 className="text-base font-bold text-white">Merchant Studio</h1>
                <p className="font-mono-num text-[11px] text-slate-400">
                  {activeAccount?.primaryVpa} • {shortUuid(activeAccount?.id)}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={loadDashboard}
              className="inline-flex items-center gap-1 rounded-xl border border-[#1F2937] bg-[#0B0F19] px-3 py-1.5 text-xs text-slate-300 hover:border-indigo-500/40"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          </div>

          {dashError && (
            <div className="mb-3 rounded-xl border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-300">
              {dashError}
            </div>
          )}

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {[
              { label: "Today's Sales", val: dashboard?.todaySalesPaise || '0', sub: `${dashboard?.todayTransactionCount ?? 0} txns`, accent: 'text-emerald-400' },
              { label: '7-Day Revenue', val: dashboard?.last7DaysSalesPaise || '0', sub: 'QR Merchant', accent: 'text-indigo-300' },
              { label: '30-Day Revenue', val: dashboard?.last30DaysSalesPaise || '0', sub: 'QR Merchant', accent: 'text-slate-100' },
              { label: 'Current Balance', val: dashboard?.currentBalancePaise || activeAccount?.cachedBalancePaise || '0', sub: activeAccount?.status, accent: 'text-emerald-300' },
            ].map((c) => (
              <div key={c.label} className="rounded-xl border border-[#1F2937] bg-[#0B0F19] p-3">
                <div className="text-[11px] text-slate-400">{c.label}</div>
                <div className={`mt-1 font-mono-num text-base font-bold ${c.accent}`}>
                  {formatPaiseToINR(c.val)}
                </div>
                <div className="mt-0.5 text-[10px] text-slate-500">{c.sub}</div>
              </div>
            ))}
          </div>
        </section>

        {/* Dynamic Order QR Generator */}
        <section className="rounded-2xl border border-[#1F2937] bg-[#111827] p-5 space-y-4">
          <div className="flex items-center gap-2">
            <QrCode className="h-4 w-4 text-indigo-400" />
            <h2 className="text-sm font-semibold text-white">Dynamic Order QR Generator (HMAC-SHA256)</h2>
          </div>

          <form onSubmit={handleGenerateQr} className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <input
              type="text"
              required
              value={amountRupees}
              onChange={(e) => setAmountRupees(e.target.value)}
              placeholder="Amount ₹ (e.g. 150.00)"
              className="rounded-xl border border-[#1F2937] bg-[#0B0F19] px-3 py-2 font-mono-num text-sm text-slate-100 placeholder-slate-600 focus:border-indigo-500 focus:outline-none"
            />
            <input
              type="text"
              required
              value={orderRef}
              onChange={(e) => setOrderRef(e.target.value)}
              placeholder="Order Ref"
              className="rounded-xl border border-[#1F2937] bg-[#0B0F19] px-3 py-2 font-mono-num text-sm text-slate-100 placeholder-slate-600 focus:border-indigo-500 focus:outline-none"
            />
            <input
              type="text"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Order note (Masala Chai)"
              className="rounded-xl border border-[#1F2937] bg-[#0B0F19] px-3 py-2 text-sm text-slate-100 placeholder-slate-600 focus:border-indigo-500 focus:outline-none"
            />
            <button
              type="submit"
              className="sm:col-span-3 rounded-xl bg-indigo-600 py-2.5 text-sm font-semibold text-white hover:bg-indigo-500"
            >
              Generate Signed Dynamic QR
            </button>
          </form>

          {qrError && (
            <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-2.5 text-xs text-red-300">
              {qrError}
            </div>
          )}

          {generatedQr && (
            <div className="rounded-xl border border-indigo-500/30 bg-[#0B0F19] p-4 flex flex-col sm:flex-row gap-4 items-center">
              <div className="rounded-xl bg-white p-3 shrink-0">
                <QRCodeSVG value={generatedQr.upiUri} size={140} />
              </div>

              <div className="flex-1 min-w-0 space-y-2.5 w-full">
                <div className="flex items-center justify-between">
                  <span className="font-mono-num text-sm font-bold text-emerald-400">
                    {formatPaiseToINR(generatedQr.amountPaise)}
                  </span>
                  <span className="rounded bg-indigo-500/15 px-2 py-0.5 font-mono-num text-[11px] text-indigo-300">
                    {generatedQr.orderRef}
                  </span>
                </div>

                <div className="rounded-lg border border-[#1F2937] bg-[#111827] p-2 font-mono-num text-[10px] text-slate-300 break-all">
                  {generatedQr.upiUri}
                </div>

                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={async () => {
                      await navigator.clipboard.writeText(generatedQr.upiUri);
                      setCopiedUri(true);
                      setTimeout(() => setCopiedUri(false), 1500);
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[#1F2937] bg-[#111827] px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-indigo-500/40"
                  >
                    <Copy className="h-3.5 w-3.5" />
                    {copiedUri ? 'Copied!' : 'Copy Signed URI'}
                  </button>

                  <button
                    type="button"
                    onClick={handleTamperTest}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-xs font-semibold text-amber-300 hover:bg-amber-500/20"
                  >
                    <AlertTriangle className="h-3.5 w-3.5" />
                    Tamper Amount Test (am=1)
                  </button>
                </div>

                {tamperResult && (
                  <div
                    className={`rounded-lg border p-2.5 text-xs ${
                      tamperResult.rejected
                        ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-200'
                        : 'border-red-500/35 bg-red-500/10 text-red-200'
                    }`}
                  >
                    {tamperResult.rejected ? (
                      <div className="flex items-start gap-2">
                        <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                        <div>
                          <span className="font-semibold">Tamper Blocked!</span> Server returned{' '}
                          <code className="font-mono-num text-red-300">{tamperResult.code}</code>:{' '}
                          {tamperResult.message}
                        </div>
                      </div>
                    ) : (
                      tamperResult.message
                    )}
                  </div>
                )}
              </div>
            </div>
          )}
        </section>

        {/* Received Payments & One-Click Full Refund */}
        <section className="rounded-2xl border border-[#1F2937] bg-[#111827] p-5 space-y-3">
          <div className="flex items-center gap-2">
            <TrendingUp className="h-4 w-4 text-emerald-400" />
            <h2 className="text-sm font-semibold text-white">Received Payments & Reversals</h2>
          </div>

          {!dashboard?.recentPayments?.length ? (
            <p className="py-6 text-center text-xs text-slate-500">No merchant payments received yet.</p>
          ) : (
            <div className="space-y-2">
              {dashboard.recentPayments.map((p) => (
                <div
                  key={p.entryId}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#1F2937] bg-[#0B0F19] px-3.5 py-2.5"
                >
                  <button
                    type="button"
                    onClick={() => {
                      inspectJournal(p.journalId);
                      setDrawerOpen(true);
                    }}
                    className="flex items-center gap-2.5 text-left min-w-0"
                  >
                    <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-emerald-500/15 text-emerald-400">
                      <ArrowDownLeft className="h-4 w-4" />
                    </div>
                    <div className="min-w-0">
                      <div className="truncate text-xs font-medium text-slate-100">
                        {p.referenceNote || p.type}
                      </div>
                      <div className="font-mono-num text-[10px] text-slate-500">
                        {shortUuid(p.journalId)} • {p.status} • {formatTimestamp(p.createdAt)}
                      </div>
                    </div>
                  </button>

                  <div className="flex items-center gap-3">
                    <span className="font-mono-num text-sm font-bold text-emerald-400">
                      +{formatPaiseToINR(p.amountPaise)}
                    </span>
                    <button
                      type="button"
                      disabled={p.status === 'REVERSED' || refundingId === p.journalId}
                      onClick={() => handleRefund(p.journalId)}
                      className="inline-flex items-center gap-1 rounded-lg border border-red-500/35 bg-red-500/10 px-2.5 py-1.5 text-xs font-semibold text-red-300 hover:bg-red-500/20 disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      {p.status === 'REVERSED'
                        ? 'Reversed'
                        : refundingId === p.journalId
                        ? 'Refunding…'
                        : 'Issue Full Refund'}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </SplitLayout>
  );
}
