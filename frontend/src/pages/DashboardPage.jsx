import React, { useCallback, useEffect, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  AtSign,
  CheckCircle2,
  Clock,
  Copy,
  HandCoins,
  KeyRound,
  Lock,
  QrCode,
  ReceiptText,
  RefreshCw,
  Search,
  Send,
  ShieldCheck,
  Snowflake,
  Star,
  Trash2,
  Unlock,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useXRay } from '../context/XRayContext';
import { api } from '../lib/api';
import {
  formatPaiseToINR,
  formatSignedPaiseToINR,
  formatTimestamp,
  parseRupeesToPaise,
  shortUuid,
} from '../lib/money';
import SplitLayout from '../components/SplitLayout';
import MpinModal from '../components/MpinModal';
import PaymentReceiptModal from '../components/PaymentReceiptModal';

function CountdownBadge({ expiresAt }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  const diffMs = Math.max(0, new Date(expiresAt).getTime() - now);
  const mins = Math.floor(diffMs / 60000);
  const secs = Math.floor((diffMs % 60000) / 1000);
  return (
    <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 font-mono-num text-[10px] text-amber-300">
      <Clock className="h-3 w-3" />
      {diffMs === 0 ? 'EXPIRED' : `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`}
    </span>
  );
}

export default function DashboardPage() {
  const { user, activeAccount, refreshAccounts } = useAuth();
  const { addToast, inspectJournal, recordRaceSimulation, setDrawerOpen } = useXRay();

  const [activeTab, setActiveTab] = useState('PAY'); // 'PAY' | 'QR' | 'COLLECT' | 'VPA' | 'PASSBOOK'
  const [copiedVpa, setCopiedVpa] = useState(false);

  // Pay VPA / Phone state
  const [payMode, setPayMode] = useState('VPA'); // 'VPA' | 'PHONE'
  const [recipientInput, setRecipientInput] = useState('');
  const [verifiedRecipient, setVerifiedRecipient] = useState(null);
  const [verifyingRecipient, setVerifyingRecipient] = useState(false);
  const [recipientError, setRecipientError] = useState(null);
  const [payAmountRupees, setPayAmountRupees] = useState('');
  const [payNote, setPayNote] = useState('');
  const [payFormError, setPayFormError] = useState(null);

  // QR Scan / Paste state
  const [qrInput, setQrInput] = useState('');
  const [qrVerification, setQrVerification] = useState(null);
  const [qrVerifyError, setQrVerifyError] = useState(null);
  const [qrCustomRupees, setQrCustomRupees] = useState('');
  const [verifyingQr, setVerifyingQr] = useState(false);

  // Collect state
  const [collectPayerVpa, setCollectPayerVpa] = useState('');
  const [collectRupees, setCollectRupees] = useState('');
  const [collectNote, setCollectNote] = useState('');
  const [incomingCollects, setIncomingCollects] = useState([]);
  const [outgoingCollects, setOutgoingCollects] = useState([]);
  const [collectError, setCollectError] = useState(null);

  // My QR & VPA Manager state
  const [personalQr, setPersonalQr] = useState(null);
  const [vpas, setVpas] = useState([]);
  const [newVpaHandle, setNewVpaHandle] = useState('');
  const [vpaError, setVpaError] = useState(null);

  // Passbook / Statements state
  const [statements, setStatements] = useState([]);
  const [stmtCursor, setStmtCursor] = useState(null);
  const [stmtHasMore, setStmtHasMore] = useState(false);
  const [stmtDirection, setStmtDirection] = useState(''); // '' | 'CREDIT' | 'DEBIT'
  const [stmtSearch, setStmtSearch] = useState('');
  const [loadingStmts, setLoadingStmts] = useState(false);

  // Reset MPIN modal state
  const [showResetMpin, setShowResetMpin] = useState(false);
  const [resetPwd, setResetPwd] = useState('');
  const [resetNewMpin, setResetNewMpin] = useState('');
  const [resetMsg, setResetMsg] = useState(null);

  // MPIN Modal & Receipt Modal state
  const [mpinIntent, setMpinIntent] = useState(null);
  const [receipt, setReceipt] = useState(null);

  const loadCollects = useCallback(async () => {
    try {
      const [inc, out] = await Promise.all([api.collect.listIncoming(), api.collect.listOutgoing()]);
      setIncomingCollects(inc.data.collectRequests || []);
      setOutgoingCollects(out.data.collectRequests || []);
    } catch {
      // ignore
    }
  }, []);

  const loadVpaAndQr = useCallback(async () => {
    try {
      const [vpaRes, qrRes] = await Promise.all([
        api.vpa.list(),
        api.qr.getPersonal().catch(() => ({ data: null })),
      ]);
      setVpas(vpaRes.data.vpas || []);
      setPersonalQr(qrRes.data);
    } catch {
      // ignore
    }
  }, []);

  const loadStatements = useCallback(
    async ({ reset = true, cursor = null } = {}) => {
      if (!activeAccount?.id) return;
      setLoadingStmts(true);
      try {
        const { data } = await api.statements.getCursor(activeAccount.id, {
          limit: 10,
          direction: stmtDirection,
          searchNote: stmtSearch,
          cursorCreatedAt: cursor?.cursorCreatedAt,
          cursorId: cursor?.cursorId,
        });
        setStatements((prev) => (reset ? data.entries : [...prev, ...data.entries]));
        setStmtCursor(data.nextCursor);
        setStmtHasMore(data.hasMore);
      } catch {
        // ignore
      } finally {
        setLoadingStmts(false);
      }
    },
    [activeAccount?.id, stmtDirection, stmtSearch]
  );

  useEffect(() => {
    loadCollects();
    loadVpaAndQr();
  }, [loadCollects, loadVpaAndQr]);

  useEffect(() => {
    if (activeTab === 'PASSBOOK') {
      loadStatements({ reset: true });
    }
  }, [activeTab, loadStatements]);

  const copyVpa = async (text) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedVpa(true);
      setTimeout(() => setCopiedVpa(false), 1800);
    } catch {
      // ignore
    }
  };

  const handleVerifyRecipient = async () => {
    setRecipientError(null);
    setVerifiedRecipient(null);
    if (!recipientInput.trim()) return;
    setVerifyingRecipient(true);
    try {
      const { data } = await api.accounts.resolveDirectory(
        payMode === 'VPA' ? { handle: recipientInput.trim() } : { phone: recipientInput.trim() }
      );
      setVerifiedRecipient(data);
    } catch (err) {
      setRecipientError(`${err.code}: ${err.message}`);
    } finally {
      setVerifyingRecipient(false);
    }
  };

  const startPayIntent = (e) => {
    e.preventDefault();
    setPayFormError(null);
    if (!activeAccount?.id) return;
    try {
      const amountPaise = parseRupeesToPaise(payAmountRupees);
      const cleanRecipient = recipientInput.trim();
      if (!cleanRecipient) {
        setPayFormError(`Enter recipient ${payMode === 'VPA' ? 'VPA' : 'phone number'}.`);
        return;
      }
      const idempotencyKey = crypto.randomUUID();
      setMpinIntent({
        type: payMode === 'VPA' ? 'PAY_VPA' : 'PAY_PHONE',
        title: `Pay via ${payMode}`,
        subtitle: verifiedRecipient?.fullName || cleanRecipient,
        recipientLabel: verifiedRecipient ? `${verifiedRecipient.fullName} (${verifiedRecipient.handle})` : cleanRecipient,
        amountPaise: amountPaise.toString(),
        idempotencyKey,
        allowRaceSimulation: true,
        payload:
          payMode === 'VPA'
            ? {
                senderAccountId: activeAccount.id,
                receiverVpa: cleanRecipient,
                amountPaise: amountPaise.toString(),
                note: payNote.trim() || null,
              }
            : {
                senderAccountId: activeAccount.id,
                receiverPhone: cleanRecipient,
                amountPaise: amountPaise.toString(),
                note: payNote.trim() || null,
              },
      });
    } catch (err) {
      setPayFormError(err.message);
    }
  };

  const handleVerifyQr = async (e) => {
    e.preventDefault();
    setQrVerifyError(null);
    setQrVerification(null);
    if (!qrInput.trim()) return;
    setVerifyingQr(true);
    try {
      const { data } = await api.qr.verify(qrInput.trim());
      setQrVerification(data);
    } catch (err) {
      setQrVerifyError({ code: err.code, message: err.message });
    } finally {
      setVerifyingQr(false);
    }
  };

  const startQrPayIntent = () => {
    if (!qrVerification || !activeAccount?.id) return;
    setQrVerifyError(null);
    try {
      const amountPaise =
        qrVerification.mode === 'DYNAMIC' || qrVerification.amountPaise
          ? BigInt(qrVerification.amountPaise)
          : parseRupeesToPaise(qrCustomRupees);

      const idempotencyKey = crypto.randomUUID();
      setMpinIntent({
        type: 'PAY_QR',
        title: `Pay ${qrVerification.mode} QR`,
        subtitle: qrVerification.merchantVpa,
        recipientLabel: qrVerification.merchantVpa,
        amountPaise: amountPaise.toString(),
        idempotencyKey,
        allowRaceSimulation: true,
        payload: {
          senderAccountId: activeAccount.id,
          upiUri: qrInput.trim(),
          customAmountPaise: qrVerification.mode === 'STATIC' && !qrVerification.amountPaise ? amountPaise.toString() : null,
          note: qrVerification.note || null,
        },
      });
    } catch (err) {
      setQrVerifyError({ code: 'INVALID_AMOUNT', message: err.message });
    }
  };

  const handleMpinConfirm = async (mpin) => {
    if (!mpinIntent) return;
    let res;
    if (mpinIntent.type === 'PAY_VPA') {
      res = await api.payments.payByVpa({ ...mpinIntent.payload, mpin }, mpinIntent.idempotencyKey);
    } else if (mpinIntent.type === 'PAY_PHONE') {
      res = await api.payments.payByPhone({ ...mpinIntent.payload, mpin }, mpinIntent.idempotencyKey);
    } else if (mpinIntent.type === 'PAY_QR') {
      res = await api.payments.payByQr({ ...mpinIntent.payload, mpin }, mpinIntent.idempotencyKey);
    } else if (mpinIntent.type === 'APPROVE_COLLECT') {
      res = await api.collect.approve(mpinIntent.collectId, mpin, mpinIntent.idempotencyKey);
    } else if (mpinIntent.type === 'FREEZE_TOGGLE') {
      if (mpinIntent.freeze) {
        await api.accounts.freeze(activeAccount.id, { mpin, reason: 'User initiated self-freeze' });
      } else {
        await api.accounts.unfreeze(activeAccount.id, { mpin, reason: 'User initiated unfreeze' });
      }
      await refreshAccounts();
      setMpinIntent(null);
      addToast({
        title: mpinIntent.freeze ? 'Account Frozen' : 'Account Unfrozen',
        message: `Account status updated to ${mpinIntent.freeze ? 'SUSPENDED' : 'ACTIVE'}.`,
        tone: mpinIntent.freeze ? 'red' : 'emerald',
      });
      return;
    }

    await refreshAccounts();
    loadCollects();
    if (activeTab === 'PASSBOOK') loadStatements({ reset: true });

    const transferData = mpinIntent.type === 'APPROVE_COLLECT' ? res.data.transfer : res.data;
    setMpinIntent(null);
    setReceipt({
      ...transferData,
      idempotencyKey: mpinIntent.idempotencyKey,
      replayed: res.replayed,
      replayMeta: mpinIntent,
      mpinUsed: mpin,
    });
  };

  const handleSimulateRace = async (mpin, mode) => {
    if (!mpinIntent) return;
    const t0 = performance.now();
    const fireOne = async (idx) => {
      const key = mode === 'SAME_KEY' ? mpinIntent.idempotencyKey : crypto.randomUUID();
      const s0 = performance.now();
      try {
        let res;
        if (mpinIntent.type === 'PAY_VPA') {
          res = await api.payments.payByVpa({ ...mpinIntent.payload, mpin }, key);
        } else if (mpinIntent.type === 'PAY_PHONE') {
          res = await api.payments.payByPhone({ ...mpinIntent.payload, mpin }, key);
        } else {
          res = await api.payments.payByQr({ ...mpinIntent.payload, mpin }, key);
        }
        return {
          idx,
          status: res.status,
          code: 'COMPLETED',
          replayed: res.replayed,
          journalId: res.data.journalId,
          durationMs: Math.round(performance.now() - s0),
        };
      } catch (err) {
        return {
          idx,
          status: err.status || 500,
          code: err.code,
          replayed: err.replayed,
          journalId: null,
          durationMs: Math.round(performance.now() - s0),
        };
      }
    };

    const responses = await Promise.all([0, 1, 2, 3, 4].map(fireOne));
    const totalMs = Math.round(performance.now() - t0);
    const successCount = responses.filter((r) => r.status >= 200 && r.status < 300 && !r.replayed).length;
    const replayCount = responses.filter((r) => r.replayed).length;
    const conflictCount = responses.filter((r) => r.status === 409).length;

    const summary =
      mode === 'SAME_KEY'
        ? `5 concurrent requests with IDENTICAL Idempotency-Key: ${successCount} fresh execution, ${conflictCount} locked (409), ${replayCount} cached replay(s). Account debited AT MOST ONCE.`
        : `5 concurrent requests with DISTINCT keys: ${successCount} settled under PostgreSQL FOR NO KEY UPDATE row locks; remaining requests blocked cleanly if funds/QR exhausted.`;

    recordRaceSimulation({ mode, totalMs, summary, responses });
    await refreshAccounts();
    setMpinIntent(null);
    addToast({
      title: '5× Concurrency Simulation Complete',
      message: summary,
      tone: 'indigo',
    });
  };

  const handleReplayReceipt = async (rec) => {
    if (!rec?.replayMeta || !rec?.mpinUsed) return;
    const meta = rec.replayMeta;
    let res;
    if (meta.type === 'PAY_VPA') {
      res = await api.payments.payByVpa({ ...meta.payload, mpin: rec.mpinUsed }, rec.idempotencyKey);
    } else if (meta.type === 'PAY_PHONE') {
      res = await api.payments.payByPhone({ ...meta.payload, mpin: rec.mpinUsed }, rec.idempotencyKey);
    } else if (meta.type === 'PAY_QR') {
      res = await api.payments.payByQr({ ...meta.payload, mpin: rec.mpinUsed }, rec.idempotencyKey);
    } else {
      return;
    }
    const transferData = res.data;
    setReceipt({
      ...transferData,
      idempotencyKey: rec.idempotencyKey,
      replayed: res.replayed,
      replayMeta: meta,
      mpinUsed: rec.mpinUsed,
    });
    await refreshAccounts();
  };

  const handleSendCollect = async (e) => {
    e.preventDefault();
    setCollectError(null);
    try {
      const amountPaise = parseRupeesToPaise(collectRupees);
      await api.collect.create({
        requesterAccountId: activeAccount?.id,
        payerVpa: collectPayerVpa.trim(),
        amountPaise: amountPaise.toString(),
        note: collectNote.trim() || null,
      });
      setCollectPayerVpa('');
      setCollectRupees('');
      setCollectNote('');
      await loadCollects();
      addToast({
        title: 'Collect Request Sent',
        message: '15-minute payment intent created.',
        tone: 'indigo',
      });
    } catch (err) {
      setCollectError(`${err.code}: ${err.message}`);
    }
  };

  const handleAddSecondaryVpa = async (e) => {
    e.preventDefault();
    setVpaError(null);
    if (!activeAccount?.id || !newVpaHandle.trim()) return;
    try {
      const handle = newVpaHandle.includes('@') ? newVpaHandle.trim() : `${newVpaHandle.trim()}@mudhra`;
      await api.vpa.create({ accountId: activeAccount.id, handle });
      setNewVpaHandle('');
      await loadVpaAndQr();
      await refreshAccounts();
    } catch (err) {
      setVpaError(`${err.code}: ${err.message}`);
    }
  };

  const handleResetMpinSubmit = async (e) => {
    e.preventDefault();
    setResetMsg(null);
    try {
      const { data } = await api.auth.resetMpin({ currentPassword: resetPwd, newMpin: resetNewMpin });
      setResetPwd('');
      setResetNewMpin('');
      setShowResetMpin(false);
      await refreshAccounts();
      addToast({
        title: 'MPIN Reset Successful',
        message:
          data.unfrozenAccountIds?.length > 0
            ? 'MPIN updated and locked account unfrozen to ACTIVE.'
            : 'Your 6-digit MPIN has been updated.',
        tone: 'emerald',
      });
    } catch (err) {
      setResetMsg(`${err.code}: ${err.message}`);
    }
  };

  const pendingIncoming = incomingCollects.filter((c) => c.status === 'PENDING');
  const isFrozen = activeAccount && activeAccount.status !== 'ACTIVE';

  return (
    <SplitLayout>
      <div className="space-y-4">
        {/* Balance Card */}
        <section className="relative overflow-hidden rounded-2xl border border-[#1F2937] bg-gradient-to-br from-[#111827] via-[#111827] to-indigo-950/30 p-5 shadow-xl">
          <div className="flex items-start justify-between gap-3">
            <div>
              <span className="text-[11px] font-medium uppercase tracking-wider text-slate-400">
                {activeAccount?.type || 'USER_SAVINGS'} • {shortUuid(activeAccount?.id)}
              </span>
              <div className="mt-1 font-mono-num text-3xl font-bold tracking-tight text-white">
                {formatPaiseToINR(activeAccount?.cachedBalancePaise || '0')}
              </div>
            </div>

            <span
              className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 font-mono-num text-[11px] font-semibold ${
                isFrozen
                  ? 'border-red-500/40 bg-red-500/15 text-red-300'
                  : 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
              }`}
            >
              {isFrozen ? <Lock className="h-3 w-3" /> : <ShieldCheck className="h-3 w-3" />}
              {activeAccount?.status || 'ACTIVE'}
            </span>
          </div>

          <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-[#1F2937] pt-3.5">
            <button
              type="button"
              onClick={() => activeAccount?.primaryVpa && copyVpa(activeAccount.primaryVpa)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-indigo-500/30 bg-indigo-500/10 px-3 py-1.5 font-mono-num text-xs font-medium text-indigo-300 hover:bg-indigo-500/20"
            >
              <AtSign className="h-3.5 w-3.5" />
              {activeAccount?.primaryVpa || 'Loading VPA…'}
              <Copy className="h-3 w-3 opacity-75" />
              {copiedVpa && <span className="text-[10px] text-emerald-400">Copied</span>}
            </button>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setShowResetMpin((v) => !v)}
                className="inline-flex items-center gap-1 rounded-xl border border-[#1F2937] bg-[#0B0F19] px-2.5 py-1.5 text-xs text-slate-300 hover:border-slate-600"
              >
                <KeyRound className="h-3.5 w-3.5 text-indigo-400" />
                Reset MPIN
              </button>

              <button
                type="button"
                disabled={!activeAccount || activeAccount.status === 'FROZEN_MPIN_LOCKED'}
                onClick={() =>
                  setMpinIntent({
                    type: 'FREEZE_TOGGLE',
                    freeze: !isFrozen,
                    title: isFrozen ? 'Unfreeze Account' : 'Freeze Account',
                    subtitle: 'Authorizes account lifecycle status change',
                    allowRaceSimulation: false,
                  })
                }
                className={`inline-flex items-center gap-1 rounded-xl border px-2.5 py-1.5 text-xs font-medium transition disabled:opacity-40 ${
                  isFrozen
                    ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20'
                    : 'border-red-500/30 bg-red-500/10 text-red-300 hover:bg-red-500/20'
                }`}
              >
                {isFrozen ? <Unlock className="h-3.5 w-3.5" /> : <Snowflake className="h-3.5 w-3.5" />}
                {isFrozen ? 'Unfreeze' : 'Freeze'}
              </button>
            </div>
          </div>

          {activeAccount?.status === 'FROZEN_MPIN_LOCKED' && (
            <div className="mt-3 rounded-xl border border-red-500/30 bg-red-500/10 p-2.5 text-xs text-red-200">
              Account locked for 24h after 3 wrong MPIN attempts. Use <strong>Reset MPIN</strong> with your login password to unlock immediately.
            </div>
          )}

          {showResetMpin && (
            <form onSubmit={handleResetMpinSubmit} className="mt-3 rounded-xl border border-[#1F2937] bg-[#0B0F19] p-3 space-y-2.5">
              <div className="text-xs font-semibold text-slate-200">Reset 6-Digit MPIN (Unlocks MPIN Lockout)</div>
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="password"
                  required
                  value={resetPwd}
                  onChange={(e) => setResetPwd(e.target.value)}
                  placeholder="Login Password"
                  className="rounded-lg border border-[#1F2937] bg-[#111827] px-2.5 py-1.5 text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
                />
                <input
                  type="password"
                  required
                  maxLength={6}
                  minLength={6}
                  value={resetNewMpin}
                  onChange={(e) => setResetNewMpin(e.target.value.replace(/\D/g, ''))}
                  placeholder="New 6-digit MPIN"
                  className="rounded-lg border border-[#1F2937] bg-[#111827] px-2.5 py-1.5 font-mono-num text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
                />
              </div>
              {resetMsg && <div className="text-[11px] text-red-400">{resetMsg}</div>}
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowResetMpin(false)}
                  className="rounded-lg px-2.5 py-1 text-xs text-slate-400 hover:text-slate-200"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="rounded-lg bg-indigo-600 px-3 py-1 text-xs font-semibold text-white hover:bg-indigo-500"
                >
                  Update MPIN
                </button>
              </div>
            </form>
          )}
        </section>

        {/* Incoming Collect Requests Banner */}
        {pendingIncoming.length > 0 && (
          <section className="rounded-2xl border border-amber-500/35 bg-amber-500/5 p-4 space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wider text-amber-300">
                Incoming Money Requests ({pendingIncoming.length})
              </span>
            </div>
            {pendingIncoming.map((reqItem) => (
              <div
                key={reqItem.id}
                className="flex flex-col gap-2.5 rounded-xl border border-[#1F2937] bg-[#111827] p-3"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="text-xs font-semibold text-slate-100">{reqItem.requesterVpa}</div>
                    {reqItem.note && <div className="text-[11px] text-slate-400">{reqItem.note}</div>}
                  </div>
                  <div className="text-right">
                    <div className="font-mono-num text-base font-bold text-amber-300">
                      {formatPaiseToINR(reqItem.amountPaise)}
                    </div>
                    <CountdownBadge expiresAt={reqItem.expiresAt} />
                  </div>
                </div>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      setMpinIntent({
                        type: 'APPROVE_COLLECT',
                        collectId: reqItem.id,
                        title: 'Approve Collect Request',
                        subtitle: `From ${reqItem.requesterVpa}`,
                        recipientLabel: reqItem.requesterVpa,
                        amountPaise: reqItem.amountPaise,
                        idempotencyKey: crypto.randomUUID(),
                        allowRaceSimulation: false,
                      })
                    }
                    className="flex-1 rounded-lg bg-emerald-600 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500"
                  >
                    Approve (MPIN)
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      await api.collect.decline(reqItem.id);
                      loadCollects();
                    }}
                    className="flex-1 rounded-lg border border-[#1F2937] bg-[#0B0F19] py-1.5 text-xs font-medium text-slate-300 hover:border-red-500/40 hover:text-red-300"
                  >
                    Decline
                  </button>
                </div>
              </div>
            ))}
          </section>
        )}

        {/* Quick Actions Grid */}
        <section className="grid grid-cols-5 gap-1.5 rounded-2xl border border-[#1F2937] bg-[#111827] p-1.5">
          {[
            { id: 'PAY', label: 'Pay UPI', icon: Send },
            { id: 'QR', label: 'Scan QR', icon: QrCode },
            { id: 'COLLECT', label: 'Request', icon: HandCoins },
            { id: 'VPA', label: 'My QR', icon: AtSign },
            { id: 'PASSBOOK', label: 'Passbook', icon: ReceiptText },
          ].map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`flex flex-col items-center justify-center gap-1 rounded-xl py-2.5 text-[11px] font-medium transition ${
                  active
                    ? 'bg-indigo-600 text-white shadow-sm'
                    : 'text-slate-400 hover:bg-[#0B0F19] hover:text-slate-200'
                }`}
              >
                <Icon className="h-4 w-4" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </section>

        {/* Active Tab Card */}
        <section className="rounded-2xl border border-[#1F2937] bg-[#111827] p-5 shadow-lg">
          {/* 1. PAY VPA / PHONE */}
          {activeTab === 'PAY' && (
            <form onSubmit={startPayIntent} className="space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold text-white">Send Money via UPI</h2>
                <div className="flex rounded-lg border border-[#1F2937] bg-[#0B0F19] p-0.5 text-[11px]">
                  <button
                    type="button"
                    onClick={() => {
                      setPayMode('VPA');
                      setVerifiedRecipient(null);
                      setRecipientError(null);
                    }}
                    className={`rounded-md px-2.5 py-1 font-medium ${
                      payMode === 'VPA' ? 'bg-indigo-600 text-white' : 'text-slate-400'
                    }`}
                  >
                    VPA
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setPayMode('PHONE');
                      setVerifiedRecipient(null);
                      setRecipientError(null);
                    }}
                    className={`rounded-md px-2.5 py-1 font-medium ${
                      payMode === 'PHONE' ? 'bg-indigo-600 text-white' : 'text-slate-400'
                    }`}
                  >
                    Phone
                  </button>
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs text-slate-400">
                  {payMode === 'VPA' ? 'Recipient VPA Handle' : 'Recipient 10-Digit Phone'}
                </label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={recipientInput}
                    onChange={(e) => {
                      setRecipientInput(e.target.value);
                      setVerifiedRecipient(null);
                      setRecipientError(null);
                    }}
                    placeholder={payMode === 'VPA' ? 'rahul@mudhra' : '9876543210'}
                    className="flex-1 rounded-xl border border-[#1F2937] bg-[#0B0F19] px-3 py-2.5 font-mono-num text-sm text-slate-100 placeholder-slate-600 focus:border-indigo-500 focus:outline-none"
                  />
                  <button
                    type="button"
                    disabled={verifyingRecipient || !recipientInput.trim()}
                    onClick={handleVerifyRecipient}
                    className="rounded-xl border border-indigo-500/40 bg-indigo-500/15 px-3 text-xs font-semibold text-indigo-300 hover:bg-indigo-500/25 disabled:opacity-45"
                  >
                    {verifyingRecipient ? 'Checking…' : 'Verify'}
                  </button>
                </div>

                {verifiedRecipient && (
                  <div className="mt-2 flex items-center justify-between rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs">
                    <div className="flex items-center gap-2">
                      <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                      <div>
                        <div className="font-semibold text-emerald-200">{verifiedRecipient.fullName}</div>
                        <div className="font-mono-num text-[11px] text-emerald-300/80">
                          {verifiedRecipient.handle || 'Phone-linked account'}
                        </div>
                      </div>
                    </div>
                    <span className="rounded bg-emerald-500/20 px-1.5 py-0.5 font-mono-num text-[10px] font-semibold text-emerald-300">
                      {verifiedRecipient.accountStatus}
                    </span>
                  </div>
                )}

                {recipientError && (
                  <div className="mt-2 rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300">
                    {recipientError}
                  </div>
                )}
              </div>

              <div>
                <label className="mb-1 block text-xs text-slate-400">Amount (₹)</label>
                <div className="relative">
                  <span className="absolute left-3.5 top-1/2 -translate-y-1/2 font-mono-num text-lg font-bold text-slate-400">
                    ₹
                  </span>
                  <input
                    type="text"
                    inputMode="decimal"
                    value={payAmountRupees}
                    onChange={(e) => setPayAmountRupees(e.target.value)}
                    placeholder="250.00"
                    className="w-full rounded-xl border border-[#1F2937] bg-[#0B0F19] py-2.5 pl-9 pr-3 font-mono-num text-lg font-bold text-slate-100 placeholder-slate-600 focus:border-indigo-500 focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs text-slate-400">Note (Optional)</label>
                <input
                  type="text"
                  maxLength={200}
                  value={payNote}
                  onChange={(e) => setPayNote(e.target.value)}
                  placeholder="Dinner split / Chai"
                  className="w-full rounded-xl border border-[#1F2937] bg-[#0B0F19] px-3 py-2 text-sm text-slate-100 placeholder-slate-600 focus:border-indigo-500 focus:outline-none"
                />
              </div>

              {payFormError && (
                <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-2.5 text-xs text-red-300">
                  {payFormError}
                </div>
              )}

              <button
                type="submit"
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-indigo-600 py-2.5 text-sm font-semibold text-white hover:bg-indigo-500"
              >
                <Send className="h-4 w-4" />
                Proceed to MPIN Authorization
              </button>
            </form>
          )}

          {/* 2. SCAN / PASTE QR */}
          {activeTab === 'QR' && (
            <div className="space-y-4">
              <div>
                <h2 className="text-sm font-semibold text-white">Scan / Verify Mudhra QR URI</h2>
                <p className="mt-0.5 text-xs text-slate-400">
                  Paste any <code className="text-indigo-300">mudhra://pay?...</code> payload to validate its HMAC-SHA256 signature.
                </p>
              </div>

              <form onSubmit={handleVerifyQr} className="space-y-3">
                <textarea
                  rows={3}
                  value={qrInput}
                  onChange={(e) => {
                    setQrInput(e.target.value);
                    setQrVerification(null);
                    setQrVerifyError(null);
                  }}
                  placeholder="mudhra://pay?pa=merchant@mudhra&am=15000&tr=ORD-101&exp=...&mode=DYNAMIC&sig=..."
                  className="w-full rounded-xl border border-[#1F2937] bg-[#0B0F19] p-3 font-mono-num text-xs text-slate-100 placeholder-slate-600 focus:border-indigo-500 focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={verifyingQr || !qrInput.trim()}
                  className="w-full rounded-xl border border-indigo-500/40 bg-indigo-500/15 py-2 text-xs font-semibold text-indigo-300 hover:bg-indigo-500/25 disabled:opacity-45"
                >
                  {verifyingQr ? 'Verifying Signature…' : 'Verify QR Payload (HMAC-SHA256)'}
                </button>
              </form>

              {qrVerifyError && (
                <div className="flex items-start gap-2 rounded-xl border border-red-500/40 bg-red-500/10 p-3 text-xs text-red-200">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
                  <div>
                    <div className="font-mono-num font-bold text-red-300">
                      TAMPERED / REJECTED ({qrVerifyError.code})
                    </div>
                    <div>{qrVerifyError.message}</div>
                  </div>
                </div>
              )}

              {qrVerification && (
                <div className="rounded-xl border border-emerald-500/35 bg-emerald-500/5 p-3.5 space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/20 px-2.5 py-0.5 font-mono-num text-[11px] font-bold text-emerald-300">
                      <ShieldCheck className="h-3.5 w-3.5" />
                      {qrVerification.mode === 'DYNAMIC' ? 'VALID HMAC-SHA256' : 'VALID STATIC QR'}
                    </span>
                    <span className="font-mono-num text-xs text-slate-300">{qrVerification.merchantVpa}</span>
                  </div>

                  {qrVerification.amountPaise ? (
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-slate-400">Signed Order Amount</span>
                      <span className="font-mono-num text-lg font-bold text-emerald-300">
                        {formatPaiseToINR(qrVerification.amountPaise)}
                      </span>
                    </div>
                  ) : (
                    <div>
                      <label className="mb-1 block text-xs text-slate-400">Enter Custom Amount (₹)</label>
                      <input
                        type="text"
                        value={qrCustomRupees}
                        onChange={(e) => setQrCustomRupees(e.target.value)}
                        placeholder="100.00"
                        className="w-full rounded-lg border border-[#1F2937] bg-[#0B0F19] px-3 py-2 font-mono-num text-sm text-slate-100 focus:border-indigo-500 focus:outline-none"
                      />
                    </div>
                  )}

                  {qrVerification.orderRef && (
                    <div className="flex justify-between text-xs">
                      <span className="text-slate-400">Order Ref</span>
                      <span className="font-mono-num text-slate-200">{qrVerification.orderRef}</span>
                    </div>
                  )}

                  <button
                    type="button"
                    onClick={startQrPayIntent}
                    className="w-full rounded-xl bg-emerald-600 py-2.5 text-sm font-semibold text-white hover:bg-emerald-500"
                  >
                    Pay Verified QR with MPIN
                  </button>
                </div>
              )}
            </div>
          )}

          {/* 3. REQUEST MONEY (COLLECT) */}
          {activeTab === 'COLLECT' && (
            <div className="space-y-4">
              <form onSubmit={handleSendCollect} className="space-y-3">
                <h2 className="text-sm font-semibold text-white">Request Money (15m Intent)</h2>
                <input
                  type="text"
                  required
                  value={collectPayerVpa}
                  onChange={(e) => setCollectPayerVpa(e.target.value)}
                  placeholder="Payer VPA (e.g. ananya@mudhra)"
                  className="w-full rounded-xl border border-[#1F2937] bg-[#0B0F19] px-3 py-2.5 font-mono-num text-sm text-slate-100 placeholder-slate-600 focus:border-indigo-500 focus:outline-none"
                />
                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="text"
                    required
                    value={collectRupees}
                    onChange={(e) => setCollectRupees(e.target.value)}
                    placeholder="Amount ₹"
                    className="rounded-xl border border-[#1F2937] bg-[#0B0F19] px-3 py-2 font-mono-num text-sm text-slate-100 placeholder-slate-600 focus:border-indigo-500 focus:outline-none"
                  />
                  <input
                    type="text"
                    value={collectNote}
                    onChange={(e) => setCollectNote(e.target.value)}
                    placeholder="Note (Rent share)"
                    className="rounded-xl border border-[#1F2937] bg-[#0B0F19] px-3 py-2 text-sm text-slate-100 placeholder-slate-600 focus:border-indigo-500 focus:outline-none"
                  />
                </div>
                {collectError && (
                  <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-2 text-xs text-red-300">
                    {collectError}
                  </div>
                )}
                <button
                  type="submit"
                  className="w-full rounded-xl bg-indigo-600 py-2 text-xs font-semibold text-white hover:bg-indigo-500"
                >
                  Send Collect Request
                </button>
              </form>

              <div className="border-t border-[#1F2937] pt-3">
                <div className="mb-2 flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-300">Outgoing Requests</span>
                  <button
                    type="button"
                    onClick={loadCollects}
                    className="text-xs text-indigo-400 hover:text-indigo-300"
                  >
                    Refresh
                  </button>
                </div>
                {outgoingCollects.length === 0 ? (
                  <p className="text-xs text-slate-500">No outgoing collect requests yet.</p>
                ) : (
                  <div className="space-y-2 max-h-56 overflow-y-auto">
                    {outgoingCollects.map((c) => (
                      <div
                        key={c.id}
                        className="flex items-center justify-between rounded-xl border border-[#1F2937] bg-[#0B0F19] px-3 py-2 text-xs"
                      >
                        <div>
                          <div className="font-mono-num font-medium text-slate-200">{c.payerVpa}</div>
                          <div className="text-[11px] text-slate-400">
                            {c.status} {c.note ? `• ${c.note}` : ''}
                          </div>
                        </div>
                        <div className="flex items-center gap-2">
                          <span className="font-mono-num font-semibold text-emerald-300">
                            {formatPaiseToINR(c.amountPaise)}
                          </span>
                          {c.status === 'PENDING' && (
                            <button
                              type="button"
                              onClick={async () => {
                                await api.collect.cancel(c.id);
                                loadCollects();
                              }}
                              className="rounded border border-[#1F2937] px-2 py-0.5 text-[10px] text-slate-400 hover:border-red-500/40 hover:text-red-300"
                            >
                              Cancel
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* 4. MY QR & VPA MANAGER */}
          {activeTab === 'VPA' && (
            <div className="space-y-4">
              {personalQr && (
                <div className="flex flex-col items-center rounded-xl border border-[#1F2937] bg-[#0B0F19] p-4 text-center">
                  <div className="rounded-xl bg-white p-3">
                    <QRCodeSVG value={personalQr.upiUri} size={156} />
                  </div>
                  <div className="mt-3 font-mono-num text-sm font-semibold text-indigo-300">
                    {personalQr.vpa}
                  </div>
                  <button
                    type="button"
                    onClick={() => copyVpa(personalQr.upiUri)}
                    className="mt-2 inline-flex items-center gap-1 rounded-lg border border-[#1F2937] bg-[#111827] px-2.5 py-1 font-mono-num text-[11px] text-slate-300 hover:border-indigo-500/40"
                  >
                    <Copy className="h-3 w-3" />
                    Copy Static QR URI
                  </button>
                </div>
              )}

              <form onSubmit={handleAddSecondaryVpa} className="space-y-2">
                <label className="block text-xs font-medium text-slate-300">Add Secondary VPA</label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={newVpaHandle}
                    onChange={(e) => setNewVpaHandle(e.target.value)}
                    placeholder="myshop@mudhra"
                    className="flex-1 rounded-xl border border-[#1F2937] bg-[#0B0F19] px-3 py-2 font-mono-num text-sm text-slate-100 placeholder-slate-600 focus:border-indigo-500 focus:outline-none"
                  />
                  <button
                    type="submit"
                    className="rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-500"
                  >
                    Add VPA
                  </button>
                </div>
                {vpaError && <div className="text-xs text-red-400">{vpaError}</div>}
              </form>

              <div className="space-y-2">
                {vpas.map((v) => (
                  <div
                    key={v.id}
                    className="flex items-center justify-between rounded-xl border border-[#1F2937] bg-[#0B0F19] px-3 py-2 text-xs"
                  >
                    <div className="flex items-center gap-2">
                      <span className="font-mono-num font-medium text-slate-100">{v.handle}</span>
                      {v.isPrimary && (
                        <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-300">
                          PRIMARY
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5">
                      {!v.isPrimary && (
                        <>
                          <button
                            type="button"
                            onClick={async () => {
                              await api.vpa.setPrimary(v.handle);
                              await loadVpaAndQr();
                              await refreshAccounts();
                            }}
                            title="Set Primary"
                            className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-amber-300"
                          >
                            <Star className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={async () => {
                              await api.vpa.remove(v.handle);
                              await loadVpaAndQr();
                            }}
                            title="Delete VPA"
                            className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-red-400"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* 5. PASSBOOK / STATEMENTS */}
          {activeTab === 'PASSBOOK' && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex gap-1 rounded-lg border border-[#1F2937] bg-[#0B0F19] p-0.5 text-[11px]">
                  {[
                    { val: '', label: 'All' },
                    { val: 'CREDIT', label: 'Credits' },
                    { val: 'DEBIT', label: 'Debits' },
                  ].map((f) => (
                    <button
                      key={f.label}
                      type="button"
                      onClick={() => setStmtDirection(f.val)}
                      className={`rounded-md px-2.5 py-1 font-medium ${
                        stmtDirection === f.val ? 'bg-indigo-600 text-white' : 'text-slate-400'
                      }`}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={() => loadStatements({ reset: true })}
                  className="inline-flex items-center gap-1 text-xs text-indigo-400 hover:text-indigo-300"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${loadingStmts ? 'animate-spin' : ''}`} />
                  Refresh
                </button>
              </div>

              <div className="relative">
                <Search className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
                <input
                  type="text"
                  value={stmtSearch}
                  onChange={(e) => setStmtSearch(e.target.value)}
                  placeholder="Search by reference note…"
                  className="w-full rounded-xl border border-[#1F2937] bg-[#0B0F19] py-2 pl-9 pr-3 text-xs text-slate-100 placeholder-slate-600 focus:border-indigo-500 focus:outline-none"
                />
              </div>

              <div className="space-y-2 max-h-96 overflow-y-auto">
                {statements.length === 0 ? (
                  <p className="py-6 text-center text-xs text-slate-500">No ledger entries found.</p>
                ) : (
                  statements.map((entry) => {
                    const isCredit = entry.direction === 'CREDIT';
                    return (
                      <button
                        key={entry.entryId}
                        type="button"
                        onClick={() => {
                          inspectJournal(entry.journalId);
                          setDrawerOpen(true);
                        }}
                        className="flex w-full items-center justify-between rounded-xl border border-[#1F2937] bg-[#0B0F19] px-3 py-2.5 text-left transition hover:border-indigo-500/40"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <div
                            className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${
                              isCredit ? 'bg-emerald-500/15 text-emerald-400' : 'bg-red-500/15 text-red-400'
                            }`}
                          >
                            {isCredit ? (
                              <ArrowDownLeft className="h-4 w-4" />
                            ) : (
                              <ArrowUpRight className="h-4 w-4" />
                            )}
                          </div>
                          <div className="min-w-0">
                            <div className="truncate text-xs font-medium text-slate-100">
                              {entry.referenceNote || entry.type}
                            </div>
                            <div className="font-mono-num text-[10px] text-slate-500">
                              {entry.type} • {formatTimestamp(entry.createdAt)}
                            </div>
                          </div>
                        </div>

                        <div className="shrink-0 text-right">
                          <div
                            className={`font-mono-num text-xs font-bold ${
                              isCredit ? 'text-emerald-400' : 'text-red-400'
                            }`}
                          >
                            {formatSignedPaiseToINR(entry.amountPaise, entry.direction)}
                          </div>
                          <div className="font-mono-num text-[10px] text-slate-500">
                            Bal: {formatPaiseToINR(entry.runningBalancePaise)}
                          </div>
                        </div>
                      </button>
                    );
                  })
                )}
              </div>

              {stmtHasMore && (
                <button
                  type="button"
                  disabled={loadingStmts}
                  onClick={() => loadStatements({ reset: false, cursor: stmtCursor })}
                  className="w-full rounded-xl border border-[#1F2937] bg-[#0B0F19] py-2 text-xs font-semibold text-indigo-300 hover:border-indigo-500/40"
                >
                  {loadingStmts ? 'Loading…' : 'Load More Entries'}
                </button>
              )}
            </div>
          )}
        </section>
      </div>

      {/* 6-Digit MPIN Keypad Modal */}
      <MpinModal
        open={Boolean(mpinIntent)}
        title={mpinIntent?.title}
        subtitle={mpinIntent?.subtitle}
        amountPaise={mpinIntent?.amountPaise}
        recipientLabel={mpinIntent?.recipientLabel}
        idempotencyKey={mpinIntent?.idempotencyKey}
        allowRaceSimulation={Boolean(mpinIntent?.allowRaceSimulation)}
        onClose={() => setMpinIntent(null)}
        onConfirm={handleMpinConfirm}
        onSimulateRace={handleSimulateRace}
      />

      {/* Payment Receipt Modal */}
      <PaymentReceiptModal
        receipt={receipt}
        onClose={() => setReceipt(null)}
        onInspectXRay={(jId) => {
          inspectJournal(jId);
          setDrawerOpen(true);
        }}
        onReplayIdempotent={handleReplayReceipt}
      />
    </SplitLayout>
  );
}
