'use client';

import React, { useState, useEffect, useMemo } from 'react';
import {
  MapPin,
  CheckSquare,
  Square,
  Search,
  Compass,
  Footprints,
  Bike,
  Car,
  ShoppingBag,
  Tag,
  ChevronDown,
  ChevronUp,
  CheckCircle2,
  PackageCheck
} from 'lucide-react';
import StoreRouteMap from './StoreRouteMap';
import FloatingRouteMapButton from './FloatingRouteMapButton';
import FlyerPageModal from '../common/FlyerPageModal';
import { getShortDishName } from '../mealplan/MealPlanView';
import { optimizeRoute } from '../../services/maps/routeOptimizer';
import {
  findMatchingOffersForIngredientName,
  getStoreChainBadgeStyle
} from '../../services/offers/offerMatcher';
import {
  DEFAULT_USER_MACRO_TARGETS,
  cleanSlug,
  getIngredientNutritionPer100g
} from '../../services/mealplan/dynamicMacroScaler';
import { buildNormalizedWeeklyPlan } from '../../services/mealplan/aiChefClient';
import type {
  GeoCoordinates,
  InventoryItem,
  MealPlanDay,
  NormalizedOffer,
  RouteOptimizationResponse,
  ShoppingListItem,
  StoreChain,
  WeeklyMealPlanResponse,
  WeeklyOffersDataset
} from '../../types/contracts';
import type { GoogleUserProfile } from '../../services/auth/googleSsoService';
import type { UserDashboardData } from '../../services/db/userDatabaseService';
import { saveUserDashboard } from '../../services/db/userDatabaseService';

export type ShoppingScope = 'ALL' | 'BY_RECIPE' | 1 | 2 | 3 | 4 | 5;

interface OffersRadarViewProps {
  currentUser?: GoogleUserProfile;
  dashboard?: UserDashboardData;
  onDashboardUpdated?: (updated: UserDashboardData) => void;
  initialShoppingList?: ShoppingListItem[];
  initialOffersDataset?: WeeklyOffersDataset | null;
  mealPlan?: WeeklyMealPlanResponse;
  initialScope?: ShoppingScope;
  onOpenMapModal?: () => void;
  onRouteCalculated?: (route: RouteOptimizationResponse) => void;
  className?: string;
}

// Kjente hurtigsteder i Norge
const QUICK_LOCATIONS: Array<{ name: string; coords: GeoCoordinates; label: string }> = [
  { name: 'Grünerløkka', coords: { lat: 59.9232, lng: 10.7583 }, label: 'Thorvald Meyers gate 38, Grünerløkka, Oslo' },
  { name: 'Majorstuen', coords: { lat: 59.9298, lng: 10.7143 }, label: 'Kirkeveien 64, Majorstuen, Oslo' },
  { name: 'Tøyen', coords: { lat: 59.9147, lng: 10.7766 }, label: 'Tøyengata 25, Tøyen, Oslo' },
  { name: 'Sentrum', coords: { lat: 59.9139, lng: 10.7522 }, label: 'Karl Johans gate 1, Oslo Sentrum' },
  { name: 'Blindern', coords: { lat: 59.9385, lng: 10.7230 }, label: 'Problemveien 11, Blindern, Oslo' },
  { name: 'Bergen', coords: { lat: 60.3913, lng: 5.3221 }, label: 'Torgallmenningen 1, Bergen Sentrum' },
  { name: 'Trondheim', coords: { lat: 63.4305, lng: 10.3951 }, label: 'Munkegata 1, Trondheim Midtbyen' }
];

const CHAINS: Array<{ key: 'ALL' | StoreChain; label: string }> = [
  { key: 'ALL', label: 'Alle kjeder' },
  { key: 'REMA_1000', label: 'REMA 1000' },
  { key: 'KIWI', label: 'KIWI' },
  { key: 'MENY', label: 'MENY' },
  { key: 'COOP_EXTRA', label: 'Coop Extra' },
  { key: 'SPAR', label: 'SPAR' },
  { key: 'JOKER', label: 'Joker' },
  { key: 'ODA', label: 'Oda' }
];

export default function OffersRadarView({
  currentUser,
  dashboard,
  onDashboardUpdated,
  initialShoppingList,
  initialOffersDataset,
  mealPlan,
  initialScope = 'ALL',
  onOpenMapModal,
  onRouteCalculated,
  className = ''
}: OffersRadarViewProps) {
  // Lokasjon og reisemodus initialiseres fra dashboard hvis tilgjengelig
  const defaultLoc = useMemo(() => {
    if (dashboard?.preferredLocation) {
      return {
        lat: dashboard.preferredLocation.lat,
        lng: dashboard.preferredLocation.lng
      };
    }
    return QUICK_LOCATIONS[0].coords;
  }, [dashboard?.preferredLocation]);

  const [userLocation, setUserLocation] = useState<GeoCoordinates>(defaultLoc);
  const [selectedLocationName, setSelectedLocationName] = useState<string>(
    dashboard?.preferredLocation?.label.split(',')[0] || QUICK_LOCATIONS[0].name
  );
  const [travelMode, setTravelMode] = useState<'WALKING' | 'BICYCLING' | 'DRIVING'>(
    dashboard?.preferredLocation?.travelMode || 'BICYCLING'
  );

  // Rutedata og tilbud
  const [routeData, setRouteData] = useState<RouteOptimizationResponse | null>(null);
  const [allOffers, setAllOffers] = useState<NormalizedOffer[]>([]);
  const [routeLoading, setRouteLoading] = useState<boolean>(true);
  const [routeError, setRouteError] = useState<string | null>(null);

  // Handleliste-tilstand (avhuking i butikken + scope-filter)
  const [shoppingList, setShoppingList] = useState<ShoppingListItem[]>(initialShoppingList || []);
  const [effectiveMealPlan, setEffectiveMealPlan] = useState<WeeklyMealPlanResponse | null>(
    mealPlan || dashboard?.customMealPlan || null
  );
  const [shoppingScope, setShoppingScope] = useState<ShoppingScope>(initialScope || 'ALL');
  const [checkedItemIds, setCheckedItemIds] = useState<Record<string, boolean>>({});
  const [movingToPantry, setMovingToPantry] = useState<boolean>(false);

  // Kjede- og søkefilter for tilbudskatalogen
  const [selectedChainFilter, setSelectedChainFilter] = useState<'ALL' | StoreChain>('ALL');
  const [offerSearch, setOfferSearch] = useState<string>('');

  // Kundeavis Lightbox-modal
  const [selectedFlyerOffer, setSelectedFlyerOffer] = useState<NormalizedOffer | null>(null);

  // Kart-modal
  const [isMapModalOpen, setIsMapModalOpen] = useState<boolean>(false);

  // Progressive Disclosure: Trekkspill for 70 tilbud (skjult som standard)
  const [isOffersAccordionOpen, setIsOffersAccordionOpen] = useState<boolean>(false);

  // Synk initialScope når bruker navigerer inn fra en spesifikk dag på Ukemeny eller toppmeny
  useEffect(() => {
    if (initialScope) {
      setShoppingScope(initialScope);
    }
  }, [initialScope]);

  // 1a. Last avkryssinger separat slik at de aldri hoppes over når customMealPlan finnes
  useEffect(() => {
    if (dashboard?.checkedShoppingItemIds && Array.isArray(dashboard.checkedShoppingItemIds)) {
      const checkedMap: Record<string, boolean> = {};
      for (const id of dashboard.checkedShoppingItemIds) {
        checkedMap[id] = true;
      }
      setCheckedItemIds(checkedMap);
    } else if (typeof window !== 'undefined') {
      const savedChecked = localStorage.getItem('checked_shopping_items');
      if (savedChecked) {
        try {
          setCheckedItemIds(JSON.parse(savedChecked));
        } catch {}
      }
    }
  }, [dashboard?.checkedShoppingItemIds]);

  // 1b. Last effectiveMealPlan og handleliste fra props, dashboard eller statisk fallback
  useEffect(() => {
    if (mealPlan?.days && mealPlan.days.length > 0) {
      setEffectiveMealPlan(mealPlan);
    } else if (dashboard?.customMealPlan?.days && dashboard.customMealPlan.days.length > 0) {
      setEffectiveMealPlan(dashboard.customMealPlan);
    }

    if (initialShoppingList && initialShoppingList.length > 0) {
      setShoppingList(initialShoppingList);
      if (mealPlan || dashboard?.customMealPlan) return;
    }

    if (
      dashboard?.customMealPlan?.shoppingList &&
      Array.isArray(dashboard.customMealPlan.shoppingList) &&
      dashboard.customMealPlan.shoppingList.length > 0
    ) {
      setShoppingList(dashboard.customMealPlan.shoppingList);
      return;
    }

    if (mealPlan?.shoppingList && Array.isArray(mealPlan.shoppingList) && mealPlan.shoppingList.length > 0) {
      setShoppingList(mealPlan.shoppingList);
      return;
    }

    fetch('./data/default-mealplan.json')
      .catch(() => fetch('/matplanpluss/data/default-mealplan.json'))
      .catch(() => fetch('/data/default-mealplan.json'))
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data?.days && Array.isArray(data.days)) {
          setEffectiveMealPlan((prev) => prev || (data as WeeklyMealPlanResponse));
        }
        if (data?.shoppingList && Array.isArray(data.shoppingList)) {
          setShoppingList((prev) => (prev.length > 0 ? prev : data.shoppingList));
        }
      })
      .catch(() => {});
  }, [initialShoppingList, mealPlan, dashboard?.customMealPlan]);

  // 2. Last alle ukens tilbud fra kundeavisene (gjenbruk initialOffersDataset hvis tilgjengelig)
  useEffect(() => {
    if (initialOffersDataset?.offers && Array.isArray(initialOffersDataset.offers)) {
      setAllOffers(initialOffersDataset.offers);
      return;
    }

    fetch('./data/weekly-offers.json')
      .catch(() => fetch('/matplanpluss/data/weekly-offers.json'))
      .catch(() => fetch('/data/weekly-offers.json'))
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data?.offers && Array.isArray(data.offers)) {
          setAllOffers(data.offers);
        }
      })
      .catch(() => {});
  }, [initialOffersDataset]);

  // Berik full ukesliste med live tilbudsmatching når allOffers er lastet
  const fullWeekShoppingList = useMemo(() => {
    const baseList =
      initialShoppingList && initialShoppingList.length > 0
        ? initialShoppingList
        : effectiveMealPlan?.shoppingList && effectiveMealPlan.shoppingList.length > 0
        ? effectiveMealPlan.shoppingList
        : shoppingList;

    if (allOffers.length === 0) return baseList;

    return baseList.map((item) => {
      const liveMatches = findMatchingOffersForIngredientName(item.ingredientName, allOffers, 2);
      return liveMatches.length > 0 ? { ...item, matchedOffers: liveMatches } : item;
    });
  }, [initialShoppingList, effectiveMealPlan?.shoppingList, shoppingList, allOffers]);

  // Bygg dag-spesifikke handlelister for hver ukedag
  const dayShoppingGroups = useMemo(() => {
    if (!effectiveMealPlan?.days) return [];
    return effectiveMealPlan.days.map((day: MealPlanDay) => {
      const items: ShoppingListItem[] = (day.ingredients || [])
        .filter((ing) => !ing.inStock)
        .map((ing) => {
          const baseName = ing.name.split('(')[0].trim() || ing.name;
          const stableId = cleanSlug(baseName) || cleanSlug(ing.name);
          const matchedOffers =
            allOffers.length > 0
              ? findMatchingOffersForIngredientName(ing.name, allOffers, 2)
              : [];
          return {
            id: stableId,
            ingredientName: ing.name,
            totalAmountGrams: ing.amountGrams,
            displayAmount: ing.displayAmount || `${ing.amountGrams}g`,
            category: ing.category,
            usedOnDays: [day.dayNumber],
            matchedOffers
          };
        });
      return { day, items };
    });
  }, [effectiveMealPlan?.days, allOffers]);

  const selectedDayGroup = useMemo(() => {
    if (typeof shoppingScope !== 'number') return null;
    return dayShoppingGroups.find((g) => g.day.dayNumber === shoppingScope) || null;
  }, [dayShoppingGroups, shoppingScope]);

  // Aktive varer for ruteoptimalisering og antall-telling
  const activeItemsForRoute = useMemo(() => {
    if (typeof shoppingScope === 'number') {
      return selectedDayGroup ? selectedDayGroup.items : [];
    }
    return fullWeekShoppingList;
  }, [shoppingScope, selectedDayGroup, fullWeekShoppingList]);

  const routeItemsSignature = useMemo(
    () => activeItemsForRoute.map((i) => `${i.id}:${i.totalAmountGrams}`).join('|'),
    [activeItemsForRoute]
  );

  // 3. Kalkuler rute via API eller fallback til klient-optimalisering (aldri statisk cache for enkeltdag!)
  const calculateRoute = async (
    coords: GeoCoordinates,
    mode: 'WALKING' | 'BICYCLING' | 'DRIVING',
    itemsOverride?: ShoppingListItem[]
  ) => {
    setRouteLoading(true);
    setRouteError(null);

    const itemsToRoute = itemsOverride ?? activeItemsForRoute;

    try {
      const res = await fetch('/api/routes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          userLocation: coords,
          shoppingList: itemsToRoute,
          travelMode: mode
        })
      });

      if (res.ok) {
        const data = (await res.json()) as RouteOptimizationResponse;
        setRouteData(data);
        onRouteCalculated?.(data);
        setRouteLoading(false);
        return;
      }
      throw new Error('API feilet');
    } catch {
      if (typeof shoppingScope !== 'number' && allOffers.length === 0) {
        try {
          const cacheRes = await fetch('./data/routes-cache.json').catch(() =>
            fetch('/data/routes-cache.json')
          );
          if (cacheRes.ok) {
            const cacheData = await cacheRes.json();
            const fallback = cacheData.userLocation ? cacheData : Object.values(cacheData)[0];
            if (fallback) {
              setRouteData(fallback as RouteOptimizationResponse);
              onRouteCalculated?.(fallback as RouteOptimizationResponse);
              setRouteLoading(false);
              return;
            }
          }
        } catch {}
      }

      try {
        const localOptimized = await optimizeRoute({
          userLocation: coords,
          shoppingList: itemsToRoute,
          offers: allOffers,
          travelMode: mode
        });
        setRouteData(localOptimized);
        onRouteCalculated?.(localOptimized);
      } catch (err) {
        setRouteError(err instanceof Error ? err.message : 'Kunne ikke beregne rute');
      } finally {
        setRouteLoading(false);
      }
    }
  };

  useEffect(() => {
    calculateRoute(userLocation, travelMode, activeItemsForRoute);
  }, [userLocation.lat, userLocation.lng, travelMode, shoppingScope, allOffers.length, routeItemsSignature]);

  // Avhuking av vare i butikken (interaktiv handleliste synket til sky)
  const toggleCheckItem = (itemId: string) => {
    setCheckedItemIds((prev) => {
      const next = { ...prev, [itemId]: !prev[itemId] };
      if (typeof window !== 'undefined') {
        localStorage.setItem('checked_shopping_items', JSON.stringify(next));
      }
      if (dashboard && currentUser && onDashboardUpdated) {
        const checkedArray = Object.keys(next).filter((id) => next[id]);
        saveUserDashboard(currentUser.id, {
          email: currentUser.email || dashboard.email,
          checkedShoppingItemIds: checkedArray
        }).then(onDashboardUpdated).catch(() => {});
      }
      return next;
    });
  };

  // Lokasjonsendring med synkronisering mot brukerens dashboard
  const handleLocationChange = (loc: { name: string; coords: GeoCoordinates; label: string }) => {
    setSelectedLocationName(loc.name);
    setUserLocation(loc.coords);
    calculateRoute(loc.coords, travelMode);

    if (dashboard && currentUser && onDashboardUpdated) {
      saveUserDashboard(currentUser.id, {
        preferredLocation: {
          label: loc.label,
          lat: loc.coords.lat,
          lng: loc.coords.lng,
          travelMode
        }
      }).then(onDashboardUpdated).catch(() => {});
    }
  };

  // GPS-posisjon
  const handleUseGps = () => {
    if (!navigator.geolocation) {
      alert('Geolokasjon støttes ikke i nettleseren din.');
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const gpsCoords = { lat: pos.coords.latitude, lng: pos.coords.longitude };
        setUserLocation(gpsCoords);
        setSelectedLocationName('GPS');
        calculateRoute(gpsCoords, travelMode);
      },
      (err) => {
        alert('Kunne ikke hente GPS-posisjon: ' + err.message);
      }
    );
  };

  // Reisemodus endring
  const handleModeChange = (mode: 'WALKING' | 'BICYCLING' | 'DRIVING') => {
    setTravelMode(mode);
    calculateRoute(userLocation, mode);
  };

  // 1-klikks overføring av avkryssede varer til Kjøkkenskapet
  const handleMoveCheckedToPantry = async () => {
    if (movingToPantry) return;
    const checkedItems = activeItemsForRoute.filter((item) => Boolean(checkedItemIds[item.id]));
    if (checkedItems.length === 0) return;

    setMovingToPantry(true);
    try {
      const baseItems: InventoryItem[] = [...(dashboard?.customInventoryItems ?? [])];
      const nextItems: InventoryItem[] = [...baseItems];
      const updatedStockMap: Record<string, boolean> = { ...(dashboard?.inventoryStockMap || {}) };
      const movedSlugs = new Set<string>();

      for (const item of checkedItems) {
        const baseName = item.ingredientName.split('(')[0].trim() || item.ingredientName;
        const canonicalId = cleanSlug(baseName) || item.id;
        const fullSlug = cleanSlug(item.ingredientName);
        movedSlugs.add(canonicalId);
        movedSlugs.add(fullSlug);
        movedSlugs.add(item.id);

        const existingIndex = nextItems.findIndex(
          (inv) =>
            inv.id === canonicalId ||
            inv.id === item.id ||
            cleanSlug(inv.name) === canonicalId ||
            cleanSlug(inv.name) === fullSlug ||
            inv.searchKeywords?.some((k) => cleanSlug(k) === canonicalId || cleanSlug(k) === fullSlug)
        );

        if (existingIndex >= 0) {
          const existing = nextItems[existingIndex];
          nextItems[existingIndex] = { ...existing, inStock: true };
          updatedStockMap[existing.id] = true;
          updatedStockMap[canonicalId] = true;
        } else {
          const nutrition = getIngredientNutritionPer100g(baseName, nextItems);
          nextItems.push({
            id: canonicalId,
            name: baseName,
            category: item.category || 'Annet',
            inStock: true,
            proteinPer100g: nutrition.protein,
            kcalPer100g: nutrition.kcal,
            isCarbBase: /ris|potet|pasta|fusilli|quinoa|nudler|havre/i.test(baseName),
            searchKeywords: [baseName.toLowerCase()]
          });
          updatedStockMap[canonicalId] = true;
        }
      }

      // Fjern de overførte varene fra avkrysninger
      const nextChecked: Record<string, boolean> = {};
      for (const [id, val] of Object.entries(checkedItemIds)) {
        if (val && !movedSlugs.has(id)) {
          nextChecked[id] = true;
        }
      }
      setCheckedItemIds(nextChecked);
      if (typeof window !== 'undefined') {
        localStorage.setItem('checked_shopping_items', JSON.stringify(nextChecked));
      }

      let updatedPlan = effectiveMealPlan;
      if (effectiveMealPlan?.days) {
        const updatedDays = effectiveMealPlan.days.map((day) => ({
          ...day,
          ingredients: day.ingredients.map((ing) => {
            const bSlug = cleanSlug(ing.name.split('(')[0].trim());
            const fSlug = cleanSlug(ing.name);
            if (movedSlugs.has(bSlug) || movedSlugs.has(fSlug)) {
              return { ...ing, inStock: true };
            }
            return ing;
          })
        }));

        const normalized = buildNormalizedWeeklyPlan(
          updatedDays,
          nextItems,
          allOffers,
          dashboard?.macroTargets || DEFAULT_USER_MACRO_TARGETS,
          dashboard?.chefModes
        );
        updatedPlan = normalized.plan;
        setEffectiveMealPlan(updatedPlan);
        setShoppingList(updatedPlan.shoppingList);
      }

      if (currentUser?.id) {
        const checkedArray = Object.keys(nextChecked).filter((id) => nextChecked[id]);
        const saved = await saveUserDashboard(currentUser.id, {
          email: currentUser.email || dashboard?.email,
          customInventoryItems: nextItems,
          inventoryStockMap: updatedStockMap,
          inventoryInitialized: true,
          checkedShoppingItemIds: checkedArray,
          ...(updatedPlan ? { customMealPlan: updatedPlan } : {})
        });
        onDashboardUpdated?.(saved);
      }

      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('matplan_plan_status', {
            detail: {
              state: 'done',
              message: `✓ La ${checkedItems.length} ${checkedItems.length === 1 ? 'vare' : 'varer'} i kjøkkenskapet`
            }
          })
        );
      }
    } finally {
      setMovingToPantry(false);
    }
  };

  // Filtrert tilbudskatalog
  const filteredOffers = useMemo(() => {
    return allOffers.filter((offer) => {
      if (selectedChainFilter !== 'ALL' && offer.chain !== selectedChainFilter) {
        return false;
      }
      if (offerSearch.trim()) {
        const q = offerSearch.toLowerCase().trim();
        const matchName = offer.productName.toLowerCase().includes(q);
        const matchTag = offer.normalizedTags.some((t) => t.toLowerCase().includes(q));
        if (!matchName && !matchTag) return false;
      }
      return true;
    });
  }, [allOffers, selectedChainFilter, offerSearch]);

  const activeTotalCount = activeItemsForRoute.length;
  const activeCheckedCount = activeItemsForRoute.filter((item) => Boolean(checkedItemIds[item.id])).length;

  const nonEmptyRecipeGroups = useMemo(
    () => dayShoppingGroups.filter((g) => g.items.length > 0),
    [dayShoppingGroups]
  );

  const renderShoppingItemRow = (item: ShoppingListItem, rowKey: string) => {
    const isChecked = Boolean(checkedItemIds[item.id]);
    const hasOffers = Boolean(item.matchedOffers && item.matchedOffers.length > 0);

    return (
      <div
        key={rowKey}
        onClick={() => toggleCheckItem(item.id)}
        className={`py-3 sm:py-3.5 px-1 sm:px-3 transition-all cursor-pointer flex items-center justify-between gap-3 select-none min-h-[50px] ${
          isChecked
            ? 'opacity-50 line-through text-[#665D53]'
            : 'hover:bg-[#FAF7F2] active:scale-[0.99]'
        }`}
      >
        <div className="flex items-center gap-3 min-w-0">
          <div className="shrink-0 text-[#4E6E58]">
            {isChecked ? (
              <CheckSquare className="w-5 h-5 text-[#4E6E58]" />
            ) : (
              <Square className="w-5 h-5 text-[#D4CBB9]" />
            )}
          </div>

          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <span className={`font-semibold text-sm truncate ${isChecked ? 'text-[#665D53]' : 'text-[#26221E]'}`}>
                {item.ingredientName}
              </span>
              <span className="text-xs text-[#665D53] shrink-0 tabular-nums">
                ({item.displayAmount})
              </span>
            </div>

            {hasOffers && item.matchedOffers && !isChecked && (
              <div className="flex flex-wrap gap-1.5 mt-1">
                {item.matchedOffers.slice(0, 1).map((off) => {
                  const chainBadge = getStoreChainBadgeStyle(off.chain);
                  return (
                    <button
                      key={off.id}
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedFlyerOffer(off);
                      }}
                      title={`Trykk for å se side ${off.pageNumber || 1} i kundeavisen for ${chainBadge.label}`}
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-semibold border transition-all cursor-pointer active:scale-95 ${chainBadge.badgeClass}`}
                    >
                      <Tag className="w-2.5 h-2.5" />
                      <span>{chainBadge.label}: {off.offerPrice} kr</span>
                      {off.discountAmountNok && off.discountAmountNok > 0 && (
                        <span className="text-[#36513F]">(-{off.discountAmountNok} kr)</span>
                      )}
                      <span className="text-[9px] underline ml-0.5">Side {off.pageNumber || 1}</span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        <span className="text-[10px] font-semibold text-[#665D53] shrink-0 uppercase tracking-wider hidden sm:inline-block">
          {item.category}
        </span>
      </div>
    );
  };

  return (
    <div className={`space-y-6 max-w-4xl mx-auto ${className}`}>
      {/* 1. LOKASJONS- OG REISELINJE (Diskret og ren i Nordisk Salvie & Alabaster) */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-transparent sm:bg-[#FFFDF9] border-0 sm:border sm:border-[#E6DFD3] p-0 sm:p-4 rounded-none sm:rounded-2xl shadow-none sm:shadow-soft-card">
        <div className="flex items-center gap-2 overflow-x-auto pb-1 scrollbar-none -mx-2 px-2 sm:mx-0 sm:px-0">
          <span className="text-xs font-semibold text-[#5C544B] flex items-center gap-1 shrink-0">
            <MapPin className="w-3.5 h-3.5 text-[#4A6B7C]" />
            Fra:
          </span>
          {QUICK_LOCATIONS.slice(0, 4).map((loc) => {
            const isSelected = selectedLocationName === loc.name;
            return (
              <button
                key={loc.name}
                type="button"
                onClick={() => handleLocationChange(loc)}
                className={`px-3 py-1.5 rounded-xl text-xs font-semibold whitespace-nowrap transition-all min-h-[44px] border ${
                  isSelected
                    ? 'bg-[#EBF1EC] border-[#4E6E58] text-[#36513F]'
                    : 'bg-[#F2EDE4] border-[#E6DFD3] text-[#5C544B] hover:text-[#26221E] hover:bg-[#EAE3D7]'
                }`}
              >
                {loc.name}
              </button>
            );
          })}
          <button
            type="button"
            onClick={handleUseGps}
            className="flex items-center gap-1 px-3 py-1.5 rounded-xl text-xs font-semibold bg-[#F2EDE4] border border-[#E6DFD3] text-[#5C544B] hover:text-[#26221E] hover:bg-[#EAE3D7] transition-colors whitespace-nowrap min-h-[44px]"
          >
            <Compass className="w-3.5 h-3.5 text-[#4A6B7C]" />
            <span>GPS</span>
          </button>
        </div>

        {/* Transportmodus */}
        <div className="flex items-center gap-1 p-1 bg-[#F2EDE4] border border-[#E6DFD3] rounded-xl self-start sm:self-auto shrink-0">
          <button
            type="button"
            onClick={() => handleModeChange('WALKING')}
            className={`flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-semibold transition-all min-h-[44px] ${
              travelMode === 'WALKING'
                ? 'bg-[#4E6E58] text-[#FFFDF9] shadow-sm'
                : 'text-[#5C544B] hover:text-[#26221E]'
            }`}
          >
            <Footprints className="w-3.5 h-3.5" />
            <span>Gange</span>
          </button>
          <button
            type="button"
            onClick={() => handleModeChange('BICYCLING')}
            className={`flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-semibold transition-all min-h-[44px] ${
              travelMode === 'BICYCLING'
                ? 'bg-[#4E6E58] text-[#FFFDF9] shadow-sm'
                : 'text-[#5C544B] hover:text-[#26221E]'
            }`}
          >
            <Bike className="w-3.5 h-3.5" />
            <span>Sykkel</span>
          </button>
          <button
            type="button"
            onClick={() => handleModeChange('DRIVING')}
            className={`flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-semibold transition-all min-h-[44px] ${
              travelMode === 'DRIVING'
                ? 'bg-[#4E6E58] text-[#FFFDF9] shadow-sm'
                : 'text-[#5C544B] hover:text-[#26221E]'
            }`}
          >
            <Car className="w-3.5 h-3.5" />
            <span>Bil</span>
          </button>
        </div>
      </div>

      {/* 2. INTERAKTIV HANDLELISTE (Ultra-ren & minimalistisk med Uke/Oppskrift-filter) */}
      <div className="bg-transparent sm:bg-[#FFFDF9] border-0 sm:border sm:border-[#E6DFD3] rounded-none sm:rounded-3xl p-0 sm:p-6 shadow-none sm:shadow-soft-card space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-[#E6DFD3]">
          <div>
            <h3 className="font-serif font-medium text-lg sm:text-xl text-[#26221E] flex items-center gap-2">
              <ShoppingBag className="w-5 h-5 text-[#4E6E58]" />
              <span>Handleliste for Butikken</span>
            </h3>
            <p className="text-xs text-[#5C544B] mt-0.5">
              {selectedDayGroup
                ? `Viser kun varer til ${selectedDayGroup.day.dayName}: ${selectedDayGroup.day.title}`
                : shoppingScope === 'BY_RECIPE'
                ? 'Gruppert per oppskrift – kryss av varer etter hvert som du handler.'
                : 'Kryss av varer med et trykk mens du går gjennom hyllene.'}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto">
            <span className="text-xs font-semibold px-3 py-1.5 rounded-full bg-[#EBF1EC] border border-[#C9DEC9] text-[#36513F] tabular-nums">
              {activeCheckedCount} av {activeTotalCount} i kurven
            </span>

            {activeCheckedCount > 0 && (
              <button
                type="button"
                onClick={handleMoveCheckedToPantry}
                disabled={movingToPantry}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[#EBF1EC] hover:bg-[#DDEADF] text-[#36513F] border border-[#C9DEC9] text-xs font-semibold transition-all active:scale-95 min-h-[38px] disabled:opacity-60"
                title="Marker avkryssede varer som kjøpt og legg dem direkte i kjøkkenskapet"
              >
                <PackageCheck className="w-3.5 h-3.5 text-[#4E6E58]" />
                <span>{movingToPantry ? 'Flytter...' : `Legg ${activeCheckedCount} i skapet`}</span>
              </button>
            )}

            {/* Hurtigknapp for å åpne kartet */}
            <button
              type="button"
              onClick={() => (onOpenMapModal ? onOpenMapModal() : setIsMapModalOpen(true))}
              className="flex items-center gap-1.5 px-3.5 py-1.5 bg-[#4E6E58] hover:bg-[#3F5B48] text-[#FFFDF9] font-medium text-xs rounded-xl shadow-sm transition-all active:scale-95 min-h-[40px]"
            >
              <MapPin className="w-3.5 h-3.5 text-[#FFFDF9]" />
              <span>Vis kart</span>
              {routeData?.bestComboRoute?.combinedSavingsNok ? (
                <span className="px-1.5 py-0.2 rounded bg-[#F9ECE7] text-[#8F3F29] border border-[#E8CEC5] text-[10px] font-bold">
                  Spar {Math.round(routeData.bestComboRoute.combinedSavingsNok)} kr
                </span>
              ) : null}
            </button>
          </div>
        </div>

        {/* Pille-filter for Hele uka / Per oppskrift / Enkeltdag */}
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setShoppingScope('ALL')}
            className={`px-3 py-1.5 rounded-full text-xs font-semibold whitespace-nowrap transition-all border min-h-[36px] shrink-0 ${
              shoppingScope === 'ALL'
                ? 'bg-[#4E6E58] text-[#FFFDF9] border-[#4E6E58] shadow-sm'
                : 'bg-[#F2EDE4] hover:bg-[#EAE3D7] text-[#5C544B] border-[#E6DFD3]'
            }`}
          >
            Hele uka ({fullWeekShoppingList.length})
          </button>

          <button
            type="button"
            onClick={() => setShoppingScope('BY_RECIPE')}
            className={`px-3 py-1.5 rounded-full text-xs font-semibold whitespace-nowrap transition-all border min-h-[36px] shrink-0 ${
              shoppingScope === 'BY_RECIPE'
                ? 'bg-[#4E6E58] text-[#FFFDF9] border-[#4E6E58] shadow-sm'
                : 'bg-[#F2EDE4] hover:bg-[#EAE3D7] text-[#5C544B] border-[#E6DFD3]'
            }`}
          >
            Per oppskrift
          </button>

          <span className="h-4 w-px bg-[#E6DFD3] mx-0.5 hidden sm:inline-block" aria-hidden="true" />

          {dayShoppingGroups.map(({ day, items }) => {
            const isSelected = shoppingScope === day.dayNumber;
            return (
              <button
                key={day.dayNumber}
                type="button"
                onClick={() => setShoppingScope(day.dayNumber)}
                className={`px-3 py-1.5 rounded-full text-xs font-semibold whitespace-nowrap transition-all border min-h-[36px] shrink-0 ${
                  isSelected
                    ? 'bg-[#4E6E58] text-[#FFFDF9] border-[#4E6E58] shadow-sm'
                    : 'bg-[#F2EDE4] hover:bg-[#EAE3D7] text-[#5C544B] border-[#E6DFD3]'
                }`}
              >
                {day.dayName.slice(0, 3)} · {getShortDishName(day.title)} ({items.length})
              </button>
            );
          })}
        </div>

        {/* Handleliste-innhold basert på valgt scope */}
        {shoppingScope === 'BY_RECIPE' ? (
          nonEmptyRecipeGroups.length === 0 ? (
            <div className="p-8 text-center text-[#5C544B]">
              <CheckCircle2 className="w-8 h-8 text-[#4E6E58] mx-auto mb-2" />
              <p className="text-sm font-semibold text-[#26221E]">Ingen varer trengs å handles inn!</p>
              <p className="text-xs text-[#665D53] mt-1">Alt til ukens oppskrifter er allerede på lager i kjøkkenskapet.</p>
            </div>
          ) : (
            <div className="space-y-5">
              {nonEmptyRecipeGroups.map(({ day, items }) => (
                <div key={day.dayNumber} className="space-y-1">
                  <div className="flex items-baseline justify-between gap-3 pb-2 border-b border-[#E6DFD3]">
                    <h4 className="font-serif text-sm font-medium text-[#26221E] leading-snug">
                      {day.dayName} — {day.title}
                    </h4>
                    <span className="text-xs font-semibold text-[#5C544B] shrink-0 tabular-nums">
                      {items.length} {items.length === 1 ? 'vare' : 'varer'}
                    </span>
                  </div>
                  <div className="divide-y divide-[#E6DFD3]">
                    {items.map((item, idx) =>
                      renderShoppingItemRow(item, `day-${day.dayNumber}-${item.id}-${idx}`)
                    )}
                  </div>
                </div>
              ))}
            </div>
          )
        ) : activeItemsForRoute.length === 0 ? (
          <div className="p-8 text-center text-[#5C544B]">
            <CheckCircle2 className="w-8 h-8 text-[#4E6E58] mx-auto mb-2" />
            <p className="text-sm font-semibold text-[#26221E]">Ingen varer trengs å handles inn!</p>
            <p className="text-xs text-[#665D53] mt-1">
              {selectedDayGroup
                ? `Alt du trenger til ${selectedDayGroup.day.dayName}s oppskrift er allerede på lager.`
                : 'Alt er allerede på lager i kjøkkenskapet.'}
            </p>
          </div>
        ) : (
          <div className="divide-y divide-[#E6DFD3] border-y sm:border-y-0 border-[#E6DFD3]">
            {activeItemsForRoute.map((item, idx) =>
              renderShoppingItemRow(item, `scope-${shoppingScope}-${item.id}-${idx}`)
            )}
          </div>
        )}
      </div>

      {/* 3. PROGRESSIVE DISCLOSURE: TREKKSPILL FOR DE 70 TILBUDENE */}
      <div className="border-0 sm:border sm:border-[#E6DFD3] rounded-none sm:rounded-3xl overflow-hidden bg-transparent sm:bg-[#FFFDF9] p-0 sm:p-6 shadow-none sm:shadow-soft-card space-y-4">
        <button
          type="button"
          onClick={() => setIsOffersAccordionOpen(!isOffersAccordionOpen)}
          className="w-full flex items-center justify-between text-left min-h-[48px] py-2"
        >
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-xl bg-[#EBF1EC] text-[#4E6E58] border border-[#C9DEC9]">
              <Tag className="w-5 h-5" />
            </div>
            <div>
              <h3 className="font-serif font-medium text-base text-[#26221E]">
                Utforsk alle ukens {allOffers.length} tilbud fra kundeavisene
              </h3>
              <p className="text-xs text-[#5C544B] mt-0.5">
                KIWI, REMA 1000, Extra, MENY, SPAR, Joker og Oda (100% Vegansk & Peanøttfritt)
              </p>
            </div>
          </div>
          {isOffersAccordionOpen ? (
            <ChevronUp className="w-5 h-5 text-[#665D53]" />
          ) : (
            <ChevronDown className="w-5 h-5 text-[#665D53]" />
          )}
        </button>

        {isOffersAccordionOpen && (
          <div className="pt-3 border-t border-[#E6DFD3] space-y-4 animate-in fade-in duration-150">
            {/* Søk og Kjede-filtere */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="relative w-full sm:w-72">
                <Search className="w-4 h-4 text-[#665D53] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={offerSearch}
                  onChange={(e) => setOfferSearch(e.target.value)}
                  placeholder={`Søk i alle ${allOffers.length} tilbud...`}
                  className="w-full bg-[#FAF7F2] border border-[#E6DFD3] rounded-xl pl-9 pr-3 py-2.5 text-base text-[#26221E] placeholder-[#665D53] focus:outline-none focus:border-[#4E6E58] min-h-[48px]"
                />
              </div>

              {/* Kjede-piller */}
              <div className="flex items-center gap-1.5 overflow-x-auto pb-1 scrollbar-none">
                {CHAINS.map((ch) => {
                  const isSelected = selectedChainFilter === ch.key;
                  return (
                    <button
                      key={ch.key}
                      type="button"
                      onClick={() => setSelectedChainFilter(ch.key)}
                      className={`px-3 py-1.5 rounded-xl text-xs font-semibold whitespace-nowrap transition-all min-h-[44px] border ${
                        isSelected
                          ? 'bg-[#EBF1EC] border-[#4E6E58] text-[#36513F]'
                          : 'bg-[#F2EDE4] border-[#E6DFD3] text-[#5C544B] hover:text-[#26221E] hover:bg-[#EAE3D7]'
                      }`}
                    >
                      {ch.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Tilbuds-grid */}
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3 pt-2">
              {filteredOffers.map((off) => {
                const chainBadge = getStoreChainBadgeStyle(off.chain);
                return (
                  <div
                    key={off.id}
                    onClick={() => setSelectedFlyerOffer(off)}
                    className="bg-[#FFFDF9] border border-[#E6DFD3] hover:border-[#4E6E58] p-4 rounded-2xl flex flex-col justify-between transition-all cursor-pointer group shadow-soft-card active:scale-[0.99]"
                  >
                    <div>
                      <div className="flex items-center justify-between text-[10px] font-semibold mb-1">
                        <span className={`px-2 py-0.5 rounded border ${chainBadge.badgeClass}`}>
                          {chainBadge.label}
                        </span>
                        <div className="flex items-center gap-1.5 text-[#665D53]">
                          {off.pageNumber && (
                            <span className="text-[#36513F] font-bold">Side {off.pageNumber}</span>
                          )}
                          <span>•</span>
                          <span>{off.category}</span>
                        </div>
                      </div>

                      <h4 className="font-semibold text-xs sm:text-sm text-[#26221E] line-clamp-2 mt-1 group-hover:text-[#4E6E58] transition-colors">
                        {off.productName}
                      </h4>
                      {off.unitDescription && (
                        <span className="text-[11px] text-[#665D53] block mt-0.5">
                          {off.unitDescription}
                        </span>
                      )}
                    </div>

                    <div className="mt-3 pt-2.5 border-t border-[#E6DFD3] flex items-baseline justify-between">
                      <div>
                        <span className="text-base font-bold text-[#4E6E58] tabular-nums">
                          {off.offerPrice} kr
                        </span>
                        {off.regularPrice && off.regularPrice > off.offerPrice && (
                          <span className="text-[11px] text-[#665D53] line-through ml-1.5 tabular-nums">
                            {off.regularPrice} kr
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-1.5">
                        {off.discountAmountNok && off.discountAmountNok > 0 && (
                          <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-[#F9ECE7] text-[#8F3F29] border border-[#E8CEC5]">
                            Spar {off.discountAmountNok} kr
                          </span>
                        )}
                        <span className="text-[10px] font-semibold px-2 py-1 rounded-lg bg-[#F2EDE4] border border-[#E6DFD3] text-[#5C544B] group-hover:bg-[#4E6E58] group-hover:text-[#FFFDF9] group-hover:border-[#4E6E58] transition-all flex items-center gap-1">
                          <span>Se side</span>
                        </span>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* 4. Flytende Chat-boble Kart-knapp nederst til høyre hvis ikke styrt av global layout */}
      {!onOpenMapModal && (
        <FloatingRouteMapButton
          routeData={routeData}
          isOpen={isMapModalOpen}
          onOpenChange={setIsMapModalOpen}
          onSelectOffer={(off) => setSelectedFlyerOffer(off)}
          onTravelModeChange={handleModeChange}
        />
      )}

      {/* 5. Kundeavis-side Modal (Lightbox for å validere at tilbudet faktisk finnes) */}
      <FlyerPageModal
        offer={selectedFlyerOffer}
        onClose={() => setSelectedFlyerOffer(null)}
      />
    </div>
  );
}
