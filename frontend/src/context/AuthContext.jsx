import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import {
  api,
  clearStoredSession,
  getStoredSession,
  saveStoredSession,
  setSessionChangeListener,
} from '../lib/api';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [session, setSession] = useState(() => getStoredSession());
  const [accounts, setAccounts] = useState(() => {
    const s = getStoredSession();
    return s?.accounts || (s?.account ? [s.account] : []);
  });
  const [activeAccountId, setActiveAccountId] = useState(() => getStoredSession()?.account?.id || null);
  const [loadingAccounts, setLoadingAccounts] = useState(false);

  useEffect(() => {
    setSessionChangeListener((nextSession) => {
      setSession(nextSession);
      if (!nextSession) {
        setAccounts([]);
        setActiveAccountId(null);
      }
    });
    return () => setSessionChangeListener(null);
  }, []);

  const refreshAccounts = useCallback(async () => {
    const current = getStoredSession();
    if (!current?.tokens?.accessToken) return [];
    setLoadingAccounts(true);
    try {
      const { data } = await api.accounts.list();
      const list = data.accounts || [];
      setAccounts(list);
      setActiveAccountId((prev) => (prev && list.some((a) => a.id === prev) ? prev : list[0]?.id || null));
      return list;
    } catch {
      return [];
    } finally {
      setLoadingAccounts(false);
    }
  }, []);

  useEffect(() => {
    if (session?.tokens?.accessToken) {
      refreshAccounts();
    }
  }, [session?.user?.id, refreshAccounts]);

  const register = useCallback(async (payload) => {
    const { data } = await api.auth.register(payload);
    const nextSession = {
      user: data.user,
      account: data.account,
      accounts: data.account ? [data.account] : [],
      vpa: data.vpa,
      tokens: data.tokens,
    };
    saveStoredSession(nextSession);
    setAccounts(nextSession.accounts);
    setActiveAccountId(data.account?.id || null);
    return data;
  }, []);

  const login = useCallback(async (payload) => {
    const { data } = await api.auth.login(payload);
    const list = data.accounts || (data.account ? [data.account] : []);
    const nextSession = {
      user: data.user,
      account: list[0] || null,
      accounts: list,
      tokens: data.tokens,
    };
    saveStoredSession(nextSession);
    setAccounts(list);
    setActiveAccountId(list[0]?.id || null);
    return data;
  }, []);

  const logout = useCallback(async () => {
    const current = getStoredSession();
    try {
      if (current?.tokens?.refreshToken) {
        await api.auth.logout(current.tokens.refreshToken);
      }
    } catch {
      // Ignore network/revoked errors during local logout
    } finally {
      clearStoredSession();
    }
  }, []);

  const activeAccount = accounts.find((a) => a.id === activeAccountId) || accounts[0] || session?.account || null;

  return (
    <AuthContext.Provider
      value={{
        session,
        user: session?.user || null,
        isAuthenticated: Boolean(session?.tokens?.accessToken),
        accounts,
        activeAccount,
        setActiveAccountId,
        loadingAccounts,
        refreshAccounts,
        register,
        login,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
