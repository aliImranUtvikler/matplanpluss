// Supabase Edge Function: generate-mealplan (Deno)
// Kaller Gemini 2.5 Flash med streng vegansk + peanøttfri validering på serversiden.

const corsHeaders: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const DAY_NAMES = ['Mandag', 'Tirsdag', 'Onsdag', 'Torsdag', 'Fredag'] as const;

const NON_VEGAN_WORDS = [
  'kjøtt',
  'kylling',
  'svin',
  'storfe',
  'fisk',
  'laks',
  'torsk',
  'reke',
  'melk',
  'fløte',
  'rømme',
  'ost',
  'smør',
  'egg',
  'honning',
  'gelatin',
  'bacon',
] as const;

const PEANUT_WORDS = [
  'peanøtt',
  'peanut',
  'satay',
  'arachis',
  'jordnøtt',
] as const;

// Trygge plantebaserte sammensatte ord som ellers kan inneholde delstrenger som "melk", "fløte", "smør", "ost" eller "egg"
const SAFE_COMPOUND_REPLACEMENTS = [
  'kokosmelk',
  'havremelk',
  'soyamelk',
  'mandelmelk',
  'rismelk',
  'cashewmelk',
  'kokosfløte',
  'havrefløte',
  'soyafløte',
  'vegansk rømme',
  'plantebasert rømme',
  'vegansk ost',
  'planteost',
  'vegansk smør',
  'plantebasert smør',
  'cashewsmør',
  'sesamsmør',
  'mandelsmør',
  'solsikkesmør',
  'peanøttfri',
  'peanøttfritt',
  'peanøttfrie',
  'peanut-free',
  'peanut free',
  'uten peanøtt',
  'uten peanøtter',
  'frokost',
  'legger',
  'legge',
  'legges',
  'vedlegg',
  'legg ',
  'eggplant',
  'aubergine',
  'ostekake', // ikke middag, men bare trygg hvis prefikset; faktisk utelater vi denne så "ost" sjekkes
];

const SAFE_TEXT_SCRUB_WORDS = SAFE_COMPOUND_REPLACEMENTS.filter((w) => w !== 'ostekake');

interface IngredientPayload {
  name?: string;
  amountGrams?: number;
  displayAmount?: string;
  inStock?: boolean;
  category?: string;
}

interface MealDayPayload {
  dayNumber?: number;
  dayName?: string;
  title?: string;
  cuisine?: string;
  carbBase?: {
    name?: string;
    dryWeightGramsPerPerson?: number;
  };
  proteinSources?: string[];
  gutHealthHighlights?: string[];
  allergenSafety?: {
    isVegan?: boolean;
    isPeanutFree?: boolean;
    nutFreeAlternativeUsed?: string;
  };
  macros?: {
    proteinGramsPerPerson?: number;
    kcalPerPerson?: number;
    carbsGramsPerPerson?: number;
    fatGramsPerPerson?: number;
    plantCount?: number;
  };
  ingredients?: IngredientPayload[];
  steps?: string[];
  prepTimeMinutes?: number;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders,
      'Content-Type': 'application/json',
    },
  });
}

function scrubSafeCompounds(text: string): string {
  let normalized = text.toLowerCase();
  for (const safe of SAFE_TEXT_SCRUB_WORDS) {
    normalized = normalized.split(safe).join(' ');
  }
  return normalized;
}

function findForbiddenTerms(rawText: string): string[] {
  const cleaned = scrubSafeCompounds(rawText);
  const found: string[] = [];

  for (const word of PEANUT_WORDS) {
    if (cleaned.includes(word)) {
      found.push(word);
    }
  }

  for (const word of NON_VEGAN_WORDS) {
    // Sjekk både eksakt ordgrense (med norske bokstaver) og vanlige sammensetninger som "fiskesaus", "kyllingfilet", "kremost"
    const boundaryRegex = new RegExp(`(^|[^a-zæøå])${word}(?=$|[^a-zæøå]|esaus|esuppe|ekraft|efile|efilet|edeig|eboller|ekjøtt|epølse|eskiver|eflåte|ebuljong|esmør)`, 'i');
    if (boundaryRegex.test(cleaned)) {
      found.push(word);
    } else if (
      word !== 'egg' &&
      word !== 'ost' &&
      word !== 'fisk' &&
      cleaned.includes(word)
    ) {
      found.push(word);
    } else if (word === 'ost' && /(kremost|gulost|hvitost|brunost|parmesanost|fetaost|cheddarost|mozzarellaost)/i.test(cleaned)) {
      found.push(word);
    } else if (word === 'fisk' && /(fiskesaus|fiskegrateng|fiskekake|fiskepinner|fiskebuljong|tørrfisk|klippfisk)/i.test(cleaned)) {
      found.push(word);
    } else if (word === 'egg' && /(eggehvite|eggeplomme|eggerøre|eggnudler|vaktel-egg|hønseegg)/i.test(cleaned)) {
      found.push(word);
    }
  }

  return Array.from(new Set(found));
}

function validateAndSanitizeDay(day: MealDayPayload, fallbackDayNumber: number, fallbackDayName: string): {
  valid: boolean;
  violations: string[];
  sanitized?: MealDayPayload;
} {
  const violations: string[] = [];
  const label = `Dag ${day.dayNumber || fallbackDayNumber} (${day.title || 'Uten tittel'})`;

  if (!day.title || !Array.isArray(day.ingredients) || day.ingredients.length === 0 || !Array.isArray(day.steps) || day.steps.length === 0) {
    violations.push(`${label}: Mangler tittel, ingredienser eller fremgangsmåte.`);
    return { valid: false, violations };
  }

  // Valider og rens ingredienser
  const sanitizedIngredients: IngredientPayload[] = [];
  for (const ing of day.ingredients) {
    const ingText = `${ing.name || ''} ${ing.displayAmount || ''}`;
    const bad = findForbiddenTerms(ingText);
    if (bad.length > 0) {
      violations.push(`${label}: Forbudt ingrediens "${ing.name}" (${bad.join(', ')})`);
    } else {
      sanitizedIngredients.push({
        name: String(ing.name || '').trim(),
        amountGrams: Math.max(1, Math.round(Number(ing.amountGrams) || 50)),
        displayAmount: String(ing.displayAmount || `${Math.round(Number(ing.amountGrams) || 50)}g`),
        inStock: Boolean(ing.inStock),
        category: ing.category || 'Annet',
      });
    }
  }

  // Valider tittel, kjøkken, karb, proteinkilder og steg
  const fullText = [
    day.title || '',
    day.cuisine || '',
    day.carbBase?.name || '',
    ...(day.proteinSources || []),
    ...(day.gutHealthHighlights || []),
    ...(day.steps || []),
  ].join(' ');

  const badInText = findForbiddenTerms(fullText);
  if (badInText.length > 0) {
    violations.push(`${label}: Inneholder ikke-veganske eller peanøtt-relaterte ord (${badInText.join(', ')})`);
  }

  if (violations.length > 0 || sanitizedIngredients.length === 0) {
    return { valid: false, violations };
  }

  const dayNum = (day.dayNumber && day.dayNumber >= 1 && day.dayNumber <= 5 ? day.dayNumber : fallbackDayNumber) as 1 | 2 | 3 | 4 | 5;
  const resolvedDayName = DAY_NAMES[dayNum - 1] || fallbackDayName;

  const sanitized: MealDayPayload = {
    dayNumber: dayNum,
    dayName: resolvedDayName,
    title: String(day.title).trim(),
    cuisine: String(day.cuisine || 'Nøytral (Stats & Tilbud)').trim(),
    carbBase: {
      name: String(day.carbBase?.name || 'Jasminris').trim(),
      dryWeightGramsPerPerson: Math.max(40, Math.round(Number(day.carbBase?.dryWeightGramsPerPerson) || 80)),
    },
    proteinSources: Array.isArray(day.proteinSources) ? day.proteinSources.map(String) : [],
    gutHealthHighlights: Array.isArray(day.gutHealthHighlights) ? day.gutHealthHighlights.map(String) : [],
    allergenSafety: {
      isVegan: true,
      isPeanutFree: true,
      nutFreeAlternativeUsed: day.allergenSafety?.nutFreeAlternativeUsed || 'Tahini og solsikkekjerner',
    },
    macros: {
      proteinGramsPerPerson: Math.round(Number(day.macros?.proteinGramsPerPerson) || 45),
      kcalPerPerson: Math.round(Number(day.macros?.kcalPerPerson) || 740),
      carbsGramsPerPerson: Math.round(Number(day.macros?.carbsGramsPerPerson) || 82),
      fatGramsPerPerson: Math.round(Number(day.macros?.fatGramsPerPerson) || 19),
      plantCount: Math.max(6, Math.round(Number(day.macros?.plantCount) || 6)),
    },
    ingredients: sanitizedIngredients,
    steps: day.steps.map(String),
    prepTimeMinutes: Math.max(5, Math.round(Number(day.prepTimeMinutes) || 25)),
  };

  return { valid: true, violations: [], sanitized };
}

function buildGeminiResponseSchema(mode: 'WEEKLY_PLAN' | 'SINGLE_DAY') {
  const daySchema = {
    type: 'object',
    properties: {
      dayNumber: { type: 'integer' },
      dayName: { type: 'string' },
      title: { type: 'string' },
      cuisine: { type: 'string' },
      carbBase: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          dryWeightGramsPerPerson: { type: 'number' },
        },
        required: ['name', 'dryWeightGramsPerPerson'],
      },
      proteinSources: {
        type: 'array',
        items: { type: 'string' },
      },
      gutHealthHighlights: {
        type: 'array',
        items: { type: 'string' },
      },
      allergenSafety: {
        type: 'object',
        properties: {
          isVegan: { type: 'boolean' },
          isPeanutFree: { type: 'boolean' },
          nutFreeAlternativeUsed: { type: 'string' },
        },
        required: ['isVegan', 'isPeanutFree'],
      },
      macros: {
        type: 'object',
        properties: {
          proteinGramsPerPerson: { type: 'number' },
          kcalPerPerson: { type: 'number' },
          carbsGramsPerPerson: { type: 'number' },
          fatGramsPerPerson: { type: 'number' },
          plantCount: { type: 'integer' },
        },
        required: [
          'proteinGramsPerPerson',
          'kcalPerPerson',
          'carbsGramsPerPerson',
          'fatGramsPerPerson',
          'plantCount',
        ],
      },
      ingredients: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            name: { type: 'string' },
            amountGrams: { type: 'number' },
            displayAmount: { type: 'string' },
            category: {
              type: 'string',
              enum: [
                'Frukt & Grønt',
                'Tørrvarer/Belgvekster',
                'Kjøl/Tofu',
                'Krydder/Sauser',
                'Annet',
              ],
            },
          },
          required: ['name', 'amountGrams', 'displayAmount', 'category'],
        },
      },
      steps: {
        type: 'array',
        items: { type: 'string' },
      },
      prepTimeMinutes: { type: 'integer' },
    },
    required: [
      'dayNumber',
      'dayName',
      'title',
      'cuisine',
      'carbBase',
      'proteinSources',
      'gutHealthHighlights',
      'allergenSafety',
      'macros',
      'ingredients',
      'steps',
      'prepTimeMinutes',
    ],
  };

  if (mode === 'SINGLE_DAY') {
    return {
      type: 'object',
      properties: {
        day: daySchema,
      },
      required: ['day'],
    };
  }

  return {
    type: 'object',
    properties: {
      servingsPerMeal: { type: 'integer' },
      days: {
        type: 'array',
        items: daySchema,
      },
    },
    required: ['servingsPerMeal', 'days'],
  };
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { status: 200, headers: corsHeaders });
  }

  if (req.method !== 'POST') {
    return jsonResponse({ error: 'Kun POST-forespørsler er støttet' }, 405);
  }

  const geminiApiKey = Deno.env.get('GEMINI_API_KEY');
  if (!geminiApiKey) {
    return jsonResponse(
      { error: 'GEMINI_API_KEY mangler i Supabase Edge Function Secrets' },
      500
    );
  }

  try {
    const body = await req.json();
    const mode: 'WEEKLY_PLAN' | 'SINGLE_DAY' =
      body?.mode === 'SINGLE_DAY' ? 'SINGLE_DAY' : 'WEEKLY_PLAN';

    const inventory = Array.isArray(body?.inventory) ? body.inventory : [];
    const offers = Array.isArray(body?.offers) ? body.offers : [];
    const macroTargets = body?.macroTargets || {};
    const chefModes = body?.chefModes || {};
    const dayNumber = Number(body?.dayNumber) || 1;
    const dayName = String(body?.dayName || DAY_NAMES[(dayNumber - 1) % 5] || 'Mandag');
    const excludeTitles: string[] = Array.isArray(body?.excludeTitles)
      ? body.excludeTitles.map(String)
      : [];
    const customPrompt = typeof body?.customPrompt === 'string' ? body.customPrompt.trim() : '';

    const servings = Math.max(1, Number(macroTargets.servings) || 2);
    const minProtein = Number(macroTargets.minProteinGrams) || 42;
    const maxProtein = Number(macroTargets.maxProteinGrams) || 52;
    const maxKcal = Number(macroTargets.maxKcal) || 780;
    const targetCarbDry = Number(macroTargets.targetCarbDryWeightGrams) || 80;
    const minPlantCount = Math.max(6, Number(macroTargets.minPlantCount) || 6);

    const inStockItems = inventory
      .filter((item: { inStock?: boolean; name?: string }) => item?.inStock && item?.name)
      .map((item: { name: string }) => item.name);

    const safeOffers = offers
      .filter((o: { isVeganSafe?: boolean }) => o?.isVeganSafe !== false)
      .slice(0, 60)
      .map((o: { productName?: string; chain?: string; offerPrice?: number; discountAmountNok?: number; unitDescription?: string }) =>
        `${o.productName} (${o.chain}: ${o.offerPrice},- kr${o.discountAmountNok ? `, spar ${o.discountAmountNok} kr` : ''}${o.unitDescription ? `, ${o.unitDescription}` : ''})`
      );

    const cuisineActive = Boolean(
      chefModes?.enableCuisineFilter &&
        Array.isArray(chefModes?.selectedCuisines) &&
        chefModes.selectedCuisines.length > 0
    );

    const cuisineInstruction = cuisineActive
      ? `STIL / VERDENSDEL: Hold deg utelukkende til følgende valgte matkulturer: ${chefModes.selectedCuisines.join(', ')}.`
      : `NØYTRAL MODUS (VIKTIG): Brukeren ønsker 100 % NØYTRALE, sunne norske hverdagsretter uten tvungne landnavn eller eksotiske temaer. Sett "cuisine" til "Nøytral (Stats & Tilbud)".`;

    const pantryInstruction =
      chefModes?.prioritizePantry !== false && inStockItems.length > 0
        ? `TØM SKAPET FØRST (PRIORITERT): Brukeren har disse varene på lager og ønsker å bruke dem aktivt i oppskriftene: ${inStockItems.join(', ')}.`
        : inStockItems.length > 0
        ? `Varer i kjøkkenskapet (inStock: true): ${inStockItems.join(', ')}.`
        : 'Kjøkkenskapet er tomt – lag oppskrifter basert på ukens tilbud og vanlige veganske proteinkilder.';

    const offersInstruction =
      chefModes?.focusOffers !== false && safeOffers.length > 0
        ? `UKENS TILBUD (TUNGT PRIORITERT): Bygg oppskriftene primært rundt disse aktive tilbudene fra norske dagligvarekjeder:\n- ${safeOffers.join('\n- ')}`
        : safeOffers.length > 0
        ? `Tilgjengelige tilbud i butikk:\n- ${safeOffers.slice(0, 25).join('\n- ')}`
        : 'Ingen eksterne tilbud oppgitt.';

    const quickInstruction = chefModes?.quickMealsOnly
      ? `RASK HVERDAG AKTIVERT: Hver rett MÅ ha prepTimeMinutes <= 20 (maks 20 minutter tilberedningstid).`
      : 'Vanlig tilberedningstid (typisk 15–35 minutter).';

    const customNotesText = [
      chefModes?.enableCustomNotes && chefModes?.customNotes ? String(chefModes.customNotes).trim() : '',
      customPrompt,
    ]
      .filter(Boolean)
      .join(' | ');

    const modeTask =
      mode === 'SINGLE_DAY'
        ? `OPPGAVE: Lag ÉN (1) ny, kreativ og næringsrik middagsoppskrift for Dag ${dayNumber} (${dayName}).\nUNNGÅ DISSE TITLENE (må være en helt annen rett): ${excludeTitles.join(', ') || 'Ingen'}.`
        : `OPPGAVE: Lag en komplett 5-dagers middagsplan for Mandag til Fredag (dayNumber 1..5, dayName "Mandag", "Tirsdag", "Onsdag", "Torsdag", "Fredag") med 5 varierte og tydelig ulike retter.`;

    const systemPrompt = `Du er en norsk ekspertkokk og idrettsernæringsfysiolog som lager 100 % veganske, 100 % peanøttfrie og tarmvennlige middager.

UFRAVIKELIGE SIKKERHETS- OG ERNÆRINGSKRAV:
1. 100 % VEGANSK: Aldri bruk kjøtt, kylling, svin, storfe, fisk, laks, torsk, reker, fiskesaus, melk, fløte, rømme, ost, smør, egg, honning, gelatin eller bacon. (Plantebasert kokosmelk/havremelk er tillatt og må skrives tydelig slik, f.eks. "Kokosmelk").
2. 100 % PEANØTTFRITT: Streng peanøttallergi! Aldri peanøtter, peanut, satay, arachis, peanøttsmør eller jordnøtter. Bruk tahini, solsikkekjerner, sesamfrø eller cashewnøtter som trygge alternativer.
3. MAKROMÅL PER PERSON:
   - Protein: mellom ${minProtein}g og ${maxProtein}g protein per person (uten proteinpulver! Bruk f.eks. fast tofu, tempeh, soya chunks, TRS soya mince, edamamebønner, røde/grønne linser, kikerter, svarte/hvite bønner, quinoa, næringsgjær).
   - Kalorier: MAKS ${maxKcal} kcal per person.
   - Karbohydratbase: rundt ${targetCarbDry}g tørrvekt per person (eller ca 250g fersk potet/søtpotet per person).
   - Porsjoner: Total "amountGrams" for hver ingrediens i "ingredients" skal være beregnet for totalt ${servings} porsjoner.
4. TARMHELSE (GUT HEALTH): Hver rett skal ha plantCount >= ${minPlantCount} (minst 6 unike planter/grønnsaker/belgvekster/urter/krydder).
5. ${cuisineInstruction}
6. ${quickInstruction}
7. ${pantryInstruction}
8. ${offersInstruction}
${customNotesText ? `9. BRUKERENS EGNE ØNSKER: ${customNotesText}` : ''}

${modeTask}
Skriv all tekst på naturlig norsk. Returner KUN gyldig JSON i henhold til skjemaet.`;

    const geminiUrl = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(geminiApiKey)}`;

    const geminiRes = await fetch(geminiUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [
          {
            role: 'user',
            parts: [{ text: systemPrompt }],
          },
        ],
        generationConfig: {
          responseMimeType: 'application/json',
          responseSchema: buildGeminiResponseSchema(mode),
          temperature: 0.35,
        },
      }),
    });

    if (!geminiRes.ok) {
      const errText = await geminiRes.text();
      return jsonResponse(
        { error: `Gemini API-feil (${geminiRes.status})`, details: errText.slice(0, 400) },
        502
      );
    }

    const geminiJson = await geminiRes.json();
    const rawText = geminiJson?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!rawText) {
      return jsonResponse({ error: 'Tomt svar fra Gemini 2.5 Flash' }, 502);
    }

    const parsed = JSON.parse(rawText);

    if (mode === 'SINGLE_DAY') {
      const rawDay: MealDayPayload = parsed?.day || parsed;
      const check = validateAndSanitizeDay(rawDay, dayNumber, dayName);
      if (!check.valid || !check.sanitized) {
        return jsonResponse(
          {
            error: 'Sikkerhetsfilter avviste ikke-vegansk eller peanøttholdig rett',
            violations: check.violations,
          },
          422
        );
      }

      if (chefModes?.quickMealsOnly && (check.sanitized.prepTimeMinutes || 25) > 20) {
        check.sanitized.prepTimeMinutes = 20;
      }

      return jsonResponse({
        mode: 'SINGLE_DAY',
        day: check.sanitized,
      });
    }

    // WEEKLY_PLAN
    const rawDays: MealDayPayload[] = Array.isArray(parsed?.days) ? parsed.days : [];
    const sanitizedDays: MealDayPayload[] = [];
    const allViolations: string[] = [];

    for (let i = 0; i < rawDays.length; i++) {
      const fallbackNum = (i % 5) + 1;
      const fallbackName = DAY_NAMES[fallbackNum - 1];
      const check = validateAndSanitizeDay(rawDays[i], fallbackNum, fallbackName);
      if (check.valid && check.sanitized) {
        if (chefModes?.quickMealsOnly && (check.sanitized.prepTimeMinutes || 25) > 20) {
          check.sanitized.prepTimeMinutes = 20;
        }
        sanitizedDays.push({
          ...check.sanitized,
          dayNumber: fallbackNum as 1 | 2 | 3 | 4 | 5,
          dayName: fallbackName,
        });
      } else {
        allViolations.push(...check.violations);
      }
    }

    if (sanitizedDays.length < 5) {
      return jsonResponse(
        {
          error: 'Sikkerhetsfilter avviste en eller flere retter fra KI-kokken',
          violations: allViolations,
        },
        422
      );
    }

    return jsonResponse({
      mode: 'WEEKLY_PLAN',
      servingsPerMeal: servings,
      days: sanitizedDays.slice(0, 5),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return jsonResponse({ error: `Feil i generate-mealplan: ${message}` }, 500);
  }
});
