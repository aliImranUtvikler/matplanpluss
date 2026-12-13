'use client';

import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  Boxes,
  UtensilsCrossed,
  ShoppingBag,
  CheckCircle2,
  SlidersHorizontal,
  LogOut,
  RefreshCw,
  Users,
  MapPin,
  ShieldCheck,
  AlertCircle
} from 'lucide-react';
import InventoryView from '../components/inventory/InventoryView';
import MealPlanView from '../components/mealplan/MealPlanView';
import OffersRadarView from '../components/radar/OffersRadarView';
import FloatingRouteMapButton from '../components/radar/FloatingRouteMapButton';
import PreferencesAdminView from '../components/admin/PreferencesAdminView';
import OfferStatusBanner from '../components/common/OfferStatusBanner';
import type {
  RouteOptimizationResponse,
  ShoppingListItem,
  WeeklyMealPlanResponse,
  WeeklyOffersDataset
} from '../types/contracts';
import type {
  GoogleUserProfile
} from '../services/auth/googleSsoService';
import {
  getCurrentAuthSession,
  isDemoAccount,
  signOutGoogleSession,
  subscribeToAuthChange,
  initGoogleIdentityServices,
  renderGoogleSignInButton,
  isGoogleGsiConfigured
} from '../services/auth/googleSsoService';
import type { UserDashboardData, CloudSyncStatus } from '../services/db/userDatabaseService';
import {
  loadUserDashboard,
  subscribeToHouseholdSync,
  pullLatestFromSupabase,
  getCloudSyncStatus
} from '../services/db/userDatabaseService';

type ActiveTab = 'MEALPLAN' | 'RADAR' | 'INVENTORY' | 'PREFERENCES';

export default function HomePage() {
  const [activeTab, setActiveTab] = useState<ActiveTab>('MEALPLAN');

  // Bruker og autentiseringstilstand
  const [currentUser, setCurrentUser] = useState<GoogleUserProfile | null>(null);
  const [userDashboard, setUserDashboard] = useState<UserDashboardData | null>(null);
  const [isDashboardLoading, setIsDashboardLoading] = useState<boolean>(true);
  const [authInitialized, setAuthInitialized] = useState<boolean>(false);
  const [googleAuthState, setGoogleAuthState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [googleAuthError, setGoogleAuthError] = useState<string | null>(null);

  // Globale nøkkeltall for header-indikatorene
  const [inStockCount, setInStockCount] = useState<number>(18);
  const [totalItemsCount, setTotalItemsCount] = useState<number>(41);
  const [avgProteinGrams, setAvgProteinGrams] = useState<number>(46);
  const [avgKcal, setAvgKcal] = useState<number>(690);
  const [shoppingListCount, setShoppingListCount] = useState<number>(23);
  const [estimatedSavingsNok, setEstimatedSavingsNok] = useState<number>(65);

  // Aktiv handleliste og ukeplan på tvers av Ukeplan og Radar
  const [activeShoppingList, setActiveShoppingList] = useState<ShoppingListItem[]>([]);
  const [activeMealPlan, setActiveMealPlan] = useState<WeeklyMealPlanResponse | null>(null);
  const [initialShoppingScope, setInitialShoppingScope] = useState<'ALL' | 'BY_RECIPE' | 1 | 2 | 3 | 4 | 5>('ALL');

  // Global rutedata og kart-modal (tilgjengelig på tvers av ALLE faner)
  const [globalRouteData, setGlobalRouteData] = useState<RouteOptimizationResponse | null>(null);
  const [isGlobalMapModalOpen, setIsGlobalMapModalOpen] = useState<boolean>(false);

  // Samlet datasett og skannestatus for ukens tilbud
  const [offersDataset, setOffersDataset] = useState<WeeklyOffersDataset | null>(null);

  // Global flytende status-boble som følger brukeren på tvers av alle faner
  const [planStatus, setPlanStatus] = useState<{
    state: 'idle' | 'working' | 'done';
    message: string;
    timestamp?: string;
  }>({
    state: 'idle',
    message: ''
  });

  // Sky-synk diagnostikk og status mot Supabase
  const [cloudSyncStatus, setCloudSyncStatus] = useState<CloudSyncStatus>({
    state: 'LOCAL_ONLY',
    message: 'Initialiserer...'
  });

  const googleButtonContainerRef = useRef<HTMLDivElement>(null);

  // Lytter på endringer i sky-synk status
  useEffect(() => {
    setCloudSyncStatus(getCloudSyncStatus());
    const handleSyncStatusEvent = (e: Event) => {
      const custom = e as CustomEvent<CloudSyncStatus>;
      if (custom.detail) {
        setCloudSyncStatus(custom.detail);
      }
    };
    if (typeof window !== 'undefined') {
      window.addEventListener('matplan-sync-status', handleSyncStatusEvent);
    }
    return () => {
      if (typeof window !== 'undefined') {
        window.removeEventListener('matplan-sync-status', handleSyncStatusEvent);
      }
    };
  }, []);

  // Henter ukens tilbudsdatasett (inkl. skannestatus for Tilbudsstatus-stripen)
  useEffect(() => {
    const urls = [
      './data/weekly-offers.json',
      '/matplanpluss/data/weekly-offers.json',
      '/data/weekly-offers.json'
    ];
    (async () => {
      for (const url of urls) {
        try {
          const res = await fetch(url);
          if (res.ok) {
            const data = (await res.json()) as WeeklyOffersDataset;
            if (data && Array.isArray(data.offers)) {
              setOffersDataset(data);
              return;
            }
          }
        } catch {
          // Prøv neste URL
        }
      }
    })();
  }, []);

  // Tving øyeblikkelig synk mot Supabase sky ved klikk (viser diagnostikk hvis feil)
  const handleForceSync = async () => {
    if (!currentUser) return;
    if (cloudSyncStatus.state === 'ERROR') {
      setPlanStatus({ state: 'done', message: `Sky-status: ${cloudSyncStatus.message}` });
    } else {
      setPlanStatus({ state: 'working', message: 'Tvinger øyeblikkelig synk med Supabase...' });
    }
    try {
      const fresh = await pullLatestFromSupabase(currentUser.id, currentUser.email);
      if (fresh) {
        setUserDashboard(fresh);
        if (fresh.macroTargets) {
          const minP = fresh.macroTargets.minProteinGrams;
          const maxP = fresh.macroTargets.maxProteinGrams;
          setAvgProteinGrams(Math.round((minP + maxP) / 2));
          setAvgKcal(fresh.macroTargets.maxKcal);
        }
        setPlanStatus({ state: 'done', message: '✓ Synket med Supabase' });
      } else {
        const loaded = await loadUserDashboard(currentUser.id, [], undefined, currentUser.email);
        setUserDashboard(loaded);
        setPlanStatus({
          state: 'done',
          message: cloudSyncStatus.state === 'ERROR' ? `Sky-status: ${cloudSyncStatus.message}` : '✓ Dashboard oppdatert'
        });
      }
    } catch {
      setPlanStatus({
        state: 'done',
        message: cloudSyncStatus.state === 'ERROR' ? `Sky-status: ${cloudSyncStatus.message}` : 'Synk fullført lokalt'
      });
    }
  };

  // 1. Initialiser autentisering og global status ved oppstart (starter alltid 'idle' uten svevende boble)
  useEffect(() => {
    let fadeoutTimer: NodeJS.Timeout | null = null;

    const handleStatusEvent = (e: Event) => {
      const customEvent = e as CustomEvent<{ state: 'working' | 'done'; message?: string; timestamp?: string }>;
      if (!customEvent.detail) return;
      const { state, message, timestamp } = customEvent.detail;

      if (fadeoutTimer) {
        clearTimeout(fadeoutTimer);
        fadeoutTimer = null;
      }

      if (state === 'working') {
        setPlanStatus({
          state: 'working',
          message: message || 'Jobber med ny ukeplan & stil...'
        });
      } else if (state === 'done') {
        const nowFormatted = timestamp || new Date().toLocaleTimeString('nb-NO', {
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit'
        });
        setPlanStatus({
          state: 'done',
          message: message || `Stil & ukeplan oppdatert · kl. ${nowFormatted}`,
          timestamp: nowFormatted
        });

        // Automatisk tilbakestill til 'idle' etter 2.5 sekunder så ingenting svever permanent!
        fadeoutTimer = setTimeout(() => {
          setPlanStatus({ state: 'idle', message: '' });
        }, 2500);
      }
    };

    if (typeof window !== 'undefined') {
      window.addEventListener('matplan_plan_status', handleStatusEvent);
    }

    const session = getCurrentAuthSession();
    if (
      session?.user &&
      !isDemoAccount(session.user) &&
      session.user.provider !== 'google_email'
    ) {
      setCurrentUser(session.user);
    } else {
      if (session?.user) {
        signOutGoogleSession();
      }
      setCurrentUser(null);
    }
    setAuthInitialized(true);

    const unsubscribe = subscribeToAuthChange((newSession) => {
      if (
        newSession?.user &&
        !isDemoAccount(newSession.user) &&
        newSession.user.provider !== 'google_email'
      ) {
        setCurrentUser(newSession.user);
      } else {
        setCurrentUser(null);
      }
    });

    return () => {
      unsubscribe();
      if (typeof window !== 'undefined') {
        window.removeEventListener('matplan_plan_status', handleStatusEvent);
      }
    };
  }, []);

  // 1a. Automatisk fadeout for status-boblen når oppgaven er fullført (3.5 sekunder)
  useEffect(() => {
    if (planStatus.state === 'done') {
      const timer = setTimeout(() => {
        setPlanStatus({ state: 'idle', message: '' });
      }, 3500);
      return () => clearTimeout(timer);
    }
  }, [planStatus.state, planStatus.message]);

  // 1b. Sanntids Live Sync for felles husstand over BroadcastChannel og sky
  useEffect(() => {
    const unsubscribe = subscribeToHouseholdSync((updatedDashboard) => {
      setUserDashboard(updatedDashboard);
      if (updatedDashboard.macroTargets) {
        const minP = updatedDashboard.macroTargets.minProteinGrams;
        const maxP = updatedDashboard.macroTargets.maxProteinGrams;
        setAvgProteinGrams(Math.round((minP + maxP) / 2));
        setAvgKcal(updatedDashboard.macroTargets.maxKcal);
      }
    });
    return () => unsubscribe();
  }, []);

  // 2. Last brukerens personlige dashboard når aktiv bruker endres
  useEffect(() => {
    if (!currentUser) {
      setUserDashboard(null);
      setIsDashboardLoading(false);
      return;
    }

    const fetchDashboard = async () => {
      setIsDashboardLoading(true);
      try {
        const dashboard = await loadUserDashboard(currentUser.id, [], undefined, currentUser.email);
        setUserDashboard(dashboard);

        // Oppdater lokale nøkkeltall fra dashboard
        if (dashboard.macroTargets) {
          const minP = dashboard.macroTargets.minProteinGrams;
          const maxP = dashboard.macroTargets.maxProteinGrams;
          setAvgProteinGrams(Math.round((minP + maxP) / 2));
          setAvgKcal(dashboard.macroTargets.maxKcal);
        }
      } catch (err) {
        console.warn('Kunne ikke laste dashboard:', err);
      } finally {
        setIsDashboardLoading(false);
      }
    };

    fetchDashboard();
  }, [currentUser?.id, currentUser?.email]);

  // 2b. Sanntids sky-synk mellom enheter (f.eks. Mac og iPhone) via Supabase polling, visibilitychange og focus
  useEffect(() => {
    if (!currentUser) return;

    let lastWakeSync = 0;
    const syncCloud = async () => {
      try {
        const cloudData = await pullLatestFromSupabase(currentUser.id, currentUser.email);
        if (cloudData && cloudData.updatedAt !== userDashboard?.updatedAt) {
          setUserDashboard(cloudData);
          if (cloudData.macroTargets) {
            const minP = cloudData.macroTargets.minProteinGrams;
            const maxP = cloudData.macroTargets.maxProteinGrams;
            setAvgProteinGrams(Math.round((minP + maxP) / 2));
            setAvgKcal(cloudData.macroTargets.maxKcal);
          }
        }
      } catch {
        // Ignorer bakgrunnsfeil
      }
    };

    const intervalId = setInterval(syncCloud, 5000);
    const onWakeup = () => {
      const now = Date.now();
      if (now - lastWakeSync > 10000) {
        lastWakeSync = now;
        syncCloud();
      }
    };
    const onVisibilityChange = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        onWakeup();
      }
    };

    window.addEventListener('focus', onWakeup);
    window.addEventListener('online', onWakeup);
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }

    return () => {
      clearInterval(intervalId);
      window.removeEventListener('focus', onWakeup);
      window.removeEventListener('online', onWakeup);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
    };
  }, [currentUser?.id, currentUser?.email, userDashboard?.updatedAt]);

  // 3. Render ekte Google Identity Services knapp
  useEffect(() => {
    if (currentUser || !authInitialized) return;
    let cancelled = false;
    setGoogleAuthState('loading');
    setGoogleAuthError(null);

    if (!isGoogleGsiConfigured()) {
      setGoogleAuthState('error');
      setGoogleAuthError('Google-innlogging er ikke konfigurert i miljøet ennå.');
      return;
    }

    initGoogleIdentityServices({
      onSignIn: (session) => {
        if (!cancelled) {
          setCurrentUser(session.user);
        }
      },
      onError: () => {
        if (!cancelled) {
          setGoogleAuthState('error');
          setGoogleAuthError('Kunne ikke fullføre Google-innlogging. Prøv igjen eller last siden på nytt.');
        }
      }
    })
      .then((ready) => {
        if (cancelled) return;
        if (ready && googleButtonContainerRef.current) {
          googleButtonContainerRef.current.innerHTML = '';
          const rendered = renderGoogleSignInButton(googleButtonContainerRef.current, {
            theme: 'outline',
            shape: 'pill',
            size: 'large',
            text: 'signin_with',
            locale: 'nb'
          });
          if (rendered) {
            setGoogleAuthState('ready');
          } else {
            setGoogleAuthState('error');
            setGoogleAuthError('Kunne ikke vise Google-knappen. Sjekk om en adblocker hindrer skriptet.');
          }
        } else {
          setGoogleAuthState('error');
          setGoogleAuthError('Google-innlogging ble stoppet av adblocker eller nettverksfeil.');
        }
      })
      .catch(() => {
        if (!cancelled) {
          setGoogleAuthState('error');
          setGoogleAuthError('Uventet feil ved lasting av Google-innlogging.');
        }
      });

    return () => {
      cancelled = true;
    };
  }, [currentUser, authInitialized]);

  // Håndter oppdatering av dashboard fra preferanser eller andre visninger
  const handleDashboardUpdated = (updated: UserDashboardData) => {
    setUserDashboard(updated);
    if (updated.customMealPlan) {
      setActiveMealPlan(updated.customMealPlan);
      if (updated.customMealPlan.shoppingList) {
        setActiveShoppingList(updated.customMealPlan.shoppingList);
        setShoppingListCount(updated.customMealPlan.shoppingList.length);
      }
    }
    if (updated.macroTargets) {
      const minP = updated.macroTargets.minProteinGrams;
      const maxP = updated.macroTargets.maxProteinGrams;
      setAvgProteinGrams(Math.round((minP + maxP) / 2));
      setAvgKcal(updated.macroTargets.maxKcal);
    }
  };

  // Håndter oppdatering av ukeplan fra MealPlanView (f.eks. ved makrojustering)
  const handleMealPlanUpdated = (newPlan: WeeklyMealPlanResponse) => {
    setActiveMealPlan(newPlan);
    if (newPlan.shoppingList) {
      setActiveShoppingList(newPlan.shoppingList);
      setShoppingListCount(newPlan.shoppingList.length);
    }
    if (newPlan.days && newPlan.days.length > 0) {
      const pSum = newPlan.days.reduce((acc, d) => acc + d.macros.proteinGramsPerPerson, 0);
      const kSum = newPlan.days.reduce((acc, d) => acc + d.macros.kcalPerPerson, 0);
      setAvgProteinGrams(Math.round(pSum / newPlan.days.length));
      setAvgKcal(Math.round(kSum / newPlan.days.length));
    }
  };

  // Logg ut
  const handleLogOut = () => {
    signOutGoogleSession();
    setCurrentUser(null);
    setUserDashboard(null);
    setActiveMealPlan(null);
  };

  if (!authInitialized) {
    return (
      <div className="min-h-screen bg-[#FAF7F2] flex items-center justify-center text-[#5C544B]">
        <RefreshCw className="w-8 h-8 animate-spin text-[#4E6E58]" />
      </div>
    );
  }

  // 4. INNLOGGINGSSKJERM DERSOM INGEN BRUKER ER LOGGET INN
  if (!currentUser) {
    return (
      <div className="min-h-screen bg-[#FAF7F2] text-[#26221E] flex flex-col justify-center items-center p-4 sm:p-6 selection:bg-[#EBF1EC] selection:text-[#26221E]">
        <div className="max-w-md w-full bg-[#FFFDF9] border border-[#E6DFD3] rounded-3xl p-7 sm:p-9 shadow-soft-card space-y-6 text-center">
          {/* Logo & Tittel */}
          <div className="flex flex-col items-center space-y-2.5">
            <div className="w-14 h-14 rounded-2xl bg-[#EBF1EC] border border-[#C9DEC9] flex items-center justify-center text-[#4E6E58]">
              <UtensilsCrossed className="w-7 h-7 text-[#4E6E58]" />
            </div>
            <h1 className="text-2xl sm:text-3xl font-serif font-medium text-[#26221E] tracking-tight">
              Matplan & Tilbuds-Radar
            </h1>
            <p className="text-xs sm:text-sm text-[#5C544B] leading-relaxed max-w-sm">
              Ditt private kjøkken eller felles samboer-husstand. Logg inn med Google for å synkronisere ukeplan, kjøkkenskap og handleliste på tvers av enheter.
            </p>
          </div>

          {/* Trygghetsmerker */}
          <div className="flex flex-wrap items-center justify-center gap-2 text-[11px] font-medium text-[#36513F]">
            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#EBF1EC] border border-[#C9DEC9]">
              <ShieldCheck className="w-3.5 h-3.5 text-[#4E6E58]" />
              100 % Vegansk & Peanøttfri
            </span>
            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#F2EDE4] border border-[#E6DFD3] text-[#5C544B]">
              Privat eller Samboer-synk
            </span>
          </div>

          {/* Google Identity Services innlogging */}
          <div className="pt-2 border-t border-[#E6DFD3] space-y-4">
            {googleAuthState === 'loading' && (
              <div className="flex items-center justify-center gap-2 py-2 text-xs text-[#5C544B]">
                <RefreshCw className="w-4 h-4 animate-spin text-[#4E6E58]" />
                <span>Klargjør sikker Google-innlogging...</span>
              </div>
            )}

            <div
              ref={googleButtonContainerRef}
              className={`flex justify-center min-h-[44px] ${googleAuthState === 'error' ? 'hidden' : ''}`}
            />

            {googleAuthState === 'error' && (
              <div className="p-4 rounded-2xl bg-[#F9ECE7] border border-[#E8CEC5] text-left space-y-3">
                <div className="flex items-start gap-2.5">
                  <AlertCircle className="w-4 h-4 text-[#A64E36] shrink-0 mt-0.5" />
                  <div className="space-y-1">
                    <p className="text-xs font-semibold text-[#8F3F29]">
                      Google-innlogging kunne ikke lastes
                    </p>
                    <p className="text-xs text-[#5C544B] leading-relaxed">
                      {googleAuthError || 'En annonseblokkerer eller nettverksinnstilling kan ha stoppet Google-skriptet.'}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => typeof window !== 'undefined' && window.location.reload()}
                  className="w-full flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl bg-[#4E6E58] hover:bg-[#3F5B48] text-[#FFFDF9] text-xs font-semibold transition-colors min-h-[44px]"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>Last siden på nytt</span>
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }

  // 5. HOVEDAPPLIKASJON MED 4 FANER (NÅR INNLOGGET)
  const activeMacroTargets = userDashboard?.macroTargets;

  return (
    <div className="min-h-screen bg-[#FAF7F2] text-[#26221E] flex flex-col selection:bg-[#EBF1EC] selection:text-[#26221E]">
      {/* 1. TOPP-HEADER (Rolig og stilren i Nordisk Salvie & Alabaster) */}
      <header className="sticky top-0 z-40 bg-[#FAF7F2]/90 border-b border-[#E6DFD3] backdrop-blur-md">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex items-center justify-between h-16 sm:h-20 gap-3">
            {/* Logo */}
            <div
              onClick={() => setActiveTab('MEALPLAN')}
              className="flex items-center gap-3 cursor-pointer select-none"
            >
              <div className="w-10 h-10 rounded-xl bg-[#EBF1EC] text-[#4E6E58] border border-[#C9DEC9] flex items-center justify-center shrink-0">
                <UtensilsCrossed className="w-5 h-5 text-[#4E6E58]" />
              </div>
              <div>
                <h1 className="text-base sm:text-lg font-serif font-medium tracking-tight text-[#26221E] leading-tight">
                  Matplan
                </h1>
              </div>
            </div>

            {/* Desktop Topp-navigasjon (De 4 fanene) */}
            <nav className="hidden md:flex items-center gap-1.5 p-1 bg-[#F2EDE4] border border-[#E6DFD3] rounded-2xl">
              <button
                type="button"
                onClick={() => setActiveTab('MEALPLAN')}
                className={`flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-semibold transition-all min-h-[44px] ${
                  activeTab === 'MEALPLAN'
                    ? 'bg-[#FFFDF9] text-[#26221E] shadow-sm'
                    : 'text-[#5C544B] hover:text-[#26221E]'
                }`}
              >
                <UtensilsCrossed className="w-4 h-4" />
                <span>Ukemeny</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setInitialShoppingScope('ALL');
                  setActiveTab('RADAR');
                }}
                className={`flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-semibold transition-all min-h-[44px] ${
                  activeTab === 'RADAR'
                    ? 'bg-[#FFFDF9] text-[#26221E] shadow-sm'
                    : 'text-[#5C544B] hover:text-[#26221E]'
                }`}
              >
                <ShoppingBag className="w-4 h-4" />
                <span>Handleliste</span>
                {shoppingListCount > 0 && (
                  <span className="ml-0.5 px-1.5 py-0.2 rounded-md bg-[#F9ECE7] text-[10px] font-bold text-[#8F3F29] border border-[#E8CEC5]">
                    {shoppingListCount}
                  </span>
                )}
              </button>

              <button
                type="button"
                onClick={() => setActiveTab('INVENTORY')}
                className={`flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-semibold transition-all min-h-[44px] ${
                  activeTab === 'INVENTORY'
                    ? 'bg-[#FFFDF9] text-[#26221E] shadow-sm'
                    : 'text-[#5C544B] hover:text-[#26221E]'
                }`}
              >
                <Boxes className="w-4 h-4" />
                <span>Kjøkkenskap</span>
                <span className="ml-0.5 px-1.5 py-0.2 rounded-md bg-[#EBF1EC] text-[10px] font-bold text-[#36513F] border border-[#C9DEC9]">
                  {inStockCount}/{totalItemsCount}
                </span>
              </button>

              <button
                type="button"
                onClick={() => setActiveTab('PREFERENCES')}
                className={`flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-semibold transition-all min-h-[44px] ${
                  activeTab === 'PREFERENCES'
                    ? 'bg-[#FFFDF9] text-[#26221E] shadow-sm'
                    : 'text-[#5C544B] hover:text-[#26221E]'
                }`}
              >
                <SlidersHorizontal className="w-4 h-4" />
                <span>Preferanser</span>
              </button>
            </nav>

            {/* Header-handlinger: Kart-knapp, Sky-synk & Brukerprofil */}
            <div className="flex items-center gap-2">
              {/* Rute & Kart-knapp (rent, diskret ikon i headeren i stedet for svevende boble på mobil) */}
              <button
                type="button"
                onClick={() => setIsGlobalMapModalOpen(true)}
                className="flex items-center gap-1.5 px-2.5 py-1.5 sm:px-3 sm:py-1.5 rounded-full bg-[#FFFDF9] hover:bg-[#F2EDE4] border border-[#E6DFD3] text-xs font-medium text-[#26221E] transition-all min-h-[44px]"
                title="Åpne butikk-rute og tilbudskart"
              >
                <MapPin className="w-3.5 h-3.5 text-[#4A6B7C]" />
                <span className="hidden sm:inline text-xs font-medium text-[#5C544B]">Kart</span>
                {estimatedSavingsNok > 0 && (
                  <span className="px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-[#F9ECE7] text-[#8F3F29] border border-[#E8CEC5]">
                    Spar {Math.round(estimatedSavingsNok)} kr
                  </span>
                )}
              </button>

              {/* Sky-synk-indikator med sanntidsstatus (klikkbar for å tvinge øyeblikkelig henting) */}
              <button
                type="button"
                onClick={handleForceSync}
                className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-full bg-[#FFFDF9] hover:bg-[#F2EDE4] border border-[#E6DFD3] text-xs font-medium text-[#5C544B] transition-all min-h-[44px]"
                title={`Sky-status: ${cloudSyncStatus.message} · Klikk for å tvinge oppdatering`}
              >
                {cloudSyncStatus.state === 'SYNCED' && (
                  <>
                    <span className="w-2 h-2 rounded-full bg-[#4E6E58]" />
                    <span className="hidden sm:inline text-[#36513F] text-[11px] font-medium">Synket</span>
                  </>
                )}
                {cloudSyncStatus.state === 'SYNCING' && (
                  <>
                    <RefreshCw className="w-3 h-3 text-[#4A6B7C] animate-spin" />
                    <span className="hidden sm:inline text-[#35515F] text-[11px] font-medium">Synker...</span>
                  </>
                )}
                {cloudSyncStatus.state === 'LOCAL_ONLY' && (
                  <>
                    <span className="w-2 h-2 rounded-full bg-[#A64E36]" />
                    <span className="hidden sm:inline text-[#8F3F29] text-[11px] font-medium">Lokal</span>
                  </>
                )}
                {cloudSyncStatus.state === 'ERROR' && (
                  <>
                    <span className="w-2 h-2 rounded-full bg-[#A84448]" />
                    <span className="hidden sm:inline text-[#8B3337] text-[11px] font-medium">Synk-feil</span>
                  </>
                )}
              </button>

              {userDashboard?.household && (
                <button
                  type="button"
                  onClick={() => setActiveTab('PREFERENCES')}
                  className="hidden md:flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-[#F3EDF2] border border-[#DFD0DC] text-xs font-medium text-[#5E445A] hover:bg-[#EAE1E9] transition-colors min-h-[44px]"
                  title={`Felles husstand: ${userDashboard.household.name}`}
                >
                  <Users className="w-3.5 h-3.5 text-[#7A5C75]" />
                  <span className="max-w-[140px] truncate">{userDashboard.household.name.split('(')[0].trim()}</span>
                  <span className="w-2 h-2 rounded-full bg-[#4E6E58] ml-0.5" title="Sanntidssynk aktiv" />
                </button>
              )}

              <button
                type="button"
                onClick={() => setActiveTab('PREFERENCES')}
                className="flex items-center gap-2 p-1.5 sm:px-3 sm:py-1.5 rounded-full bg-[#FFFDF9] border border-[#E6DFD3] hover:bg-[#F2EDE4] transition-colors min-h-[44px]"
                title="Gå til Preferanser & Google SSO"
              >
                {currentUser.pictureUrl ? (
                  <img
                    src={currentUser.pictureUrl}
                    alt={currentUser.name}
                    className="w-7 h-7 rounded-full border border-[#D4CBB9] object-cover"
                  />
                ) : (
                  <div className="w-7 h-7 rounded-full bg-[#EBF1EC] border border-[#C9DEC9] flex items-center justify-center text-xs font-semibold text-[#4E6E58]">
                    {currentUser.name.charAt(0)}
                  </div>
                )}
                <span className="text-xs font-medium text-[#26221E] hidden sm:inline-block max-w-[110px] truncate">
                  {currentUser.givenName || currentUser.name.split(' ')[0]}
                </span>
              </button>

              <button
                type="button"
                onClick={handleLogOut}
                className="p-2 rounded-xl text-[#665D53] hover:text-[#A84448] hover:bg-[#FBEFEF] transition-colors min-h-[44px] hidden sm:flex items-center justify-center"
                title="Logg ut"
              >
                <LogOut className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>
      </header>

      {/* 2. HOVEDINNHOLD */}
      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-5 pb-24 md:pb-8">
        {(activeTab === 'MEALPLAN' || activeTab === 'RADAR') && (
          <OfferStatusBanner dataset={offersDataset} />
        )}

        {activeTab === 'MEALPLAN' && (
          <MealPlanView
            currentUser={currentUser}
            userDashboard={userDashboard || undefined}
            isDashboardLoading={isDashboardLoading}
            macroTargets={activeMacroTargets}
            chefModes={userDashboard?.chefModes}
            onPlanUpdated={handleMealPlanUpdated}
            onDashboardUpdated={handleDashboardUpdated}
            onNavigateToPreferences={() => setActiveTab('PREFERENCES')}
            onNavigateToShopping={(dayNum) => {
              setInitialShoppingScope(dayNum || 'ALL');
              setActiveTab('RADAR');
            }}
          />
        )}

        {activeTab === 'RADAR' && (
          <OffersRadarView
            currentUser={currentUser}
            dashboard={userDashboard || undefined}
            onDashboardUpdated={handleDashboardUpdated}
            initialShoppingList={activeShoppingList}
            initialOffersDataset={offersDataset}
            mealPlan={activeMealPlan || userDashboard?.customMealPlan}
            initialScope={initialShoppingScope}
            onRouteCalculated={(route) => {
              setGlobalRouteData(route);
              const savings =
                route?.bestComboRoute?.combinedSavingsNok ??
                route?.singleStoreRanking?.[0]?.estimatedTotalSavingsNok ??
                0;
              setEstimatedSavingsNok(savings);
            }}
            onOpenMapModal={() => setIsGlobalMapModalOpen(true)}
          />
        )}

        {activeTab === 'INVENTORY' && (
          <InventoryView
            currentUser={currentUser}
            dashboard={userDashboard || undefined}
            onDashboardUpdated={handleDashboardUpdated}
          />
        )}

        {activeTab === 'PREFERENCES' && userDashboard && (
          <PreferencesAdminView
            currentUser={currentUser}
            dashboard={userDashboard}
            onDashboardUpdated={handleDashboardUpdated}
            onUserSwitched={(newUser) => setCurrentUser(newUser)}
            onLoggedOut={handleLogOut}
          />
        )}
      </main>

      {/* 3. MOBIL BUNN-NAVIGASJON (iPhone iOS HIG Bottom Tab Bar, min-h-[56px], safe-area) */}
      <nav className="md:hidden fixed bottom-0 left-0 right-0 z-40 bg-[#FFFDF9]/95 border-t border-[#E6DFD3] backdrop-blur-xl px-2 py-1.5 flex items-center justify-around shadow-[0_-4px_20px_-6px_rgba(38,34,30,0.06)] pb-[max(0.5rem,env(safe-area-inset-bottom))]">
        <button
          type="button"
          onClick={() => setActiveTab('MEALPLAN')}
          className={`flex flex-col items-center justify-center gap-1 py-1 px-3 rounded-2xl transition-all min-h-[48px] flex-1 ${
            activeTab === 'MEALPLAN' ? 'text-[#4E6E58] font-semibold' : 'text-[#665D53] hover:text-[#26221E]'
          }`}
        >
          <UtensilsCrossed className="w-5 h-5" />
          <span className="text-[10px]">Ukemeny</span>
        </button>

        <button
          type="button"
          onClick={() => {
            setInitialShoppingScope('ALL');
            setActiveTab('RADAR');
          }}
          className={`flex flex-col items-center justify-center gap-1 py-1 px-3 rounded-2xl transition-all min-h-[48px] flex-1 relative ${
            activeTab === 'RADAR' ? 'text-[#4E6E58] font-semibold' : 'text-[#665D53] hover:text-[#26221E]'
          }`}
        >
          <ShoppingBag className="w-5 h-5" />
          <span className="text-[10px]">Handleliste</span>
          {shoppingListCount > 0 && (
            <span className="absolute top-0.5 right-3 px-1.5 py-0.2 rounded-full text-[9px] font-bold bg-[#A64E36] text-[#FFFDF9]">
              {shoppingListCount}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('INVENTORY')}
          className={`flex flex-col items-center justify-center gap-1 py-1 px-3 rounded-2xl transition-all min-h-[48px] flex-1 ${
            activeTab === 'INVENTORY' ? 'text-[#4E6E58] font-semibold' : 'text-[#665D53] hover:text-[#26221E]'
          }`}
        >
          <Boxes className="w-5 h-5" />
          <span className="text-[10px]">Kjøkkenskap</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('PREFERENCES')}
          className={`flex flex-col items-center justify-center gap-1 py-1 px-3 rounded-2xl transition-all min-h-[48px] flex-1 ${
            activeTab === 'PREFERENCES' ? 'text-[#4E6E58] font-semibold' : 'text-[#665D53] hover:text-[#26221E]'
          }`}
        >
          <SlidersHorizontal className="w-5 h-5" />
          <span className="text-[10px]">Preferanser</span>
        </button>
      </nav>

      {/* 4. GLOBALT FLYTENDE KART-BOBLE (Synlig på ALLE faner) */}
      <FloatingRouteMapButton
        routeData={globalRouteData}
        estimatedSavingsNok={estimatedSavingsNok}
        isOpen={isGlobalMapModalOpen}
        onOpenChange={setIsGlobalMapModalOpen}
      />

      {/* 5. GLOBALT STATUS-VARSEL (vises kun under aktiv oppdatering, forsvinner automatisk etter 2.5s) */}
      {planStatus.state !== 'idle' && (
        <div className="fixed bottom-20 md:bottom-6 left-4 z-40 max-w-[calc(100vw-2rem)] md:max-w-md pointer-events-auto">
          {planStatus.state === 'working' ? (
            <div className="flex items-center gap-2.5 px-3.5 py-2 sm:px-4 sm:py-2.5 rounded-full bg-[#FFFDF9]/95 backdrop-blur-xl ring-1 ring-[#D4CBB9] text-[#8F3F29] shadow-floating text-xs font-semibold animate-in fade-in slide-in-from-bottom-2 duration-300">
              <span className="relative flex h-2 w-2 shrink-0">
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-[#A64E36] opacity-75"></span>
                <span className="relative inline-flex rounded-full h-2 w-2 bg-[#A64E36]"></span>
              </span>
              <RefreshCw className="w-3.5 h-3.5 animate-spin text-[#A64E36] shrink-0" />
              <span className="truncate">{planStatus.message}</span>
            </div>
          ) : (
            <div className="flex items-center gap-2 px-3.5 py-2 sm:px-4 sm:py-2.5 rounded-full bg-[#FFFDF9]/95 backdrop-blur-xl ring-1 ring-[#C9DEC9] text-[#36513F] shadow-floating text-xs font-semibold animate-in fade-in slide-in-from-bottom-2 duration-300">
              <span className="relative flex h-2 w-2 shrink-0">
                <span className="relative inline-flex rounded-full h-2 w-2 bg-[#4E6E58]"></span>
              </span>
              <CheckCircle2 className="w-3.5 h-3.5 text-[#4E6E58] shrink-0" />
              <span className="truncate">{planStatus.message}</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
