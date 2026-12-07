import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { AlertCircle, ArrowRight, KeyRound, Lock, Phone, ShieldCheck } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useXRay } from '../context/XRayContext';
import SplitLayout from '../components/SplitLayout';

export default function LoginPage() {
  const { login } = useAuth();
  const { addToast } = useXRay();
  const navigate = useNavigate();

  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const data = await login({ phone: phone.trim(), password });
      addToast({
        title: `Welcome back, ${data.user.fullName}`,
        message: `Signed in as ${data.user.role}. JWT access & refresh session active.`,
        tone: 'indigo',
      });
      if (data.user.role === 'ADMIN') navigate('/admin');
      else if (data.user.role === 'MERCHANT') navigate('/merchant');
      else navigate('/dashboard');
    } catch (err) {
      setError({ code: err.code || 'LOGIN_FAILED', message: err.message });
    } finally {
      setLoading(false);
    }
  };

  return (
    <SplitLayout>
      <div className="rounded-2xl border border-[#1F2937] bg-[#111827] p-6 shadow-2xl">
        <div className="mb-6">
          <div className="inline-flex items-center gap-1.5 rounded-full border border-indigo-500/30 bg-indigo-500/10 px-2.5 py-1 text-[11px] font-medium text-indigo-300">
            <ShieldCheck className="h-3.5 w-3.5" />
            JWT 15m + One-Time Refresh Rotation
          </div>
          <h1 className="mt-3 text-2xl font-bold tracking-tight text-white">Sign in to Mudhra_pay</h1>
          <p className="mt-1 text-xs text-slate-400">
            Access your UPI Switch, double-entry ledger passbook, or merchant studio.
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="mb-1.5 block text-xs font-medium text-slate-300">Mobile Number (10-digit)</label>
            <div className="relative">
              <Phone className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
              <input
                type="tel"
                required
                maxLength={10}
                value={phone}
                onChange={(e) => setPhone(e.target.value.replace(/\D/g, ''))}
                placeholder="9876543210"
                className="w-full rounded-xl border border-[#1F2937] bg-[#0B0F19] py-2.5 pl-10 pr-3 font-mono-num text-sm text-slate-100 placeholder-slate-600 focus:border-indigo-500 focus:outline-none"
              />
            </div>
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-medium text-slate-300">Password</label>
            <div className="relative">
              <Lock className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
              <input
                type="password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter your password"
                className="w-full rounded-xl border border-[#1F2937] bg-[#0B0F19] py-2.5 pl-10 pr-3 text-sm text-slate-100 placeholder-slate-600 focus:border-indigo-500 focus:outline-none"
              />
            </div>
          </div>

          {error && (
            <div className="flex items-start gap-2 rounded-xl border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-300">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
              <div>
                <div className="font-mono-num font-semibold text-red-200">{error.code}</div>
                <div>{error.message}</div>
              </div>
            </div>
          )}

          <button
            type="submit"
            disabled={loading}
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-indigo-600 py-2.5 text-sm font-semibold text-white transition hover:bg-indigo-500 disabled:opacity-50"
          >
            {loading ? 'Authenticating…' : 'Sign In'}
            <ArrowRight className="h-4 w-4" />
          </button>
        </form>

        <div className="mt-6 border-t border-[#1F2937] pt-4 text-center text-xs text-slate-400">
          New to Mudhra_pay?{' '}
          <Link to="/register" className="font-semibold text-emerald-400 hover:text-emerald-300">
            Create an account (+₹10,000 test balance)
          </Link>
        </div>

        <div className="mt-4 rounded-xl border border-[#1F2937] bg-[#0B0F19]/60 p-3 text-[11px] text-slate-400 flex items-start gap-2">
          <KeyRound className="mt-0.5 h-3.5 w-3.5 shrink-0 text-indigo-400" />
          <span>
            Tip: Register two accounts (e.g. a <strong className="text-slate-200">CUSTOMER</strong> and a{' '}
            <strong className="text-slate-200">MERCHANT</strong>) to test live P2P, Collect Requests, Dynamic
            HMAC QR, and Double-Entry Ledger X-Ray!
          </span>
        </div>
      </div>
    </SplitLayout>
  );
}
