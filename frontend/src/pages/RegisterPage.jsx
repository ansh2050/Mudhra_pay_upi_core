import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { AlertCircle, ArrowRight, Lock, Mail, Phone, ShieldCheck, Sparkles, Store, User } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useXRay } from '../context/XRayContext';
import SplitLayout from '../components/SplitLayout';

export default function RegisterPage() {
  const { register } = useAuth();
  const { addToast, inspectJournal } = useXRay();
  const navigate = useNavigate();

  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [mpin, setMpin] = useState('');
  const [role, setRole] = useState('CUSTOMER');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const data = await register({
        fullName: fullName.trim(),
        phone: phone.trim(),
        email: email.trim() || null,
        password,
        mpin,
        role,
      });

      if (data.initialDepositJournalId) {
        inspectJournal(data.initialDepositJournalId);
      }

      addToast({
        title: '₹10,000.00 Welcome Balance Credited!',
        message: `VPA ${data.vpa?.handle} provisioned via double-entry DEPOSIT from SYSTEM_SETTLEMENT_VAULT.`,
        tone: 'emerald',
      });

      if (data.user.role === 'ADMIN') navigate('/admin');
      else if (data.user.role === 'MERCHANT') navigate('/merchant');
      else navigate('/dashboard');
    } catch (err) {
      setError({ code: err.code || 'REGISTRATION_FAILED', message: err.message });
    } finally {
      setLoading(false);
    }
  };

  return (
    <SplitLayout>
      <div className="rounded-2xl border border-[#1F2937] bg-[#111827] p-6 shadow-2xl">
        <div className="mb-5">
          <div className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-medium text-emerald-300">
            <Sparkles className="h-3.5 w-3.5" />
            Instant ₹10,000.00 Double-Entry Onboarding
          </div>
          <h1 className="mt-3 text-2xl font-bold tracking-tight text-white">Create Mudhra_pay Account</h1>
          <p className="mt-1 text-xs text-slate-400">
            Provisions your bank account, default <code className="text-indigo-300">@mudhra</code> VPA, and 6-digit MPIN vault.
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-3.5">
          {/* Role Selector */}
          <div>
            <label className="mb-1.5 block text-xs font-medium text-slate-300">Account Role</label>
            <div className="grid grid-cols-3 gap-2">
              {[
                { id: 'CUSTOMER', label: 'Customer', desc: 'Savings', icon: User },
                { id: 'MERCHANT', label: 'Merchant', desc: 'Current + QR', icon: Store },
                { id: 'ADMIN', label: 'Admin', desc: 'Ops Console', icon: ShieldCheck },
              ].map((opt) => {
                const Icon = opt.icon;
                const active = role === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setRole(opt.id)}
                    className={`flex flex-col items-start rounded-xl border p-2.5 text-left transition ${
                      active
                        ? 'border-indigo-500 bg-indigo-500/15 text-white'
                        : 'border-[#1F2937] bg-[#0B0F19] text-slate-400 hover:border-slate-700'
                    }`}
                  >
                    <Icon className={`h-4 w-4 ${active ? 'text-indigo-400' : 'text-slate-500'}`} />
                    <span className="mt-1.5 text-xs font-semibold">{opt.label}</span>
                    <span className="text-[10px] text-slate-400">{opt.desc}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-300">Full Name</label>
            <input
              type="text"
              required
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              placeholder="Ananya Sharma"
              className="w-full rounded-xl border border-[#1F2937] bg-[#0B0F19] px-3 py-2.5 text-sm text-slate-100 placeholder-slate-600 focus:border-indigo-500 focus:outline-none"
            />
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-300">Mobile (6-9xxxxxxxxx)</label>
              <div className="relative">
                <Phone className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
                <input
                  type="tel"
                  required
                  maxLength={10}
                  value={phone}
                  onChange={(e) => setPhone(e.target.value.replace(/\D/g, ''))}
                  placeholder="9876543210"
                  className="w-full rounded-xl border border-[#1F2937] bg-[#0B0F19] py-2.5 pl-9 pr-3 font-mono-num text-sm text-slate-100 placeholder-slate-600 focus:border-indigo-500 focus:outline-none"
                />
              </div>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-300">Email (Optional)</label>
              <div className="relative">
                <Mail className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
                <input
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="ananya@mudhra.in"
                  className="w-full rounded-xl border border-[#1F2937] bg-[#0B0F19] py-2.5 pl-9 pr-3 text-sm text-slate-100 placeholder-slate-600 focus:border-indigo-500 focus:outline-none"
                />
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-300">Password (min 8 chars)</label>
              <div className="relative">
                <Lock className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
                <input
                  type="password"
                  required
                  minLength={8}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  className="w-full rounded-xl border border-[#1F2937] bg-[#0B0F19] py-2.5 pl-9 pr-3 text-sm text-slate-100 placeholder-slate-600 focus:border-indigo-500 focus:outline-none"
                />
              </div>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-300">6-Digit UPI MPIN</label>
              <input
                type="password"
                inputMode="numeric"
                required
                maxLength={6}
                minLength={6}
                value={mpin}
                onChange={(e) => setMpin(e.target.value.replace(/\D/g, ''))}
                placeholder="654321"
                className="w-full rounded-xl border border-[#1F2937] bg-[#0B0F19] px-3 py-2.5 font-mono-num text-sm tracking-widest text-slate-100 placeholder-slate-600 focus:border-indigo-500 focus:outline-none"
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
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 py-2.5 text-sm font-semibold text-white transition hover:bg-emerald-500 disabled:opacity-50"
          >
            {loading ? 'Provisioning Ledger Account…' : 'Register & Credit ₹10,000.00'}
            <ArrowRight className="h-4 w-4" />
          </button>
        </form>

        <div className="mt-5 border-t border-[#1F2937] pt-4 text-center text-xs text-slate-400">
          Already registered?{' '}
          <Link to="/login" className="font-semibold text-indigo-400 hover:text-indigo-300">
            Sign in here
          </Link>
        </div>
      </div>
    </SplitLayout>
  );
}
