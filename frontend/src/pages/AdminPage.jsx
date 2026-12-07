import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  CheckCircle2,
  Database,
  Lock,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Snowflake,
  Unlock,
  Users,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useXRay } from '../context/XRayContext';
import { api } from '../lib/api';
import { formatPaiseToINR, formatTimestamp, shortUuid } from '../lib/money';
import SplitLayout from '../components/SplitLayout';

export default function AdminPage() {
  const { user } = useAuth();
  const { addToast } = useXRay();

  const [metrics, setMetrics] = useState(null);
  const [exceptions, setExceptions] = useState([]);
  const [reconcileSummary, setReconcileSummary] = useState(null);
  const [reconciling, setReconciling] = useState(false);

  const [users, setUsers] = useState([]);
  const [userSearch, setUserSearch] = useState('');
  const [auditLogs, setAuditLogs] = useState([]);
  const [auditActionFilter, setAuditActionFilter] = useState('');
  const [loading, setLoading] = useState(false);

  const loadAll = useCallback(async () => {
    if (user?.role !== 'ADMIN') return;
    setLoading(true);
    try {
      const [mRes, exRes, uRes, aRes] = await Promise.all([
        api.admin.getMetrics(),
        api.admin.getExceptions(),
        api.admin.listUsers({ search: userSearch, limit: 25 }),
        api.admin.listAuditLogs({ action: auditActionFilter, limit: 30 }),
      ]);
      setMetrics(mRes.data);
      setExceptions(exRes.data.exceptions || []);
      setUsers(uRes.data.users || []);
      setAuditLogs(aRes.data.auditLogs || []);
    } catch (err) {
      addToast({ title: 'Admin Load Error', message: err.message, tone: 'red' });
    } finally {
      setLoading(false);
    }
  }, [user?.role, userSearch, auditActionFilter, addToast]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const handleRunReconcile = async () => {
    setReconciling(true);
    try {
      const { data } = await api.admin.runReconcile();
      setReconcileSummary(data);
      setExceptions(data.exceptions || []);
      await loadAll();
      addToast({
        title: 'Reconciliation Scan Complete',
        message: `Checked ${data.checkedAccounts} accounts. Global Δ = ${formatPaiseToINR(data.globalZeroSumPaise)}.`,
        tone: data.unresolvedDriftCount === 0 ? 'emerald' : 'red',
      });
    } catch (err) {
      addToast({ title: 'Reconcile Failed', message: err.message, tone: 'red' });
    } finally {
      setReconciling(false);
    }
  };

  const handleAdminFreezeToggle = async (u) => {
    if (!u.primaryAccountId) return;
    const shouldFreeze = u.primaryAccountStatus === 'ACTIVE';
    try {
      await api.admin.freezeAccount(u.primaryAccountId, {
        freeze: shouldFreeze,
        reason: shouldFreeze ? 'Admin console compliance freeze' : 'Admin console account reinstated',
      });
      await loadAll();
      addToast({
        title: shouldFreeze ? 'Account Suspended' : 'Account Reinstated',
        message: `${u.fullName} (${shortUuid(u.primaryAccountId)}) updated.`,
        tone: shouldFreeze ? 'red' : 'emerald',
      });
    } catch (err) {
      addToast({ title: err.code, message: err.message, tone: 'red' });
    }
  };

  if (user?.role !== 'ADMIN') {
    return (
      <SplitLayout>
        <div className="rounded-2xl border border-red-500/30 bg-[#111827] p-6 text-center space-y-2">
          <ShieldAlert className="mx-auto h-8 w-8 text-red-400" />
          <h2 className="text-base font-semibold text-white">403 — ADMIN Role Required</h2>
          <p className="text-xs text-slate-400">
            Your current role is <code className="text-indigo-300">{user?.role}</code>. Register or sign in as{' '}
            <code className="text-emerald-300">ADMIN</code> to access Core Ledger & Security Ops.
          </p>
        </div>
      </SplitLayout>
    );
  }

  return (
    <SplitLayout wideMain>
      <div className="space-y-4">
        {/* Live DB Pool & Ledger Health */}
        <section className="rounded-2xl border border-[#1F2937] bg-[#111827] p-5 space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-400">
                <Database className="h-5 w-5" />
              </div>
              <div>
                <h1 className="text-base font-bold text-white">Admin & Core Ledger Ops Console</h1>
                <p className="text-xs text-slate-400">Live pg.Pool Health, Drift Reconciliation & Security Audit</p>
              </div>
            </div>
            <button
              type="button"
              onClick={loadAll}
              className="inline-flex items-center gap-1 rounded-xl border border-[#1F2937] bg-[#0B0F19] px-3 py-1.5 text-xs text-slate-300 hover:border-indigo-500/40"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          </div>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="rounded-xl border border-[#1F2937] bg-[#0B0F19] p-3">
              <div className="text-[11px] text-slate-400">pg.Pool Connections</div>
              <div className="mt-1 font-mono-num text-sm font-bold text-indigo-300">
                {metrics?.pool?.totalConnections ?? 0} total / {metrics?.pool?.idleConnections ?? 0} idle
              </div>
              <div className="text-[10px] text-slate-500">
                {metrics?.pool?.waitingRequests ?? 0} waiting
              </div>
            </div>
            <div className="rounded-xl border border-[#1F2937] bg-[#0B0F19] p-3">
              <div className="text-[11px] text-slate-400">Ledger Entries</div>
              <div className="mt-1 font-mono-num text-lg font-bold text-slate-100">
                {metrics?.totalLedgerEntries ?? 0}
              </div>
              <div className="text-[10px] text-slate-500">{metrics?.totalJournals ?? 0} journals</div>
            </div>
            <div className="rounded-xl border border-[#1F2937] bg-[#0B0F19] p-3">
              <div className="text-[11px] text-slate-400">Unresolved Drift</div>
              <div
                className={`mt-1 font-mono-num text-lg font-bold ${
                  (metrics?.unresolvedDriftCount ?? 0) === 0 ? 'text-emerald-400' : 'text-red-400'
                }`}
              >
                {metrics?.unresolvedDriftCount ?? 0}
              </div>
              <div className="text-[10px] text-slate-500">reconciliation_exceptions</div>
            </div>
            <div className="rounded-xl border border-[#1F2937] bg-[#0B0F19] p-3">
              <div className="text-[11px] text-slate-400">Global Zero-Sum</div>
              <div
                className={`mt-1 font-mono-num text-lg font-bold ${
                  (metrics?.globalZeroSumPaise ?? '0') === '0' ? 'text-emerald-400' : 'text-red-400'
                }`}
              >
                {formatPaiseToINR(metrics?.globalZeroSumPaise || '0')}
              </div>
              <div className="text-[10px] text-slate-500">SUM(CR) - SUM(DR)</div>
            </div>
          </div>
        </section>

        {/* Reconciliation Audit Panel */}
        <section className="rounded-2xl border border-[#1F2937] bg-[#111827] p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Activity className="h-4 w-4 text-indigo-400" />
              <h2 className="text-sm font-semibold text-white">Reconciliation Audit Panel</h2>
            </div>
            <button
              type="button"
              disabled={reconciling}
              onClick={handleRunReconcile}
              className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
            >
              <ShieldCheck className="h-3.5 w-3.5" />
              {reconciling ? 'Scanning Ledger…' : 'Run On-Demand Reconciliation'}
            </button>
          </div>

          {reconcileSummary && (
            <div className="flex items-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3 text-xs text-emerald-200">
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
              <span>
                Scanned <strong>{reconcileSummary.checkedAccounts}</strong> accounts at{' '}
                {formatTimestamp(reconcileSummary.runAt)} — new drift detected:{' '}
                <strong className="font-mono-num">{reconcileSummary.newDriftCount}</strong>
              </span>
            </div>
          )}

          {exceptions.length === 0 ? (
            <div className="rounded-xl border border-dashed border-[#1F2937] bg-[#0B0F19]/40 py-5 text-center text-xs text-emerald-400">
              Zero reconciliation drift exceptions — every account cached balance matches SUM(ledger_entries).
            </div>
          ) : (
            <div className="space-y-2">
              {exceptions.map((ex) => (
                <div
                  key={ex.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-red-500/30 bg-[#0B0F19] px-3 py-2 text-xs"
                >
                  <div>
                    <div className="font-mono-num text-slate-200">
                      {shortUuid(ex.accountId)} ({ex.accountType})
                    </div>
                    <div className="text-[11px] text-slate-400">
                      Expected: {formatPaiseToINR(ex.expectedBalancePaise)} • Actual:{' '}
                      {formatPaiseToINR(ex.actualBalancePaise)}
                    </div>
                  </div>
                  <span className="font-mono-num font-bold text-red-400">
                    Drift: {formatPaiseToINR(ex.driftPaise)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* User & Account Controls */}
        <section className="rounded-2xl border border-[#1F2937] bg-[#111827] p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Users className="h-4 w-4 text-indigo-400" />
              <h2 className="text-sm font-semibold text-white">Users & Account Freeze Controls</h2>
            </div>
            <div className="relative w-full sm:w-64">
              <Search className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
              <input
                type="text"
                value={userSearch}
                onChange={(e) => setUserSearch(e.target.value)}
                placeholder="Search name, phone, email…"
                className="w-full rounded-xl border border-[#1F2937] bg-[#0B0F19] py-1.5 pl-8 pr-3 text-xs text-slate-100 placeholder-slate-600 focus:border-indigo-500 focus:outline-none"
              />
            </div>
          </div>

          <div className="space-y-2 max-h-64 overflow-y-auto">
            {users.map((u) => {
              const isActiveAcct = u.primaryAccountStatus === 'ACTIVE';
              return (
                <div
                  key={u.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#1F2937] bg-[#0B0F19] px-3 py-2 text-xs"
                >
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-semibold text-slate-100">{u.fullName}</span>
                      <span className="rounded bg-indigo-500/15 px-1.5 py-0.5 font-mono-num text-[10px] text-indigo-300">
                        {u.role}
                      </span>
                      {u.failedMpinAttempts > 0 && (
                        <span className="rounded bg-amber-500/15 px-1.5 py-0.5 font-mono-num text-[10px] text-amber-300">
                          MPIN Strikes: {u.failedMpinAttempts}/3
                        </span>
                      )}
                    </div>
                    <div className="font-mono-num text-[11px] text-slate-400">
                      {u.phone} {u.primaryAccountId ? `• Acct ${shortUuid(u.primaryAccountId)}` : ''}
                    </div>
                  </div>

                  {u.primaryAccountId && (
                    <div className="flex items-center gap-2">
                      <span
                        className={`rounded px-2 py-0.5 font-mono-num text-[10px] font-semibold ${
                          isActiveAcct
                            ? 'bg-emerald-500/15 text-emerald-300'
                            : 'bg-red-500/15 text-red-300'
                        }`}
                      >
                        {u.primaryAccountStatus}
                      </span>
                      <button
                        type="button"
                        onClick={() => handleAdminFreezeToggle(u)}
                        className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-medium ${
                          isActiveAcct
                            ? 'border-red-500/35 bg-red-500/10 text-red-300 hover:bg-red-500/20'
                            : 'border-emerald-500/35 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20'
                        }`}
                      >
                        {isActiveAcct ? <Snowflake className="h-3 w-3" /> : <Unlock className="h-3 w-3" />}
                        {isActiveAcct ? 'Freeze' : 'Unfreeze'}
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>

        {/* Security Audit Trail */}
        <section className="rounded-2xl border border-[#1F2937] bg-[#111827] p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Lock className="h-4 w-4 text-amber-400" />
              <h2 className="text-sm font-semibold text-white">Append-Only Security Audit Logs</h2>
            </div>
            <select
              value={auditActionFilter}
              onChange={(e) => setAuditActionFilter(e.target.value)}
              className="rounded-xl border border-[#1F2937] bg-[#0B0F19] px-2.5 py-1.5 text-xs text-slate-200 focus:border-indigo-500 focus:outline-none"
            >
              <option value="">All Actions</option>
              <option value="USER_REGISTERED">USER_REGISTERED</option>
              <option value="USER_LOGGED_IN">USER_LOGGED_IN</option>
              <option value="MPIN_FAILED">MPIN_FAILED</option>
              <option value="MPIN_LOCKOUT_FREEZE">MPIN_LOCKOUT_FREEZE</option>
              <option value="MPIN_RESET">MPIN_RESET</option>
              <option value="REFRESH_TOKEN_REUSE_DETECTED">REFRESH_TOKEN_REUSE_DETECTED</option>
              <option value="ACCOUNT_FROZEN">ACCOUNT_FROZEN</option>
              <option value="ACCOUNT_UNFROZEN">ACCOUNT_UNFROZEN</option>
            </select>
          </div>

          <div className="space-y-1.5 max-h-64 overflow-y-auto">
            {auditLogs.map((log) => {
              const isDanger =
                log.action.includes('FAILED') ||
                log.action.includes('LOCKOUT') ||
                log.action.includes('REUSE') ||
                log.action.includes('FROZEN');
              return (
                <div
                  key={log.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#1F2937] bg-[#0B0F19] px-3 py-2 text-[11px]"
                >
                  <div className="min-w-0">
                    <span
                      className={`inline-block rounded px-1.5 py-0.5 font-mono-num font-semibold ${
                        isDanger ? 'bg-red-500/15 text-red-300' : 'bg-indigo-500/15 text-indigo-300'
                      }`}
                    >
                      {log.action}
                    </span>
                    <span className="ml-2 font-mono-num text-slate-400">
                      actor: {shortUuid(log.actorUserId)}
                    </span>
                    {log.metadata && (
                      <div className="mt-1 truncate font-mono-num text-[10px] text-slate-500 max-w-md">
                        {JSON.stringify(log.metadata)}
                      </div>
                    )}
                  </div>
                  <span className="font-mono-num text-[10px] text-slate-500">
                    {formatTimestamp(log.createdAt)}
                  </span>
                </div>
              );
            })}
          </div>
        </section>
      </div>
    </SplitLayout>
  );
}
