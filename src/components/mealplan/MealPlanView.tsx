'use client';

import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  Calendar,
  ChefHat,
  Dumbbell,
  Flame,
  Wheat,
  Activity,
  ShieldCheck,
  CheckCircle2,
  ShoppingCart,
  Clock,
  Users,
  ChevronRight,
  ChevronDown,
  ChevronUp,
  RefreshCw,
  ArrowRight,
  SlidersHorizontal,
  Sparkles
} from 'lucide-react';
import {
  DEFAULT_USER_MACRO_TARGETS,
  cleanSlug,
  getIngredientNutritionPer100g,
  scaleMealPlanToMacroTargets
} from '../../services/mealplan/dynamicMacroScaler';
import {
  buildNormalizedWeeklyPlan,
  generatePersonalWeeklyPlanWithAi,
  swapSingleDayRecipeWithAi
} from '../../services/mealplan/aiChefClient';
import {
  findMatchingOffersForIngredientName,
  getStoreChainBadgeStyle
} from '../../services/offers/offerMatcher';
import FlyerPageModal from '../common/FlyerPageModal';
import type {
  ChefModePreferences,
  InventoryItem,
  MealPlanDay,
  NormalizedOffer,
  RecipeIngredient,
  UserMacroTargets,
  WeeklyMealPlanResponse
} from '../../types/contracts';
import type { GoogleUserProfile } from '../../services/auth/googleSsoService';
import type { UserDashboardData } from '../../services/db/userDatabaseService';
import { saveUserDashboard, syncInventoryWithUserStock } from '../../services/db/userDatabaseService';

export function getShortDishName(title: string): string {
  const lower = title.toLowerCase();

  // 1. Nøytrale & Tilbudsbaserte retter
  if (lower.includes('jasminris') && lower.includes('tofu')) return 'Jasminris & Tofu';
  if (lower.includes('jasminris') && lower.includes('brokkoli')) return 'Jasminris & Brokkoli';
  if (lower.includes('høstgryte') || (lower.includes('potet') && lower.includes('rotmiks'))) return 'Potet & Rotmiks';
  if (lower.includes('kålrot') || (lower.includes('gulrot') && lower.includes('linse'))) return 'Kålrot & Linsegryte';
  if (lower.includes('mandelpotet') || (lower.includes('potet') && lower.includes('kikert'))) return 'Bakt Mandelpotet';
  if (lower.includes('hurtigpotet') || (lower.includes('potet') && lower.includes('bønner'))) return 'Potet & Bønner';
  if (lower.includes('jasminris') && lower.includes('gulrot')) return 'Jasminris & Gulrot';

  // 2. Etniske stiler
  if (lower.includes('gochujang') || lower.includes('koreansk')) return 'Koreansk Tofu';
  if (lower.includes('dal') || (lower.includes('indisk') && lower.includes('linse'))) return 'Indisk Linse-Dal';
  if (lower.includes('fusilli') || lower.includes('pasta')) return 'Kremet Kikertpasta';
  if (lower.includes('tempeh') || lower.includes('miso')) return 'Miso Tempeh';
  if (lower.includes('tikka')) return 'Kikerter Tikka';
  if (lower.includes('ramen')) return 'Kremet Ramen';
  if (lower.includes('burrito') || lower.includes('fajita')) return 'Burrito Bowl';
  if (lower.includes('shawarma')) return 'Shawarma Bowl';
  if (lower.includes('curry')) return 'Thai Curry';

  // 3. Generell rensing for vilkårlige retter
  let cleaned = title
    .replace(/med\s+.*$/i, '')
    .replace(/^kundeavis-(favoritt|kupp):\s*/i, '')
    .replace(/^ukens tilbudskupp:\s*/i, '')
    .replace(/^høstgryte på tilbud:\s*/i, '')
    .replace(/^(15|18|20)-min\s+(rask\s+(nøytral\s+)?)?/i, '')
    .replace(/High-Protein\s+/gi, '')
    .replace(/Duftende\s+/gi, '')
    .replace(/Sprøstekt\s+TRS\s+/gi, '')
    .replace(/Sprøstekt\s+/gi, '')
    .replace(/Crispy\s+/gi, '')
    .replace(/Power\s+Bowl/gi, 'Bowl')
    .replace(/Rustikk\s+/gi, '')
    .replace(/&amp;/g, '&')
    .replace(/[&–—\-]\s*$/g, '')
    .trim();

  const words = cleaned.split(/\s+/).filter(Boolean);
  while (words.length > 0 && /^[&–—\-og]+$/i.test(words[words.length - 1])) {
    words.pop();
  }

  if (words.length > 3) {
    cleaned = words.slice(0, 3).join(' ');
  } else {
    cleaned = words.join(' ');
  }

  return cleaned.replace(/[-&–—]\s*$/, '').trim() || title;
}

interface MealPlanViewProps {
  currentUser?: GoogleUserProfile;
  userDashboard?: UserDashboardData;
  isDashboardLoading?: boolean;
  macroTargets?: UserMacroTargets;
  chefModes?: ChefModePreferences;
  weeklyOffers?: NormalizedOffer[];
  onPlanUpdated?: (newPlan: WeeklyMealPlanResponse) => void;
  onDashboardUpdated?: (updated: UserDashboardData) => void;
  onNavigateToPreferences?: () => void;
  onNavigateToShopping?: (dayNumber?: 1 | 2 | 3 | 4 | 5) => void;
  className?: string;
}

export default function MealPlanView({
  currentUser,
  userDashboard,
  isDashboardLoading = false,
  macroTargets = DEFAULT_USER_MACRO_TARGETS,
  chefModes,
  weeklyOffers: weeklyOffersProp,
  onPlanUpdated,
  onDashboardUpdated,
  onNavigateToPreferences,
  onNavigateToShopping,
  className = ''
}: MealPlanViewProps) {
  const [mealPlanData, setMealPlanData] = useState<WeeklyMealPlanResponse | null>(null);
  const [selectedDayNumber, setSelectedDayNumber] = useState<1 | 2 | 3 | 4 | 5>(1);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [weeklyOffersState, setWeeklyOffersState] = useState<NormalizedOffer[]>(weeklyOffersProp || []);
  const [selectedFlyerOffer, setSelectedFlyerOffer] = useState<NormalizedOffer | null>(null);

  // Last ukens tilbud hvis ikke sendt som prop
  useEffect(() => {
    if (weeklyOffersProp && weeklyOffersProp.length > 0) {
      setWeeklyOffersState(weeklyOffersProp);
      return;
    }
    fetch('./data/weekly-offers.json')
      .catch(() => fetch('/data/weekly-offers.json'))
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data?.offers && Array.isArray(data.offers)) {
          setWeeklyOffersState(data.offers);
        }
      })
      .catch(() => {});
  }, [weeklyOffersProp]);

  // Progressive Disclosure: Skjul/vis ingredienser og steg
  const [isIngredientsOpen, setIsIngredientsOpen] = useState<boolean>(false);
  const [isStepsOpen, setIsStepsOpen] = useState<boolean>(false);
  const [swappingDay, setSwappingDay] = useState<boolean>(false);
  const [generatingWeeklyAi, setGeneratingWeeklyAi] = useState<boolean>(false);
  const autoAddedItemIdsRef = useRef<Set<string>>(new Set());

  // Henter effektivt inventar ved å flette base-inventar med userDashboard
  const getEffectiveInventory = async (): Promise<InventoryItem[]> => {
    let baseItems: InventoryItem[] = [];
    if (userDashboard?.customInventoryItems && Array.isArray(userDashboard.customInventoryItems) && userDashboard.customInventoryItems.length > 0) {
      baseItems = [...userDashboard.customInventoryItems];
    } else {
      try {
        const res = await fetch('./data/inventory.json')
          .catch(() => fetch('/matplanpluss/data/inventory.json'))
          .catch(() => fetch('/data/inventory.json'));
        if (res.ok) {
          baseItems = (await res.json()) as InventoryItem[];
        }
      } catch {}
    }

    if (userDashboard?.inventoryStockMap && baseItems.length > 0) {
      return syncInventoryWithUserStock(baseItems, userDashboard.inventoryStockMap);
    }
    return baseItems;
  };

  // Oppdaterer inStock-flagg på alle ingredienser i en ukeplan basert på brukerens inventoryStockMap
  const applyStockMapToPlan = (plan: WeeklyMealPlanResponse, stockMap?: Record<string, boolean>): WeeklyMealPlanResponse => {
    if (!stockMap || Object.keys(stockMap).length === 0) return plan;
    const updatedDays = plan.days.map((day) => ({
      ...day,
      ingredients: day.ingredients.map((ing) => {
        const baseSlug = cleanSlug(ing.name.split('(')[0].trim());
        const fullSlug = cleanSlug(ing.name);
        const ingId = ing.name.toLowerCase().trim().replace(/[^a-z0-9æøå]/gi, '-');

        let inStock = ing.inStock;
        if (stockMap[baseSlug] !== undefined) {
          inStock = stockMap[baseSlug];
        } else if (stockMap[fullSlug] !== undefined) {
          inStock = stockMap[fullSlug];
        } else if (stockMap[ingId] !== undefined) {
          inStock = stockMap[ingId];
        }

        return { ...ing, inStock };
      })
    }));
    return {
      ...plan,
      days: updatedDays
    };
  };

  // Toveis hurtig-toggle direkte fra oppskriftens ingrediensliste:
  // Kjøp -> På lager (legges til i kjøkkenskapet) og På lager -> Kjøp (angres / slettes hvis nyopprettet)
  const handleToggleIngredientStock = (ing: RecipeIngredient) => {
    if (!mealPlanData?.days) return;

    const baseItems: InventoryItem[] = [...(userDashboard?.customInventoryItems ?? [])];
    const fullSlug = cleanSlug(ing.name);
    const baseName = ing.name.split('(')[0].trim() || ing.name;
    const canonicalId = cleanSlug(baseName) || fullSlug;
    const nextInStock = !ing.inStock;

    const existingIndex = baseItems.findIndex(
      (item) =>
        item.id === canonicalId ||
        item.id === fullSlug ||
        cleanSlug(item.name) === canonicalId ||
        cleanSlug(item.name) === fullSlug ||
        item.searchKeywords?.some((k) => cleanSlug(k) === canonicalId || cleanSlug(k) === fullSlug)
    );
    const existing = existingIndex >= 0 ? baseItems[existingIndex] : undefined;

    let nextItems: InventoryItem[] = [...baseItems];
    const updatedStockMap: Record<string, boolean> = { ...(userDashboard?.inventoryStockMap || {}) };

    if (nextInStock) {
      if (existing) {
        nextItems[existingIndex] = { ...existing, inStock: true };
        updatedStockMap[existing.id] = true;
        updatedStockMap[canonicalId] = true;
      } else {
        const nutrition = getIngredientNutritionPer100g(baseName, baseItems);
        const newItem: InventoryItem = {
          id: canonicalId,
          name: baseName,
          category: ing.category || 'Annet',
          inStock: true,
          proteinPer100g: nutrition.protein,
          kcalPer100g: nutrition.kcal,
          isCarbBase: /ris|potet|pasta|fusilli|quinoa|nudler|havre/i.test(baseName),
          searchKeywords: [baseName.toLowerCase()]
        };
        nextItems.push(newItem);
        autoAddedItemIdsRef.current.add(canonicalId);
        updatedStockMap[canonicalId] = true;
      }
    } else {
      if (existing && autoAddedItemIdsRef.current.has(existing.id)) {
        nextItems = nextItems.filter((item) => item.id !== existing.id);
        autoAddedItemIdsRef.current.delete(existing.id);
        updatedStockMap[existing.id] = false;
        updatedStockMap[canonicalId] = false;
      } else if (existing) {
        nextItems[existingIndex] = { ...existing, inStock: false };
        updatedStockMap[existing.id] = false;
        updatedStockMap[canonicalId] = false;
      } else {
        updatedStockMap[canonicalId] = false;
        updatedStockMap[fullSlug] = false;
      }
    }

    // 0 ms optimistisk oppdatering på tvers av alle 5 dager i ukeplanen
    const updatedDays = mealPlanData.days.map((day) => ({
      ...day,
      ingredients: day.ingredients.map((dIng) => {
        const dBaseSlug = cleanSlug(dIng.name.split('(')[0].trim());
        const dFullSlug = cleanSlug(dIng.name);
        if (dBaseSlug === canonicalId || dFullSlug === fullSlug) {
          return { ...dIng, inStock: nextInStock };
        }
        return dIng;
      })
    }));

    const normalized = buildNormalizedWeeklyPlan(
      updatedDays,
      nextItems,
      weeklyOffersState,
      macroTargets,
      chefModes
    );

    setMealPlanData(normalized.plan);
    onPlanUpdated?.(normalized.plan);

    if (currentUser?.id) {
      saveUserDashboard(currentUser.id, {
        email: currentUser.email,
        customInventoryItems: nextItems,
        inventoryStockMap: updatedStockMap,
        inventoryInitialized: true,
        customMealPlan: normalized.plan
      })
        .then((saved) => {
          onDashboardUpdated?.(saved);
        })
        .catch((err) => {
          console.warn('Kunne ikke synke kjøkkenskapstatus til skyen:', err);
        });
    }

    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('matplan_plan_status', {
          detail: {
            state: 'done',
            message: nextInStock
              ? `Lagt i kjøkkenskap: ${baseName} (trykk igjen for å angre)`
              : `Satt tilbake til kjøp: ${baseName}`
          }
        })
      );
    }
  };

  // Generer helt ny ukeplan med KI-kokken (eller lokal motor som fallback)
  const handleGenerateAiWeeklyPlan = async () => {
    if (generatingWeeklyAi) return;
    setGeneratingWeeklyAi(true);
    setError(null);

    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('matplan_plan_status', {
          detail: {
            state: 'working',
            message: 'KI-kokken komponerer ny ukeplan tilpasset dine mål & tilbud...'
          }
        })
      );
    }

    try {
      const inventory = await getEffectiveInventory();
      const result = await generatePersonalWeeklyPlanWithAi({
        inventory,
        offers: weeklyOffersState,
        macroTargets,
        chefModes
      });

      setMealPlanData(result.plan);
      onPlanUpdated?.(result.plan);

      if (currentUser?.id) {
        const saved = await saveUserDashboard(currentUser.id, {
          email: currentUser.email,
          customMealPlan: result.plan
        });
        onDashboardUpdated?.(saved);
      }

      if (typeof window !== 'undefined') {
        const timeStr = new Date().toLocaleTimeString('nb-NO', {
          hour: '2-digit',
          minute: '2-digit'
        });
        window.dispatchEvent(
          new CustomEvent('matplan_plan_status', {
            detail: {
              state: 'done',
              message: `${result.usedAi ? '✨ KI-kokk' : '✓ Lokal motor'}: Ny ukeplan klar · kl. ${timeStr}`,
              timestamp: timeStr
            }
          })
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Kunne ikke generere ny ukeplan');
    } finally {
      setGeneratingWeeklyAi(false);
    }
  };

  // Bytt ut dagens rett med KI-kokken (eller lokal motor som fallback)
  const handleSwapCurrentDayRecipe = async () => {
    if (!mealPlanData?.days || !currentDay || swappingDay) return;
    setSwappingDay(true);

    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('matplan_plan_status', {
          detail: {
            state: 'working',
            message: `Finner ny oppskrift for ${currentDay.dayName}...`
          }
        })
      );
    }

    try {
      const inventory = await getEffectiveInventory();
      const usedTitles = mealPlanData.days
        .filter((d) => d.dayNumber !== currentDay.dayNumber)
        .map((d) => d.title);

      const swapResult = await swapSingleDayRecipeWithAi({
        currentTitle: currentDay.title,
        dayNumber: currentDay.dayNumber,
        dayName: currentDay.dayName,
        inventory,
        offers: weeklyOffersState,
        macroTargets,
        chefModes,
        excludeTitles: usedTitles
      });

      const updatedDays = mealPlanData.days.map((d) =>
        d.dayNumber === currentDay.dayNumber ? swapResult.day : d
      );

      const normalized = buildNormalizedWeeklyPlan(
        updatedDays,
        inventory,
        weeklyOffersState,
        macroTargets,
        chefModes
      );

      setMealPlanData(normalized.plan);
      onPlanUpdated?.(normalized.plan);

      if (currentUser?.id) {
        const saved = await saveUserDashboard(currentUser.id, {
          email: currentUser.email,
          customMealPlan: normalized.plan
        });
        onDashboardUpdated?.(saved);
      }

      if (typeof window !== 'undefined') {
        const timeStr = new Date().toLocaleTimeString('nb-NO', {
          hour: '2-digit',
          minute: '2-digit'
        });
        window.dispatchEvent(
          new CustomEvent('matplan_plan_status', {
            detail: {
              state: 'done',
              message: `${swapResult.usedAi ? '✨ KI-kokk' : '✓'}: Byttet til ${getShortDishName(swapResult.day.title)} · kl. ${timeStr}`,
              timestamp: timeStr
            }
          })
        );
      }
    } catch (err) {
      console.warn('Feil ved bytte av oppskrift:', err);
    } finally {
      setSwappingDay(false);
    }
  };

  // Hent og skaler ukeplan basert på brukerens makromål og kokkens modus
  const fetchMealPlan = async () => {
    // Vent med å generere fallback-plan hvis sky-dashboardet fortsatt laster
    if (isDashboardLoading) {
      return;
    }

    setLoading(true);
    setError(null);

    // 0. Sjekk om sky-dashboardet har en customMealPlan
    if (userDashboard?.customMealPlan?.days && userDashboard.customMealPlan.days.length > 0) {
      const synchedPlan = applyStockMapToPlan(userDashboard.customMealPlan, userDashboard.inventoryStockMap);
      setMealPlanData(synchedPlan);
      setLoading(false);
      onPlanUpdated?.(synchedPlan);
      return;
    }

    // 1. Prøv /api/mealplan
    try {
      const res = await fetch(`/api/mealplan?servings=${macroTargets.servings}`);
      if (res.ok) {
        const data = await res.json();
        if (data.mealPlan) {
          const inventory = await getEffectiveInventory();

          const scaled = scaleMealPlanToMacroTargets(
            data.mealPlan.days,
            macroTargets,
            inventory,
            weeklyOffersState,
            chefModes
          );

          setMealPlanData(scaled);
          if (currentUser?.id) {
            saveUserDashboard(currentUser.id, {
              email: currentUser.email,
              customMealPlan: scaled
            }).catch(() => {});
          }
          onPlanUpdated?.(scaled);
          return;
        }
      }
      throw new Error('API ikke tilgjengelig, prøver statisk default');
    } catch {
      // 2. Fallback til statisk public/data/default-mealplan.json
      try {
        const staticRes = await fetch('./data/default-mealplan.json')
          .catch(() => fetch('/matplanpluss/data/default-mealplan.json'))
          .catch(() => fetch('/data/default-mealplan.json'));
        if (staticRes.ok) {
          const staticData = (await staticRes.json()) as WeeklyMealPlanResponse;
          const inventory = await getEffectiveInventory();

          const scaled = scaleMealPlanToMacroTargets(
            staticData.days,
            macroTargets,
            inventory,
            weeklyOffersState,
            chefModes
          );
          setMealPlanData(scaled);
          if (currentUser?.id) {
            saveUserDashboard(currentUser.id, {
              email: currentUser.email,
              customMealPlan: scaled
            }).catch(() => {});
          }
          onPlanUpdated?.(scaled);
          return;
        }
        throw new Error('Kunne ikke hente ukeplan');
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Feil ved innhenting av ukeplan');
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchMealPlan();
  }, [
    isDashboardLoading,
    macroTargets.minProteinGrams,
    macroTargets.maxKcal,
    macroTargets.servings,
    macroTargets.targetCarbDryWeightGrams,
    chefModes,
    weeklyOffersState.length,
    userDashboard?.updatedAt,
    userDashboard?.customMealPlan
  ]);

  const currentDay = useMemo(() => {
    if (!mealPlanData?.days) return null;
    return (
      mealPlanData.days.find((d) => d.dayNumber === selectedDayNumber) ||
      mealPlanData.days[0]
    );
  }, [mealPlanData, selectedDayNumber]);

  // Antall varer som mangler i dagens rett
  const missingCount = useMemo(() => {
    if (!currentDay) return 0;
    return currentDay.ingredients.filter((i) => !i.inStock).length;
  }, [currentDay]);

  // Antall varer som matcher ukens kundeaviser i dagens rett
  const currentDayOfferCount = useMemo(() => {
    if (!currentDay || weeklyOffersState.length === 0) return 0;
    return currentDay.ingredients.filter(
      (ing) => findMatchingOffersForIngredientName(ing.name, weeklyOffersState, 1).length > 0
    ).length;
  }, [currentDay, weeklyOffersState]);

  // Rolig tekstlig oppsummering for Kokkens Modus
  const chefModeSummaryText = useMemo(() => {
    if (!chefModes) return 'Standard meny';
    const parts: string[] = [];
    if (chefModes.focusOffers) parts.push('100% Tilbud');
    if (chefModes.prioritizePantry) parts.push('Tøm skapet');
    if (chefModes.quickMealsOnly) parts.push('Rask (20 min)');
    if (chefModes.enableCuisineFilter && chefModes.selectedCuisines?.length > 0) {
      if (chefModes.selectedCuisines.length === 5) {
        parts.push('Alle stiler');
      } else {
        const styleNames = chefModes.selectedCuisines.map((s) => {
          if (s === 'ASIATISK') return 'Asiatisk';
          if (s === 'INDISK') return 'Indisk';
          if (s === 'MIDDELHAVS') return 'Middelhavs';
          if (s === 'MIDTOSTEN') return 'Midtøsten';
          if (s === 'LATIN_AMERIKANSK') return 'Latin';
          return s;
        });
        parts.push(styleNames.join(', '));
      }
    } else {
      parts.push('Nøytral meny');
    }
    if (chefModes.enableCustomNotes && chefModes.customNotes) {
      parts.push('Eget ønske');
    }
    return parts.length > 0 ? parts.join(' · ') : 'Standard meny';
  }, [chefModes]);

  const firstName = currentUser?.givenName || currentUser?.name?.split(' ')[0] || 'der';

  return (
    <div className={`space-y-4 max-w-4xl mx-auto ${className}`}>
      {/* 1. ROLIG VELKOMSTHILSEN MED KOMPAKT MAKRO & MODUS-STATUS */}
      <div className="pb-1 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h2 className="text-2xl sm:text-[26px] font-serif font-medium text-[#26221E] tracking-tight">
            Hei {firstName}
          </h2>

          <div className="flex flex-wrap items-center gap-1.5 text-xs text-[#5C544B] mt-1 tabular-nums">
            <span className="font-semibold text-[#26221E]">
              {macroTargets.minProteinGrams}–{macroTargets.maxProteinGrams}g prot
            </span>
            <span className="text-[#D4CBB9]">·</span>
            <span>Maks {macroTargets.maxKcal} kcal</span>
            <span className="text-[#D4CBB9]">·</span>
            <span>{macroTargets.servings} pers</span>
            <span className="text-[#D4CBB9]">·</span>
            <span className="text-[#4E6E58] font-medium">{chefModeSummaryText}</span>
            <button
              type="button"
              onClick={onNavigateToPreferences}
              className="p-1 text-[#665D53] hover:text-[#26221E] transition-colors ml-0.5 inline-flex items-center"
              title="Endre makromål og kokkens modus i Preferanser"
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        <button
          type="button"
          onClick={handleGenerateAiWeeklyPlan}
          disabled={generatingWeeklyAi || loading}
          className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#EBF1EC] hover:bg-[#DDEADF] text-[#36513F] border border-[#C9DEC9] text-xs font-semibold transition-all min-h-[40px] shrink-0 disabled:opacity-60 self-start sm:self-auto"
          title="La KI-kokken lage en ny ukeplan basert på kjøkkenskap, makromål og ukens tilbud"
        >
          {generatingWeeklyAi ? (
            <>
              <RefreshCw className="w-3.5 h-3.5 animate-spin text-[#4E6E58]" />
              <span>Lager ukeplan...</span>
            </>
          ) : (
            <>
              <Sparkles className="w-3.5 h-3.5 text-[#4E6E58]" />
              <span>Ny ukeplan med KI</span>
            </>
          )}
        </button>
      </div>

      {/* 2. HORISONTAL UKEVELGER: UKEDAGEN ØVERST, RETTENS KORTNAVN SOM MYK UNDERTEKST */}
      {mealPlanData && (
        <div className="flex items-stretch gap-2 overflow-x-auto pb-2 scrollbar-none -mx-4 px-4 sm:mx-0 sm:px-0 pt-1">
          {mealPlanData.days.map((day) => {
            const isSelected = selectedDayNumber === day.dayNumber;
            return (
              <button
                key={day.dayNumber}
                type="button"
                onClick={() => {
                  setSelectedDayNumber(day.dayNumber);
                  setIsIngredientsOpen(false);
                  setIsStepsOpen(false);
                }}
                className={`flex-1 min-w-[105px] sm:min-w-[125px] p-2.5 sm:p-3 rounded-2xl text-center transition-all min-h-[64px] flex flex-col items-center justify-center border ${
                  isSelected
                    ? 'bg-[#4E6E58] text-[#FFFDF9] border-[#4E6E58] shadow-sm'
                    : 'bg-[#F2EDE4]/80 hover:bg-[#EAE3D7] text-[#5C544B] border-[#E6DFD3]'
                }`}
              >
                <span className={`text-xs font-bold tracking-wide uppercase ${isSelected ? 'text-[#FFFDF9]' : 'text-[#26221E]'}`}>
                  {day.dayName}
                </span>
                <span className={`text-[11px] leading-snug line-clamp-1 mt-0.5 ${isSelected ? 'text-[#EBF1EC]' : 'text-[#665D53]'}`}>
                  {getShortDishName(day.title)}
                </span>
              </button>
            );
          })}
        </div>
      )}

      {/* 3. HERO-KORT FOR DAGENS MIDDAG (Rent og elegant) */}
      {loading ? (
        <div className="bg-[#FFFDF9] border border-[#E6DFD3] rounded-3xl p-12 text-center text-[#5C544B] flex flex-col items-center justify-center min-h-[260px] shadow-soft-card">
          <RefreshCw className="w-7 h-7 animate-spin text-[#4E6E58] mb-2" />
          <p className="text-xs">Laster meny...</p>
        </div>
      ) : currentDay ? (
        <div className="bg-transparent sm:bg-[#FFFDF9] sm:border sm:border-[#E6DFD3] shadow-none sm:shadow-soft-card rounded-none sm:rounded-3xl p-0 sm:p-7 space-y-4">
          {/* Rettens fulle tittel ØVERST */}
          <h3 className="font-serif text-[22px] sm:text-2xl font-medium text-[#26221E] leading-snug">
            {currentDay.title}
          </h3>

          {/* Slank metadata-linje med prikker og Bytt oppskrift-knapp */}
          <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[#E6DFD3]">
            <div className="flex flex-wrap items-center gap-2 text-xs text-[#5C544B]">
              <span className="font-medium text-[#26221E]">
                {currentDay.cuisine?.toLowerCase().includes('nøytral')
                  ? 'Nøytral (Stats & Tilbud)'
                  : currentDay.cuisine}
              </span>
              <span className="text-[#D4CBB9]">·</span>
              <span className="flex items-center gap-1">
                <Clock className="w-3.5 h-3.5 text-[#665D53]" />
                {currentDay.prepTimeMinutes} min
              </span>
              <span className="text-[#D4CBB9]">·</span>
              <span>
                Karbobase:{' '}
                <span className="font-medium text-[#26221E]">
                  {currentDay.carbBase.name} ({currentDay.carbBase.dryWeightGramsPerPerson}g)
                </span>
              </span>
              {currentDayOfferCount > 0 && (
                <>
                  <span className="text-[#D4CBB9]">·</span>
                  <span className="text-[#8F3F29] font-medium">{currentDayOfferCount} på tilbud</span>
                </>
              )}
              <span className="text-[#D4CBB9]">·</span>
              <span className="text-[#36513F] font-medium">Peanøttfri</span>
            </div>

            <button
              type="button"
              onClick={handleSwapCurrentDayRecipe}
              disabled={swappingDay}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[#FFFDF9] hover:bg-[#F2EDE4] border border-[#E6DFD3] text-xs font-medium text-[#5C544B] hover:text-[#26221E] transition-all shrink-0 min-h-[36px] disabled:opacity-60"
              title="Bytt ut denne oppskriften med et nytt forslag fra KI-kokken"
            >
              <RefreshCw className={`w-3.5 h-3.5 text-[#4E6E58] ${swappingDay ? 'animate-spin' : ''}`} />
              <span>{swappingDay ? 'Bytter...' : 'Bytt oppskrift'}</span>
            </button>
          </div>

          {/* ÅPEN TYPOGRAFISK MAKRORAD */}
          <div className="flex items-center gap-4 sm:gap-6 py-1">
            <div className="text-left">
              <span className="text-[10px] font-semibold uppercase tracking-wider text-[#665D53] block">Protein</span>
              <div className="flex items-baseline gap-1 mt-0.5">
                <span className="text-2xl sm:text-3xl font-bold text-[#26221E] tabular-nums tracking-tight">
                  {currentDay.macros.proteinGramsPerPerson}g
                </span>
                <span className="text-[11px] text-[#4E6E58] font-medium">per pers</span>
              </div>
            </div>

            <div className="h-8 w-px bg-[#E6DFD3]" />

            <div className="text-left">
              <span className="text-[10px] font-semibold uppercase tracking-wider text-[#665D53] block">Kalorier</span>
              <div className="flex items-baseline gap-1 mt-0.5">
                <span className="text-2xl sm:text-3xl font-bold text-[#26221E] tabular-nums tracking-tight">
                  {currentDay.macros.kcalPerPerson}
                </span>
                <span className="text-[11px] text-[#665D53]">kcal</span>
              </div>
            </div>

            <div className="h-8 w-px bg-[#E6DFD3]" />

            <div className="text-left">
              <span className="text-[10px] font-semibold uppercase tracking-wider text-[#665D53] block">Planter</span>
              <div className="flex items-baseline gap-1 mt-0.5">
                <span className="text-2xl sm:text-3xl font-bold text-[#26221E] tabular-nums tracking-tight">
                  {currentDay.macros.plantCount}
                </span>
                <span className="text-[11px] text-[#36513F] font-medium">gut points</span>
              </div>
            </div>
          </div>

          {/* KOMPAKT VENSTRESTILT HANDLELISTE-KNAPP */}
          {missingCount > 0 ? (
            <div className="pt-1">
              <button
                type="button"
                onClick={() => onNavigateToShopping?.(selectedDayNumber)}
                className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-[#F9ECE7] hover:bg-[#F3DFD7] text-[#8F3F29] border border-[#E8CEC5] transition-all text-xs font-semibold active:scale-[0.98]"
              >
                <ShoppingCart className="w-4 h-4 text-[#8F3F29]" />
                <span>{missingCount} varer mangler</span>
                <span className="text-[#E8CEC5]">·</span>
                <span className="flex items-center text-[#8F3F29]">
                  Se rute <ArrowRight className="w-3.5 h-3.5 ml-1" />
                </span>
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-2 text-xs text-[#36513F] font-medium pt-1">
              <CheckCircle2 className="w-4 h-4 text-[#4E6E58] shrink-0" />
              <span>Alt du trenger er på lager i kjøkkenskapet</span>
            </div>
          )}

          {/* Progressive disclosure: Myke trekkspill (kortløst og luftig på mobil) */}
          <div className="space-y-2 pt-2 border-t border-[#E6DFD3]">
            {/* Trekkspill 1: Ingredienser */}
            <div className="rounded-none sm:rounded-2xl overflow-hidden bg-transparent sm:bg-[#FAF7F2] border-0 sm:border sm:border-[#E6DFD3]">
              <button
                type="button"
                onClick={() => setIsIngredientsOpen(!isIngredientsOpen)}
                className="w-full py-3 sm:p-3.5 flex items-center justify-between text-left text-xs font-semibold text-[#26221E] hover:bg-[#F2EDE4]/50 transition-colors border-b border-[#E6DFD3]"
              >
                <div className="flex items-center gap-2">
                  <ChefHat className="w-4 h-4 text-[#4E6E58] shrink-0" />
                  <span>Ingredienser ({currentDay.ingredients.length})</span>
                </div>
                <div className="flex items-center gap-2 text-xs text-[#665D53] font-normal shrink-0">
                  <span>
                    {currentDay.ingredients.filter((i) => i.inStock).length} i skapet · {missingCount} kjøpes
                  </span>
                  {isIngredientsOpen ? (
                    <ChevronUp className="w-4 h-4 text-[#665D53]" />
                  ) : (
                    <ChevronDown className="w-4 h-4 text-[#665D53]" />
                  )}
                </div>
              </button>

              {/* Flat, luftig ingrediensliste */}
              {isIngredientsOpen && (
                <div className="py-1 sm:p-3.5 divide-y divide-[#E6DFD3]">
                  {currentDay.ingredients.map((ing, idx) => {
                    const matchingOffers = findMatchingOffersForIngredientName(ing.name, weeklyOffersState, 1);
                    const bestOffer = matchingOffers[0];
                    const chainBadge = bestOffer ? getStoreChainBadgeStyle(bestOffer.chain) : null;

                    return (
                      <div
                        key={idx}
                        className="py-2.5 px-0 flex items-center justify-between gap-2 text-xs"
                      >
                        {/* Venstre: Klikkbart statusikon + Navn + Mengde */}
                        <div className="flex items-center gap-2 min-w-0 flex-1">
                          <button
                            type="button"
                            onClick={() => handleToggleIngredientStock(ing)}
                            className="inline-flex items-center justify-center p-1 -ml-1 rounded-lg hover:bg-[#F2EDE4] active:scale-95 transition-all cursor-pointer shrink-0"
                            title={
                              ing.inStock
                                ? 'På lager i kjøkkenskapet – trykk for å angre / sette til kjøp'
                                : 'Trykk for å registrere som kjøpt og legge i kjøkkenskap'
                            }
                          >
                            {ing.inStock ? (
                              <CheckCircle2 className="w-4 h-4 text-[#4E6E58]" />
                            ) : (
                              <ShoppingCart className="w-4 h-4 text-[#A64E36]" />
                            )}
                          </button>
                          <div className="flex items-baseline gap-1.5 min-w-0">
                            <span className="font-semibold text-[#26221E] truncate sm:overflow-visible">
                              {ing.name}
                            </span>
                            <span className="text-[11px] text-[#665D53] shrink-0 tabular-nums">
                              · {ing.amountGrams}g
                            </span>
                          </div>
                        </div>

                        {/* Høyre: Tilbuds-badge + Interaktiv Kjøp / På lager-knapp */}
                        <div className="flex items-center gap-1.5 shrink-0">
                          {bestOffer && chainBadge && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setSelectedFlyerOffer(bestOffer);
                              }}
                              className={`px-2 py-0.5 rounded-lg text-[10px] font-semibold border flex items-center gap-1 transition-all cursor-pointer ${chainBadge.badgeClass}`}
                              title="Vis i kundeavis"
                            >
                              <span>{chainBadge.label} {bestOffer.offerPrice},-</span>
                            </button>
                          )}

                          <button
                            type="button"
                            onClick={() => handleToggleIngredientStock(ing)}
                            title={
                              ing.inStock
                                ? 'På lager i kjøkkenskapet – trykk for å angre / sette til kjøp'
                                : 'Trykk for å registrere som kjøpt og legge i kjøkkenskap'
                            }
                            className={`min-h-[30px] px-2.5 py-1 rounded-lg text-[10px] font-semibold border active:scale-95 transition-all cursor-pointer ${
                              ing.inStock
                                ? 'bg-[#EBF1EC] hover:bg-[#DDEADF] text-[#36513F] border-[#C9DEC9]'
                                : 'bg-[#F9ECE7] hover:bg-[#F3DFD7] text-[#8F3F29] border-[#E8CEC5]'
                            }`}
                          >
                            {ing.inStock ? '✓ På lager' : '+ Kjøp'}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Trekkspill 2: Steg-for-steg tilberedning */}
            <div className="rounded-none sm:rounded-2xl overflow-hidden bg-transparent sm:bg-[#FAF7F2] border-0 sm:border sm:border-[#E6DFD3]">
              <button
                type="button"
                onClick={() => setIsStepsOpen(!isStepsOpen)}
                className="w-full py-3 sm:p-3.5 flex items-center justify-between text-left text-xs font-semibold text-[#26221E] hover:bg-[#F2EDE4]/50 transition-colors border-b border-[#E6DFD3]"
              >
                <div className="flex items-center gap-2">
                  <Clock className="w-4 h-4 text-[#4E6E58] shrink-0" />
                  <span>Steg-for-steg tilberedning ({currentDay.steps.length} steg)</span>
                </div>
                {isStepsOpen ? (
                  <ChevronUp className="w-4 h-4 text-[#665D53]" />
                ) : (
                  <ChevronDown className="w-4 h-4 text-[#665D53]" />
                )}
              </button>

              {isStepsOpen && (
                <div className="py-2 sm:p-3.5 space-y-2 divide-y divide-[#E6DFD3]">
                  {currentDay.steps.map((step, idx) => (
                    <div
                      key={idx}
                      className="pt-2 first:pt-0 flex items-start gap-2.5 text-xs leading-relaxed text-[#5C544B]"
                    >
                      <span className="w-5 h-5 rounded-full bg-[#4E6E58] text-[#FFFDF9] font-semibold flex items-center justify-center shrink-0 text-[10px] mt-0.5 tabular-nums">
                        {idx + 1}
                      </span>
                      <span>{step}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      ) : null}

      {/* 4. Kundeavis-side Modal */}
      <FlyerPageModal
        offer={selectedFlyerOffer}
        onClose={() => setSelectedFlyerOffer(null)}
      />
    </div>
  );
}
