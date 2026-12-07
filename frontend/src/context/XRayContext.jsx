import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { api, setTelemetryListener } from '../lib/api';

const XRayContext = createContext(null);

export function XRayProvider({ children }) {
  const [drawerOpen, setDrawerOpen] = useState(true);
  const [events, setEvents] = useState([]);
  const [selectedJournal, setSelectedJournal] = useState(null);
  const [loadingJournal, setLoadingJournal] = useState(false);
  const [raceSimulation, setRaceSimulation] = useState(null);
  const [toasts, setToasts] = useState([]);

  const addToast = useCallback(({ title, message, tone = 'emerald' }) => {
    const id = crypto.randomUUID();
    setToasts((prev) => [...prev.slice(-3), { id, title, message, tone }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 5500);
  }, []);

  const dismissToast = useCallback((id) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const inspectJournal = useCallback(async (journalId) => {
    if (!journalId) return null;
    setLoadingJournal(true);
    try {
      const { data } = await api.payments.getStatus(journalId, { silentTelemetry: true });
      setSelectedJournal(data);
      return data;
    } catch {
      return null;
    } finally {
      setLoadingJournal(false);
    }
  }, []);

  useEffect(() => {
    setTelemetryListener((evt) => {
      setEvents((prev) => [evt, ...prev].slice(0, 35));
      if (evt.journalId && evt.path !== '/api/v1/auth/register') {
        inspectJournal(evt.journalId);
      }
    });
    return () => setTelemetryListener(null);
  }, [inspectJournal]);

  const recordRaceSimulation = useCallback((summary) => {
    setRaceSimulation(summary);
    setDrawerOpen(true);
  }, []);

  const clearTelemetry = useCallback(() => {
    setEvents([]);
    setSelectedJournal(null);
    setRaceSimulation(null);
  }, []);

  return (
    <XRayContext.Provider
      value={{
        drawerOpen,
        setDrawerOpen,
        events,
        selectedJournal,
        setSelectedJournal,
        loadingJournal,
        inspectJournal,
        raceSimulation,
        recordRaceSimulation,
        clearTelemetry,
        toasts,
        addToast,
        dismissToast,
      }}
    >
      {children}
    </XRayContext.Provider>
  );
}

export function useXRay() {
  const ctx = useContext(XRayContext);
  if (!ctx) throw new Error('useXRay must be used inside XRayProvider');
  return ctx;
}
