import React from 'react';
import { Link, useLocation } from 'react-router-dom';
import {
  CheckCircle2,
  Cpu,
  LayoutDashboard,
  LogOut,
  PanelRightClose,
  PanelRightOpen,
  ShieldAlert,
  Store,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useXRay } from '../context/XRayContext';
import XRayDrawer from './XRayDrawer';

export default function SplitLayout({ children, wideMain = false }) {
  const { user, logout } = useAuth();
  const { drawerOpen, setDrawerOpen, events, toasts, dismissToast } = useXRay();
  const location = useLocation();

  const navItems = [
    { to: '/dashboard', label: 'UPI Hub', icon: LayoutDashboard, show: true },
    { to: '/merchant', label: 'Merchant Studio', icon: Store, show: user?.role === 'MERCHANT' },
    { to: '/admin', label: 'Admin & Ledger Ops', icon: ShieldAlert, show: user?.role === 'ADMIN' },
  ].filter((item) => item.show);

  return (
    <div className="flex min-h-screen flex-col bg-[#0B0F19] text-slate-100">
      {/* Top Engineering Header */}
      <header className="sticky top-0 z-30 flex flex-wrap items-center justify-between gap-3 border-b border-[#1F2937] bg-[#0B0F19]/95 px-4 py-2.5 backdrop-blur">
        <div className="flex items-center gap-3">
          <Link to="/dashboard" className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-500 to-emerald-500 font-bold text-white shadow-lg shadow-indigo-500/20">
              ₹
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="text-base font-bold tracking-tight text-white">Mudhra_pay</span>
                <span className="hidden sm:inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 font-mono-num text-[10px] font-semibold text-emerald-300">
                  <Cpu className="h-3 w-3" />
                  DOUBLE-ENTRY CORE
                </span>
              </div>
              <p className="hidden md:block text-[11px] text-slate-400">
                UPI Switch • Idempotent Settlement • MPIN Vault
              </p>
            </div>
          </Link>

          {user && (
            <nav className="ml-2 flex items-center gap-1 rounded-xl border border-[#1F2937] bg-[#111827] p-1">
              {navItems.map((item) => {
                const Icon = item.icon;
                const active = location.pathname === item.to;
                return (
                  <Link
                    key={item.to}
                    to={item.to}
                    className={`flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition ${
                      active
                        ? 'bg-indigo-600 text-white shadow-sm'
                        : 'text-slate-400 hover:bg-slate-800 hover:text-slate-200'
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5" />
                    <span className="hidden sm:inline">{item.label}</span>
                  </Link>
                );
              })}
            </nav>
          )}
        </div>

        <div className="flex items-center gap-2">
          {user && (
            <div className="hidden sm:flex items-center gap-2 rounded-xl border border-[#1F2937] bg-[#111827] px-3 py-1.5 text-xs">
              <span className="font-medium text-slate-200">{user.fullName}</span>
              <span className="rounded bg-indigo-500/15 px-1.5 py-0.5 font-mono-num text-[10px] font-semibold text-indigo-300">
                {user.role}
              </span>
            </div>
          )}

          <button
            type="button"
            onClick={() => setDrawerOpen((v) => !v)}
            className={`flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold transition ${
              drawerOpen
                ? 'border-indigo-500/40 bg-indigo-500/15 text-indigo-300'
                : 'border-[#1F2937] bg-[#111827] text-slate-300 hover:border-slate-600'
            }`}
          >
            {drawerOpen ? <PanelRightClose className="h-4 w-4" /> : <PanelRightOpen className="h-4 w-4" />}
            <span>Ledger X-Ray</span>
            {events.length > 0 && (
              <span className="rounded-full bg-indigo-600 px-1.5 py-0.2 font-mono-num text-[10px] text-white">
                {events.length}
              </span>
            )}
          </button>

          {user && (
            <button
              type="button"
              onClick={logout}
              title="Sign Out"
              className="flex items-center gap-1.5 rounded-xl border border-[#1F2937] bg-[#111827] px-2.5 py-1.5 text-xs text-slate-400 hover:border-red-500/40 hover:text-red-300"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span className="hidden md:inline">Logout</span>
            </button>
          )}
        </div>
      </header>

      {/* Split Workspace */}
      <div className="flex flex-1 flex-col lg:flex-row overflow-hidden">
        {/* Left/Main Stage */}
        <main
          className={`flex-1 overflow-y-auto px-4 py-6 flex justify-center items-start ${
            drawerOpen ? 'lg:w-1/2' : 'w-full'
          }`}
        >
          <div className={wideMain ? 'w-full max-w-2xl' : 'w-full max-w-[480px]'}>
            {children}
          </div>
        </main>

        {/* Right Stage: Collapsible X-Ray Drawer */}
        {drawerOpen && (
          <div className="h-[520px] lg:h-[calc(100vh-57px)] lg:w-[46%] lg:max-w-[640px] lg:sticky lg:top-[57px] shrink-0">
            <XRayDrawer />
          </div>
        )}
      </div>

      {/* Toast Notifications */}
      <div className="fixed bottom-4 left-4 z-50 flex flex-col gap-2 max-w-sm">
        {toasts.map((t) => (
          <div
            key={t.id}
            className={`flex items-start gap-2.5 rounded-xl border p-3.5 shadow-xl backdrop-blur ${
              t.tone === 'emerald'
                ? 'border-emerald-500/40 bg-[#111827]/95 text-emerald-100'
                : t.tone === 'red'
                ? 'border-red-500/40 bg-[#111827]/95 text-red-100'
                : 'border-indigo-500/40 bg-[#111827]/95 text-indigo-100'
            }`}
          >
            <CheckCircle2
              className={`mt-0.5 h-4 w-4 shrink-0 ${
                t.tone === 'emerald'
                  ? 'text-emerald-400'
                  : t.tone === 'red'
                  ? 'text-red-400'
                  : 'text-indigo-400'
              }`}
            />
            <div className="flex-1 text-xs">
              <div className="font-semibold">{t.title}</div>
              <div className="mt-0.5 text-slate-300">{t.message}</div>
            </div>
            <button
              type="button"
              onClick={() => dismissToast(t.id)}
              className="text-slate-400 hover:text-slate-200"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
