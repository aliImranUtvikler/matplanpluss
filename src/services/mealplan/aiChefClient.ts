/**
 * AI CHEF CLIENT (100 % Browser-kompatibel TypeScript)
 * ====================================================
 * Kaller Supabase Edge Function `generate-mealplan` (Gemini 2.5 Flash) og normaliserer
 * alle returnerte retter mot brukerens faktiske kjøkkenskap (`inventory`) og ukens
 * kundeavistilbud (`offers`) via `offerMatcher.ts`.
 *
 * Har skuddsikker automatisk fallback til `dynamicMacroScaler.ts` dersom Edge Function
 * ikke er deployet ennå (404), returnerer feil (500/422), eller nettverket er nede.
 */

import type {
  ChefModePreferences,
  InventoryItem,
  MealPlanDay,
  NormalizedOffer,
  OfferCategory,
  RecipeIngredient,
  ShoppingListItem,
  UserMacroTargets,
  WeeklyMealPlanResponse
} from '../../types/contracts';
import { FALLBACK_SUPABASE_URL, buildSupabaseHeaders } from '../db/userDatabaseService';
import {
  ensureValidSupabaseAccessToken,
  getRawGoogleIdToken
} from '../auth/googleSsoService';
import {
  findMatchingOffersForIngredientName,
  matchOffersToShoppingList
} from '../offers/offerMatcher';
import {
  CHEF_CATALOG_RECIPES,
  NEUTRAL_OFFER_RECIPES,
  cleanSlug,
  computeRealRecipeMacros,
  getAlternativeRecipeForDay,
  isDinnerSuitableOffer,
  scaleMealPlanToMacroTargets,
  validateDinnerProteinQuality
} from './dynamicMacroScaler';

export interface GenerateWeeklyPlanOptions {
  inventory: InventoryItem[];
  offers: NormalizedOffer[];
  macroTargets: UserMacroTargets;
  chefModes?: ChefModePreferences;
  customPrompt?: string;
  baseDays?: MealPlanDay[];
}

export interface GenerateWeeklyPlanResult {
  plan: WeeklyMealPlanResponse;
  usedAi: boolean;
  fallbackReason?: string;
  totalEstimatedCostNok: number;
  totalEstimatedSavingsNok: number;
}

export interface SwapSingleDayOptions {
  currentTitle: string;
  dayNumber: 1 | 2 | 3 | 4 | 5;
  dayName: string;
  inventory: InventoryItem[];
  offers: NormalizedOffer[];
  macroTargets: UserMacroTargets;
  chefModes?: ChefModePreferences;
  excludeTitles?: string[];
  customPrompt?: string;
}

export interface SwapSingleDayResult {
  day: MealPlanDay;
  usedAi: boolean;
  fallbackReason?: string;
}

const DAY_NAMES = ['Mandag', 'Tirsdag', 'Onsdag', 'Torsdag', 'Fredag'] as const;

const VALID_CATEGORIES: ReadonlySet<OfferCategory> = new Set([
  'Frukt & Grønt',
  'Tørrvarer/Belgvekster',
  'Kjøl/Tofu',
  'Krydder/Sauser',
  'Annet'
]);

async function getEdgeFunctionEndpoint(): Promise<{ url: string; headers: Record<string, string> }> {
  const rawUrl =
    (typeof process !== 'undefined' && process.env?.NEXT_PUBLIC_SUPABASE_URL) ||
    FALLBACK_SUPABASE_URL;
  const rawAnon =
    (typeof process !== 'undefined' ? process.env?.NEXT_PUBLIC_SUPABASE_ANON_KEY : '') || '';

  const baseUrl = rawUrl.trim().replace(/^["']|["']$/g, '').replace(/\/$/, '');
  const anonKey = rawAnon.trim().replace(/^["']|["']$/g, '');
  const authToken = await ensureValidSupabaseAccessToken();
  const googleIdToken = getRawGoogleIdToken();

  const headers: Record<string, string> = {
    'Content-Type': 'application/json'
  };

  if (anonKey) {
    Object.assign(headers, buildSupabaseHeaders(anonKey, authToken));
  }
  if (authToken) {
    headers['Authorization'] = `Bearer ${authToken}`;
  }
  if (googleIdToken) {
    headers['x-google-id-token'] = googleIdToken;
  }

  return {
    url: `${baseUrl}/functions/v1/generate-mealplan`,
    headers
  };
}

function buildInventoryLookup(inventory: InventoryItem[]): Map<string, boolean> {
  const map = new Map<string, boolean>();
  for (const item of inventory) {
    map.set(cleanSlug(item.name), item.inStock);
    for (const kw of item.searchKeywords || []) {
      map.set(cleanSlug(kw), item.inStock);
    }
  }
  return map;
}

function resolveIngredientInStock(
  ingredientName: string,
  inventory: InventoryItem[],
  lookup: Map<string, boolean>,
  existingInStock?: boolean
): boolean {
  const slug = cleanSlug(ingredientName);
  if (lookup.has(slug)) {
    return lookup.get(slug)!;
  }

  for (const item of inventory) {
    const itemSlug = cleanSlug(item.name);
    if (
      (itemSlug.length >= 3 && (slug.includes(itemSlug) || itemSlug.includes(slug))) ||
      (item.searchKeywords || []).some((kw) => {
        const kwSlug = cleanSlug(kw);
        return kwSlug.length >= 3 && (slug.includes(kwSlug) || kwSlug.includes(slug));
      })
    ) {
      return item.inStock;
    }
  }

  return Boolean(existingInStock);
}

function normalizeCategory(raw?: string): OfferCategory {
  if (raw && VALID_CATEGORIES.has(raw as OfferCategory)) {
    return raw as OfferCategory;
  }
  return 'Annet';
}

/**
 * Normaliserer én dag mot inventar (`inStock`) og sikrer gyldig `MealPlanDay`-struktur.
 */
export function normalizeMealPlanDay(
  rawDay: MealPlanDay,
  dayNumber: 1 | 2 | 3 | 4 | 5,
  inventory: InventoryItem[],
  macroTargets: UserMacroTargets,
  chefModes?: ChefModePreferences
): MealPlanDay {
  const invLookup = buildInventoryLookup(inventory);
  const resolvedDayName = DAY_NAMES[dayNumber - 1] || rawDay.dayName || 'Mandag';

  const normalizedIngredients: RecipeIngredient[] = (rawDay.ingredients || []).map((ing) => {
    const amount = Math.max(1, Math.round(Number(ing.amountGrams) || 50));
    const inStock = resolveIngredientInStock(ing.name, inventory, invLookup, ing.inStock);
    return {
      name: String(ing.name || 'Ingrediens').trim(),
      amountGrams: amount,
      displayAmount: String(ing.displayAmount || `${amount}g`).trim(),
      inStock,
      category: normalizeCategory(ing.category)
    };
  });

  const servings = Math.max(1, macroTargets.servings || 2);
  const realMacros = computeRealRecipeMacros(normalizedIngredients, servings, inventory);
  const minPlant = Math.max(6, macroTargets.minPlantCount || 6);
  const prepTime = chefModes?.quickMealsOnly
    ? Math.min(20, Math.max(5, Math.round(Number(rawDay.prepTimeMinutes) || 20)))
    : Math.max(5, Math.round(Number(rawDay.prepTimeMinutes) || 25));

  return {
    dayNumber,
    dayName: resolvedDayName,
    title: String(rawDay.title || `Dagens veganske rett (${resolvedDayName})`).trim(),
    cuisine:
      chefModes && chefModes.enableCuisineFilter === false
        ? 'Nøytral (Stats & Tilbud)'
        : String(rawDay.cuisine || 'Nøytral (Stats & Tilbud)').trim(),
    carbBase: {
      name: String(rawDay.carbBase?.name || 'Jasminris').trim(),
      dryWeightGramsPerPerson: Math.max(
        40,
        Math.round(Number(rawDay.carbBase?.dryWeightGramsPerPerson) || macroTargets.targetCarbDryWeightGrams || 80)
      )
    },
    proteinSources: Array.isArray(rawDay.proteinSources) ? rawDay.proteinSources.map(String) : [],
    gutHealthHighlights: Array.isArray(rawDay.gutHealthHighlights)
      ? rawDay.gutHealthHighlights.map(String)
      : [],
    allergenSafety: {
      isVegan: true,
      isPeanutFree: true,
      nutFreeAlternativeUsed:
        rawDay.allergenSafety?.nutFreeAlternativeUsed || 'Tahini og solsikkekjerner'
    },
    macros: {
      proteinGramsPerPerson: realMacros.proteinGramsPerPerson,
      kcalPerPerson: realMacros.kcalPerPerson,
      carbsGramsPerPerson: realMacros.carbsGramsPerPerson,
      fatGramsPerPerson: realMacros.fatGramsPerPerson,
      plantCount: Math.max(
        realMacros.plantCount,
        Math.min(normalizedIngredients.length, Math.round(Number(rawDay.macros?.plantCount) || Math.max(minPlant, realMacros.plantCount)))
      )
    },
    ingredients: normalizedIngredients,
    steps: Array.isArray(rawDay.steps) ? rawDay.steps.map(String) : [],
    prepTimeMinutes: prepTime
  };
}

/**
 * Bygger synkronisert `WeeklyMealPlanResponse` + estimert totalkostnad og rabattbesparelse
 * ved å kjøre handlelisten gjennom `offerMatcher.ts` (`matchOffersToShoppingList` og
 * `findMatchingOffersForIngredientName`) og inventarstatus (`inStock`).
 */
export function buildNormalizedWeeklyPlan(
  days: MealPlanDay[],
  inventory: InventoryItem[],
  offers: NormalizedOffer[],
  macroTargets: UserMacroTargets,
  chefModes?: ChefModePreferences
): {
  plan: WeeklyMealPlanResponse;
  totalEstimatedCostNok: number;
  totalEstimatedSavingsNok: number;
} {
  const servings = Math.max(1, macroTargets.servings || 2);
  const normalizedDays = days.slice(0, 5).map((day, idx) => {
    const dayNum = (idx + 1) as 1 | 2 | 3 | 4 | 5;
    return normalizeMealPlanDay(day, dayNum, inventory, macroTargets, chefModes);
  });

  const pantrySet = new Set<string>();
  const shoppingMap = new Map<
    string,
    {
      id: string;
      ingredientName: string;
      totalAmountGrams: number;
      category: OfferCategory;
      usedOnDays: Set<number>;
    }
  >();

  for (const day of normalizedDays) {
    for (const ing of day.ingredients) {
      if (ing.inStock) {
        pantrySet.add(ing.name);
      } else {
        const slug = cleanSlug(ing.name);
        const existing = shoppingMap.get(slug);
        if (existing) {
          existing.totalAmountGrams += ing.amountGrams;
          existing.usedOnDays.add(day.dayNumber);
        } else {
          shoppingMap.set(slug, {
            id: slug,
            ingredientName: ing.name,
            totalAmountGrams: ing.amountGrams,
            category: ing.category,
            usedOnDays: new Set([day.dayNumber])
          });
        }
      }
    }
  }

  const rawShoppingList: ShoppingListItem[] = Array.from(shoppingMap.values()).map((item) => ({
    id: item.id,
    ingredientName: item.ingredientName,
    totalAmountGrams: item.totalAmountGrams,
    displayAmount: `${item.totalAmountGrams}g totalt (${Array.from(item.usedOnDays)
      .sort((a, b) => a - b)
      .map((d) => `Dag ${d}`)
      .join(', ')})`,
    category: item.category,
    usedOnDays: Array.from(item.usedOnDays).sort((a, b) => a - b)
  }));

  const matchedList =
    offers.length > 0 ? matchOffersToShoppingList(rawShoppingList, offers, inventory) : rawShoppingList;

  // Sikre treff også via synonym-motoren i findMatchingOffersForIngredientName
  const enrichedShoppingList: ShoppingListItem[] = matchedList.map((item) => {
    if (item.matchedOffers && item.matchedOffers.length > 0) {
      return item;
    }
    const synonymMatches = findMatchingOffersForIngredientName(item.ingredientName, offers, 3);
    return synonymMatches.length > 0
      ? { ...item, matchedOffers: synonymMatches }
      : item;
  });

  let totalEstimatedCostNok = 0;
  let totalEstimatedSavingsNok = 0;

  for (const item of enrichedShoppingList) {
    const bestOffer = item.matchedOffers?.[0];
    if (bestOffer) {
      totalEstimatedCostNok += bestOffer.offerPrice || 0;
      const saving =
        bestOffer.discountAmountNok ??
        (bestOffer.regularPrice && bestOffer.regularPrice > bestOffer.offerPrice
          ? bestOffer.regularPrice - bestOffer.offerPrice
          : 0);
      totalEstimatedSavingsNok += saving;
    }
  }

  return {
    plan: {
      generatedAt: new Date().toISOString(),
      servingsPerMeal: servings,
      days: normalizedDays,
      shoppingList: enrichedShoppingList,
      pantryItemsUsed: Array.from(pantrySet).sort()
    },
    totalEstimatedCostNok: Math.round(totalEstimatedCostNok),
    totalEstimatedSavingsNok: Math.round(totalEstimatedSavingsNok)
  };
}

function getDefaultBaseDays(): MealPlanDay[] {
  const allCatalog = Object.values(CHEF_CATALOG_RECIPES).flat();
  return [...NEUTRAL_OFFER_RECIPES, ...allCatalog];
}

function computeTotalsFromPlan(plan: WeeklyMealPlanResponse): {
  totalEstimatedCostNok: number;
  totalEstimatedSavingsNok: number;
} {
  let totalEstimatedCostNok = 0;
  let totalEstimatedSavingsNok = 0;
  for (const item of plan.shoppingList || []) {
    const bestOffer = item.matchedOffers?.[0];
    if (bestOffer) {
      totalEstimatedCostNok += bestOffer.offerPrice || 0;
      const saving =
        bestOffer.discountAmountNok ??
        (bestOffer.regularPrice && bestOffer.regularPrice > bestOffer.offerPrice
          ? bestOffer.regularPrice - bestOffer.offerPrice
          : 0);
      totalEstimatedSavingsNok += saving;
    }
  }
  return {
    totalEstimatedCostNok: Math.round(totalEstimatedCostNok),
    totalEstimatedSavingsNok: Math.round(totalEstimatedSavingsNok)
  };
}

/**
 * Genererer en komplett 5-dagers ukeplan ved hjelp av Supabase Edge Function `generate-mealplan`
 * (Gemini 2.5 Flash). Faller automatisk og trygt tilbake til `dynamicMacroScaler.ts` ved feil.
 */
export async function generatePersonalWeeklyPlanWithAi(
  options: GenerateWeeklyPlanOptions
): Promise<GenerateWeeklyPlanResult> {
  const { inventory, offers, macroTargets, chefModes, customPrompt, baseDays } = options;

  try {
    const { url, headers } = await getEdgeFunctionEndpoint();
    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        mode: 'WEEKLY_PLAN',
        inventory,
        offers: offers.filter((o) => isDinnerSuitableOffer(o)).slice(0, 60),
        macroTargets,
        chefModes,
        customPrompt: customPrompt?.trim() || undefined
      })
    });

    if (!res.ok) {
      let reason = `Edge Function svarte HTTP ${res.status}`;
      try {
        const errJson = await res.json();
        if (errJson?.error) reason = errJson.error;
      } catch {}
      throw new Error(reason);
    }

    const data = await res.json();
    if (!Array.isArray(data?.days) || data.days.length === 0) {
      throw new Error('Ugyldig svarformat fra KI-kokken (mangler days)');
    }

    const initialNormalized = buildNormalizedWeeklyPlan(
      data.days as MealPlanDay[],
      inventory,
      offers,
      macroTargets,
      chefModes
    );

    const minProtein = macroTargets.minProteinGrams || 40;
    const usedTitles = new Set<string>(initialNormalized.plan.days.map((d) => d.title));
    let hadQualityReplacements = false;

    const verifiedDays: MealPlanDay[] = initialNormalized.plan.days.map((day) => {
      const check = validateDinnerProteinQuality(day, day.macros, minProtein, inventory);
      if (check.valid) {
        return day;
      }

      hadQualityReplacements = true;
      console.warn(`[aiChefClient] Avviste svak KI-rett på Dag ${day.dayNumber} ("${day.title}"): ${check.reason}`);
      const alt = getAlternativeRecipeForDay(
        day.title,
        day.dayNumber,
        chefModes,
        inventory,
        offers,
        Array.from(usedTitles)
      );
      if (!alt) return day;

      usedTitles.add(alt.title);
      const scaledSingle = scaleMealPlanToMacroTargets([alt], macroTargets, inventory, offers, undefined);
      const chosen = scaledSingle.days[0] || alt;
      return {
        ...chosen,
        dayNumber: day.dayNumber,
        dayName: day.dayName
      };
    });

    const normalized = hadQualityReplacements
      ? buildNormalizedWeeklyPlan(verifiedDays, inventory, offers, macroTargets, chefModes)
      : initialNormalized;

    return {
      plan: normalized.plan,
      usedAi: true,
      totalEstimatedCostNok: normalized.totalEstimatedCostNok,
      totalEstimatedSavingsNok: normalized.totalEstimatedSavingsNok
    };
  } catch (err) {
    const fallbackReason = err instanceof Error ? err.message : String(err);
    const fallbackPlan = scaleMealPlanToMacroTargets(
      baseDays && baseDays.length > 0 ? baseDays : getDefaultBaseDays(),
      macroTargets,
      inventory,
      offers,
      chefModes
    );
    const totals = computeTotalsFromPlan(fallbackPlan);

    return {
      plan: fallbackPlan,
      usedAi: false,
      fallbackReason,
      totalEstimatedCostNok: totals.totalEstimatedCostNok,
      totalEstimatedSavingsNok: totals.totalEstimatedSavingsNok
    };
  }
}

/**
 * Henter én ny alternativ rett for en spesifikk dag via Supabase Edge Function `generate-mealplan`.
 * Faller automatisk og trygt tilbake til `getAlternativeRecipeForDay` fra `dynamicMacroScaler.ts`.
 */
export async function swapSingleDayRecipeWithAi(
  options: SwapSingleDayOptions
): Promise<SwapSingleDayResult> {
  const {
    currentTitle,
    dayNumber,
    dayName,
    inventory,
    offers,
    macroTargets,
    chefModes,
    excludeTitles = [],
    customPrompt
  } = options;

  const combinedExcludes = Array.from(new Set([currentTitle, ...excludeTitles].filter(Boolean)));

  try {
    const { url, headers } = await getEdgeFunctionEndpoint();
    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        mode: 'SINGLE_DAY',
        inventory,
        offers: offers.filter((o) => isDinnerSuitableOffer(o)).slice(0, 60),
        macroTargets,
        chefModes,
        dayNumber,
        dayName,
        excludeTitles: combinedExcludes,
        customPrompt: customPrompt?.trim() || undefined
      })
    });

    if (!res.ok) {
      let reason = `Edge Function svarte HTTP ${res.status}`;
      try {
        const errJson = await res.json();
        if (errJson?.error) reason = errJson.error;
      } catch {}
      throw new Error(reason);
    }

    const data = await res.json();
    const rawDay: MealPlanDay | undefined = data?.day || (Array.isArray(data?.days) ? data.days[0] : undefined);
    if (!rawDay || !rawDay.title || !Array.isArray(rawDay.ingredients)) {
      throw new Error('Ugyldig oppskriftssvar fra KI-kokken');
    }

    const normalizedDay = normalizeMealPlanDay(
      rawDay,
      dayNumber,
      inventory,
      macroTargets,
      chefModes
    );

    const quality = validateDinnerProteinQuality(
      normalizedDay,
      normalizedDay.macros,
      macroTargets.minProteinGrams || 40,
      inventory
    );
    if (!quality.valid) {
      throw new Error(quality.reason || 'KI-retten oppfylte ikke protein- eller middagskravet');
    }

    return {
      day: normalizedDay,
      usedAi: true
    };
  } catch (err) {
    const fallbackReason = err instanceof Error ? err.message : String(err);
    const alternative = getAlternativeRecipeForDay(
      currentTitle,
      dayNumber,
      chefModes,
      inventory,
      offers,
      excludeTitles
    );

    if (!alternative) {
      throw new Error(`Kunne ikke finne alternativ oppskrift (${fallbackReason})`);
    }

    // Skaler den valgte enkeltdagen uten å trigge 5-dagers rotasjon i selectAndAdjustDaysForChefModes
    const scaledSingle = scaleMealPlanToMacroTargets(
      [alternative],
      macroTargets,
      inventory,
      offers,
      undefined
    );

    const scaledDay = scaledSingle.days[0]
      ? { ...scaledSingle.days[0], dayNumber, dayName }
      : { ...alternative, dayNumber, dayName };

    return {
      day: scaledDay,
      usedAi: false,
      fallbackReason
    };
  }
}
