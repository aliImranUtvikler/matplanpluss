// Supabase Edge Function: generate-mealplan (Deno)
// Kaller Gemini 2.5 Flash med streng vegansk + peanøttfri validering, CORS-hviteliste,
// kryptografisk brukerverifisering, rate-limiting og input-begrensning på serversiden.

const DEFAULT_ALLOWED_ORIGINS = [
  'https://aliimranutvikler.github.io',
  'https://aiali.no',
  'https://vee.aiali.no',
  'http://localhost:3000',
  'http://127.0.0.1:3000',
];

const DEFAULT_GOOGLE_CLIENT_ID =
  '605524032014-es9cn6hcjv83ljr1t3rmr3lehnvogsun.apps.googleusercontent.com';

const MAX_BODY_BYTES = 65536;
const RATE_LIMIT_PER_MINUTE = 4;
const RATE_LIMIT_PER_HOUR = 15;
const RATE_LIMIT_PER_24H = 40;

const inMemoryRateLimitMap = new Map<string, number[]>();

function getAllowedOrigins(): Set<string> {
  const envOrigins = (Deno.env.get('ALLOWED_ORIGINS') || '')
    .split(',')
    .map((o) => o.trim().replace(/\/$/, ''))
    .filter(Boolean);
  return new Set([...DEFAULT_ALLOWED_ORIGINS, ...envOrigins]);
}

function isOriginAllowed(origin: string | null): boolean {
  if (!origin) return true;
  const cleanOrigin = origin.trim().replace(/\/$/, '');
  return getAllowedOrigins().has(cleanOrigin);
}

function buildCorsHeaders(origin: string | null): Record<string, string> {
  const headers: Record<string, string> = {
    'Access-Control-Allow-Headers':
      'authorization, x-client-info, apikey, content-type, x-google-id-token',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    Vary: 'Origin',
  };

  if (origin && isOriginAllowed(origin)) {
    headers['Access-Control-Allow-Origin'] = origin.trim().replace(/\/$/, '');
  }

  return headers;
}

function sanitizeText(value: unknown, maxLen: number): string {
  if (typeof value !== 'string') return '';
  return value
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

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

const NON_DINNER_OFFER_TERMS = [
  'melis',
  'sukker',
  'vaniljesukker',
  'bakepulver',
  'kokesjokolade',
  'sjokolade',
  'marsipan',
  'kake',
  'kjeks',
  'pepperkake',
  'dessert',
  'iskrem',
  'godteri',
  'chips',
  'potetgull',
  'snacks',
  'julebrus',
  'brus',
  'cola',
  'pepsi',
  'fanta',
  'energidrikk',
  'battery',
  'gatorade',
  'saft',
  'juice',
  'gløgg',
  'kaffe',
  'kakao',
  'grøtris',
  'risgrøt',
  'syltetøy',
  'såpe',
  'toalettpapir',
  'vaskemiddel',
  'tannkrem',
  'pinnekjøttpinner',
] as const;

function isDinnerSuitableOffer(productName: string): boolean {
  if (!productName) return false;
  const lower = productName.toLowerCase();
  return !NON_DINNER_OFFER_TERMS.some((term) => lower.includes(term));
}

const SERVER_INGREDIENT_MACROS: Array<{
  keys: string[];
  protein: number;
  kcal: number;
  carbs: number;
  fat: number;
  isProteinCore?: boolean;
}> = [
  { keys: ['soya chunks', 'soya mince', 'soyabiter', 'næringsgjær'], protein: 50, kcal: 360, carbs: 30, fat: 3, isProteinCore: true },
  { keys: ['seitan'], protein: 25, kcal: 140, carbs: 5, fat: 1.5, isProteinCore: true },
  { keys: ['røde linser', 'grønne linser', 'belugalinser', 'brune linser'], protein: 24, kcal: 335, carbs: 51, fat: 1.5, isProteinCore: true },
  { keys: ['bønnepasta', 'linsepasta', 'kikertfusilli', 'kikertpasta'], protein: 21, kcal: 345, carbs: 50, fat: 5, isProteinCore: true },
  { keys: ['tempeh'], protein: 19, kcal: 195, carbs: 8, fat: 11, isProteinCore: true },
  { keys: ['vegansk kjøttdeig', 'vegansk farse', 'soyafarse'], protein: 18, kcal: 170, carbs: 6, fat: 7, isProteinCore: true },
  { keys: ['fast tofu', 'tofu'], protein: 15, kcal: 135, carbs: 2, fat: 8, isProteinCore: true },
  { keys: ['quinoa'], protein: 14, kcal: 370, carbs: 64, fat: 6, isProteinCore: true },
  { keys: ['edamame'], protein: 12, kcal: 130, carbs: 8, fat: 5, isProteinCore: true },
  { keys: ['kikerter', 'svarte bønner', 'hvite bønner', 'kidneybønner', 'linser', 'bønner'], protein: 9, kcal: 130, carbs: 19, fat: 2, isProteinCore: true },
  { keys: ['grønne erter', 'erter'], protein: 5.4, kcal: 81, carbs: 14, fat: 0.4, isProteinCore: true },
  { keys: ['solsikkekjerner', 'tahini', 'cashew', 'sesamfrø'], protein: 19, kcal: 580, carbs: 16, fat: 50 },
  { keys: ['miso'], protein: 12, kcal: 190, carbs: 24, fat: 6 },
  { keys: ['soyasaus', 'tamari'], protein: 8, kcal: 60, carbs: 5, fat: 0 },
  { keys: ['soyadrikk', 'soyamelk'], protein: 3.3, kcal: 40, carbs: 2.5, fat: 1.8 },
  { keys: ['havredrikk', 'havremelk', 'mandeldrikk', 'mandelmelk', 'plantedrikk'], protein: 1, kcal: 42, carbs: 6.5, fat: 1.5 },
  { keys: ['pasta', 'spaghetti', 'nudler', 'couscous', 'bulgur', 'havregryn'], protein: 12, kcal: 350, carbs: 70, fat: 1.5 },
  { keys: ['basmatiris', 'jasminris', 'glutenrik ris', 'grøtris', 'risgrøt', 'ris'], protein: 7, kcal: 350, carbs: 78, fat: 0.6 },
  { keys: ['potet', 'søtpotet'], protein: 2, kcal: 82, carbs: 18, fat: 0.1 },
  { keys: ['kokosmelk'], protein: 2, kcal: 190, carbs: 3, fat: 19 },
  { keys: ['melis', 'vaniljesukker', 'sukker'], protein: 0, kcal: 400, carbs: 99, fat: 0 },
  { keys: ['olivenolje', 'rapsolje', 'solsikkeolje', 'sesamolje'], protein: 0, kcal: 884, carbs: 0, fat: 100 },
  { keys: ['klementin', 'appelsin', 'eple', 'banan'], protein: 0.9, kcal: 48, carbs: 11, fat: 0.2 },
];

function lookupServerIngredientMacros(name: string): {
  protein: number;
  kcal: number;
  carbs: number;
  fat: number;
  isProteinCore: boolean;
} {
  const lower = (name || '').toLowerCase();
  for (const row of SERVER_INGREDIENT_MACROS) {
    if (row.keys.some((k) => lower.includes(k))) {
      return {
        protein: row.protein,
        kcal: row.kcal,
        carbs: row.carbs,
        fat: row.fat,
        isProteinCore: Boolean(row.isProteinCore),
      };
    }
  }
  const isLiquidOrSweet = /drikk|melk|saus|olje|eddik|sukker|melis|vann/i.test(lower);
  const isFallbackProtein =
    !isLiquidOrSweet && /tofu|tempeh|soya|linser|bønner|kikerter|seitan|farse/i.test(lower);
  return {
    protein: isFallbackProtein ? 18 : 2,
    kcal: isFallbackProtein ? 170 : 35,
    carbs: 7,
    fat: 0.5,
    isProteinCore: isFallbackProtein,
  };
}

function computeRealMacrosServer(ingredients: IngredientPayload[], servings: number): {
  proteinGramsPerPerson: number;
  kcalPerPerson: number;
  carbsGramsPerPerson: number;
  fatGramsPerPerson: number;
  plantCount: number;
  hasProteinCore: boolean;
} {
  const effectiveServings = Math.max(1, servings || 2);
  let totalP = 0;
  let totalK = 0;
  let totalC = 0;
  let totalF = 0;
  let hasProteinCore = false;
  const plantNames = new Set<string>();

  for (const ing of ingredients) {
    const grams = Math.max(0, Number(ing.amountGrams) || 0);
    const ratio = grams / 100;
    const nut = lookupServerIngredientMacros(ing.name || '');
    if (nut.isProteinCore) hasProteinCore = true;
    totalP += nut.protein * ratio;
    totalK += nut.kcal * ratio;
    totalC += nut.carbs * ratio;
    totalF += nut.fat * ratio;

    const lowerName = (ing.name || '').toLowerCase();
    if (!/sukker|melis|olje|salt|vann/.test(lowerName)) {
      const cleanName = lowerName.split('(')[0].trim();
      if (cleanName) plantNames.add(cleanName);
    }
  }

  return {
    proteinGramsPerPerson: Math.round(totalP / effectiveServings),
    kcalPerPerson: Math.round(totalK / effectiveServings),
    carbsGramsPerPerson: Math.round(totalC / effectiveServings),
    fatGramsPerPerson: Math.round(totalF / effectiveServings),
    plantCount: plantNames.size,
    hasProteinCore,
  };
}

const SWEET_DISH_WORDS = ['risgrøt', 'grøtris', 'melis', 'vaniljesukker', 'kake', 'dessert', 'smoothie', 'vafler', 'pannekake'];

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

function jsonResponse(
  body: unknown,
  status = 200,
  corsHeaders: Record<string, string> = {}
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders,
      'Content-Type': 'application/json',
    },
  });
}

async function verifyAuthenticatedUserEmail(req: Request): Promise<string | null> {
  const supabaseUrl = (Deno.env.get('SUPABASE_URL') || '').trim().replace(/\/$/, '');
  const envAnonKey = (Deno.env.get('SUPABASE_ANON_KEY') || '').trim();
  const headerApiKey = (req.headers.get('apikey') || '').trim();
  const authHeader = (req.headers.get('authorization') || '').trim();

  // Forsøk 1: Supabase Auth JWT via /auth/v1/user
  if (authHeader.toLowerCase().startsWith('bearer ')) {
    const token = authHeader.slice(7).trim();
    const isAnonToken =
      !token ||
      (envAnonKey && token === envAnonKey) ||
      (headerApiKey && token === headerApiKey);

    if (!isAnonToken && token.split('.').length === 3 && supabaseUrl) {
      try {
        const userRes = await fetch(`${supabaseUrl}/auth/v1/user`, {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${token}`,
            apikey: envAnonKey || headerApiKey,
          },
        });
        if (userRes.ok) {
          const userData = await userRes.json();
          if (userData?.email) {
            return String(userData.email).trim().toLowerCase();
          }
        }
      } catch (err) {
        console.error('[generate-mealplan] Feil ved verifisering av Supabase JWT:', err);
      }
    }
  }

  // Forsøk 2: Google ID-token verifisering via tokeninfo (trygg overgangsfase)
  const googleIdToken = (req.headers.get('x-google-id-token') || '').trim();
  if (googleIdToken && googleIdToken.split('.').length === 3) {
    try {
      const expectedAud = (Deno.env.get('GOOGLE_CLIENT_ID') || DEFAULT_GOOGLE_CLIENT_ID).trim();
      const tokenInfoRes = await fetch(
        `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(googleIdToken)}`
      );
      if (tokenInfoRes.ok) {
        const info = await tokenInfoRes.json();
        const emailVerified = info?.email_verified === 'true' || info?.email_verified === true;
        if (emailVerified && info?.aud === expectedAud && info?.email) {
          return String(info.email).trim().toLowerCase();
        }
      }
    } catch (err) {
      console.error('[generate-mealplan] Feil ved Google tokeninfo-verifisering:', err);
    }
  }

  return null;
}

async function checkAndRecordRateLimit(
  verifiedEmail: string
): Promise<{ allowed: boolean; message?: string }> {
  const now = Date.now();
  const oneMinuteAgo = now - 60_000;
  const oneHourAgo = now - 3_600_000;

  // 1. In-memory sliding window per verifiedEmail
  const existingTimestamps = (inMemoryRateLimitMap.get(verifiedEmail) || []).filter(
    (ts) => ts > oneHourAgo
  );

  const callsLastMinute = existingTimestamps.filter((ts) => ts > oneMinuteAgo).length;
  if (callsLastMinute >= RATE_LIMIT_PER_MINUTE) {
    inMemoryRateLimitMap.set(verifiedEmail, existingTimestamps);
    return {
      allowed: false,
      message: `For mange forespørsler på kort tid (maks ${RATE_LIMIT_PER_MINUTE} kall per minutt). Vent et øyeblikk og prøv igjen.`,
    };
  }

  if (existingTimestamps.length >= RATE_LIMIT_PER_HOUR) {
    inMemoryRateLimitMap.set(verifiedEmail, existingTimestamps);
    return {
      allowed: false,
      message: `Timegrensen er nådd (maks ${RATE_LIMIT_PER_HOUR} KI-genereringer per time). Prøv igjen senere.`,
    };
  }

  // 2. Persistent DB-sjekk i public.ai_usage_log (hvis SERVICE_ROLE_KEY er konfigurert)
  const supabaseUrl = (Deno.env.get('SUPABASE_URL') || '').trim().replace(/\/$/, '');
  const serviceRoleKey = (Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '').trim();

  if (supabaseUrl && serviceRoleKey) {
    try {
      const since24hIso = new Date(now - 24 * 3_600_000).toISOString();
      const dbHeaders = {
        apikey: serviceRoleKey,
        Authorization: `Bearer ${serviceRoleKey}`,
        Accept: 'application/json',
      };

      const checkRes = await fetch(
        `${supabaseUrl}/rest/v1/ai_usage_log?user_email=eq.${encodeURIComponent(verifiedEmail)}&created_at=gte.${encodeURIComponent(since24hIso)}&select=created_at`,
        { method: 'GET', headers: dbHeaders }
      );

      if (checkRes.ok) {
        const rows = await checkRes.json();
        if (Array.isArray(rows)) {
          if (rows.length >= RATE_LIMIT_PER_24H) {
            return {
              allowed: false,
              message: `Dagsgrensen er nådd (maks ${RATE_LIMIT_PER_24H} KI-genereringer per 24 timer).`,
            };
          }
          const dbLastHour = rows.filter(
            (r: { created_at?: string }) =>
              r?.created_at && new Date(r.created_at).getTime() > oneHourAgo
          ).length;
          if (dbLastHour >= RATE_LIMIT_PER_HOUR) {
            return {
              allowed: false,
              message: `Timegrensen er nådd (maks ${RATE_LIMIT_PER_HOUR} KI-genereringer per time).`,
            };
          }
        }
      }
    } catch {
      // Ignorer dersom tabellen ikke er opprettet ennå
    }
  }

  // Registrer kallet i in-memory og DB før Gemini kalles
  existingTimestamps.push(now);
  inMemoryRateLimitMap.set(verifiedEmail, existingTimestamps);

  if (supabaseUrl && serviceRoleKey) {
    fetch(`${supabaseUrl}/rest/v1/ai_usage_log`, {
      method: 'POST',
      headers: {
        apikey: serviceRoleKey,
        Authorization: `Bearer ${serviceRoleKey}`,
        'Content-Type': 'application/json',
        Prefer: 'return=minimal',
      },
      body: JSON.stringify({ user_email: verifiedEmail }),
    }).catch(() => {});
  }

  return { allowed: true };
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

function validateAndSanitizeDay(
  day: MealDayPayload,
  fallbackDayNumber: number,
  fallbackDayName: string,
  servings: number,
  minProtein: number
): {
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

  const dishLower = `${day.title || ''} ${sanitizedIngredients.map((i) => i.name).join(' ')}`.toLowerCase();
  const sweetWord = SWEET_DISH_WORDS.find((w) => dishLower.includes(w));
  if (sweetWord) {
    violations.push(`${label}: Grøt/dessert-rett ("${sweetWord}") er ikke en gyldig salt middag.`);
  }

  const realMacros = computeRealMacrosServer(sanitizedIngredients, servings);
  const minAllowedProtein = Math.max(28, minProtein - 10);
  if (!realMacros.hasProteinCore) {
    violations.push(`${label}: Mangler ekte vegansk hovedproteinkilde (tofu, tempeh, linser, bønner, kikerter, soya).`);
  } else if (realMacros.proteinGramsPerPerson < minAllowedProtein) {
    violations.push(
      `${label}: Reelt utregnet protein er bare ${realMacros.proteinGramsPerPerson}g/pers (krever minst ${minAllowedProtein}g/pers ut fra faktiske gram).`
    );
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
      proteinGramsPerPerson: realMacros.proteinGramsPerPerson,
      kcalPerPerson: realMacros.kcalPerPerson,
      carbsGramsPerPerson: realMacros.carbsGramsPerPerson,
      fatGramsPerPerson: realMacros.fatGramsPerPerson,
      plantCount: Math.max(
        realMacros.plantCount,
        Math.min(sanitizedIngredients.length, Math.round(Number(day.macros?.plantCount) || Math.max(6, realMacros.plantCount)))
      ),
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
  const origin = req.headers.get('origin');
  const corsHeaders = buildCorsHeaders(origin);

  if (origin && !isOriginAllowed(origin)) {
    return jsonResponse({ error: 'Opprinnelse ikke tillatt (CORS)' }, 403, corsHeaders);
  }

  if (req.method === 'OPTIONS') {
    return new Response('ok', { status: 200, headers: corsHeaders });
  }

  if (req.method !== 'POST') {
    return jsonResponse({ error: 'Kun POST-forespørsler er støttet' }, 405, corsHeaders);
  }

  const verifiedEmail = await verifyAuthenticatedUserEmail(req);
  if (!verifiedEmail) {
    return jsonResponse(
      { error: 'Du må være innlogget med Google for å bruke KI-kokken.' },
      401,
      corsHeaders
    );
  }

  const geminiApiKey = Deno.env.get('GEMINI_API_KEY');
  if (!geminiApiKey) {
    return jsonResponse(
      { error: 'GEMINI_API_KEY mangler i Supabase Edge Function Secrets' },
      500,
      corsHeaders
    );
  }

  try {
    const rawBody = await req.text();
    if (rawBody.length > MAX_BODY_BYTES) {
      return jsonResponse(
        { error: 'Forespørselen overskrider maksimal størrelse (64 KB).' },
        413,
        corsHeaders
      );
    }

    let body: Record<string, unknown>;
    try {
      body = rawBody ? JSON.parse(rawBody) : {};
    } catch {
      return jsonResponse({ error: 'Ugyldig JSON i forespørselen.' }, 400, corsHeaders);
    }

    const rateCheck = await checkAndRecordRateLimit(verifiedEmail);
    if (!rateCheck.allowed) {
      return jsonResponse(
        { error: rateCheck.message || 'For mange forespørsler. Prøv igjen senere.' },
        429,
        corsHeaders
      );
    }

    const mode: 'WEEKLY_PLAN' | 'SINGLE_DAY' =
      body?.mode === 'SINGLE_DAY' ? 'SINGLE_DAY' : 'WEEKLY_PLAN';

    const rawInventory = Array.isArray(body?.inventory) ? body.inventory.slice(0, 80) : [];
    const inventory = rawInventory.map((item: { inStock?: boolean; name?: unknown }) => ({
      inStock: Boolean(item?.inStock),
      name: sanitizeText(item?.name, 60),
    }));

    const rawOffers = Array.isArray(body?.offers) ? body.offers.slice(0, 60) : [];
    const offers = rawOffers.map(
      (o: {
        isVeganSafe?: boolean;
        productName?: unknown;
        chain?: unknown;
        offerPrice?: unknown;
        discountAmountNok?: unknown;
        unitDescription?: unknown;
      }) => ({
        isVeganSafe: o?.isVeganSafe !== false,
        productName: sanitizeText(o?.productName, 80),
        chain: sanitizeText(o?.chain, 24),
        offerPrice: Number(o?.offerPrice) || 0,
        discountAmountNok: Number(o?.discountAmountNok) || 0,
        unitDescription: sanitizeText(o?.unitDescription, 40),
      })
    );

    const macroTargets = (body?.macroTargets as Record<string, unknown>) || {};
    const rawChefModes = (body?.chefModes as Record<string, unknown>) || {};
    const chefModes = {
      ...rawChefModes,
      customNotes: sanitizeText(rawChefModes?.customNotes, 250),
    };
    const dayNumber = Number(body?.dayNumber) || 1;
    const dayName = sanitizeText(body?.dayName, 20) || DAY_NAMES[(dayNumber - 1) % 5] || 'Mandag';
    const excludeTitles: string[] = Array.isArray(body?.excludeTitles)
      ? body.excludeTitles.slice(0, 15).map((t) => sanitizeText(t, 100)).filter(Boolean)
      : [];
    const customPrompt = sanitizeText(body?.customPrompt, 250);

    const servings = Math.max(1, Number(macroTargets.servings) || 2);
    const minProtein = Number(macroTargets.minProteinGrams) || 42;
    const maxProtein = Number(macroTargets.maxProteinGrams) || 52;
    const maxKcal = Number(macroTargets.maxKcal) || 780;
    const targetCarbDry = Number(macroTargets.targetCarbDryWeightGrams) || 80;
    const minPlantCount = Math.max(6, Number(macroTargets.minPlantCount) || 6);

    const inStockItems = inventory
      .filter((item) => item.inStock && item.name)
      .map((item) => item.name);

    const safeOffers = offers
      .filter((o) => o.isVeganSafe && o.productName && isDinnerSuitableOffer(o.productName))
      .slice(0, 60)
      .map(
        (o) =>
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
3. MAKROMÅL PER PERSON (ETTERREGNES AV SERVEREN):
   - KUN SALTE, NÆRINGSRIKE MIDDAGER: Lag aldri grøt (risgrøt/havregrøt), dessert, bakst, kake, melis, sukker eller vaniljesukker.
   - Ekte proteinkjerne PÅKREVD: Hver middag MÅ ha minst 1–2 kraftige veganske hovedproteinkilder i rause mengder for totalt ${servings} porsjoner (f.eks. 350–450g fast tofu, 220–300g tempeh, 120–160g tørre soya chunks/mince, 160–220g tørre linser, eller tofu + edamamebønner/kikerter + næringsgjær).
   - Protein: mellom ${minProtein}g og ${maxProtein}g protein per person (uten proteinpulver!). Serveren regner ut protein direkte fra "amountGrams" i ingredienslisten og AVVISER retter der matematikken ikke går opp.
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

    async function callGeminiOnce(promptText: string) {
      const geminiRes = await fetch(geminiUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [
            {
              role: 'user',
              parts: [{ text: promptText }],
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
        console.error(`[generate-mealplan] Gemini API-feil (${geminiRes.status}):`, errText.slice(0, 500));
        return { errorResponse: jsonResponse({ error: 'KI-kokken kunne ikke svare akkurat nå. Prøv igjen om litt.' }, 502, corsHeaders) };
      }

      const geminiJson = await geminiRes.json();
      const rawText = geminiJson?.candidates?.[0]?.content?.parts?.[0]?.text;
      if (!rawText) {
        return { errorResponse: jsonResponse({ error: 'Tomt svar fra Gemini 2.5 Flash' }, 502, corsHeaders) };
      }

      return { parsed: JSON.parse(rawText) };
    }

    const firstAttempt = await callGeminiOnce(systemPrompt);
    if (firstAttempt.errorResponse) return firstAttempt.errorResponse;
    let parsed = firstAttempt.parsed;

    if (mode === 'SINGLE_DAY') {
      const validateSingle = (p: any) => {
        const rawDay: MealDayPayload = p?.day || p;
        return validateAndSanitizeDay(rawDay, dayNumber, dayName, servings, minProtein);
      };

      let check = validateSingle(parsed);
      if ((!check.valid || !check.sanitized) && check.violations.length > 0) {
        console.warn('[generate-mealplan] Første SINGLE_DAY-forsøk avvist, prøver 1 gang til:', check.violations);
        const retryPrompt = `${systemPrompt}\n\nVIKTIG KORREKSJON — FORRIGE FORSLAG BLE AVVIST FORDI:\n- ${check.violations.join('\n- ')}\nLag en ny salt vegansk middag med ekte proteinkilde og rikelig med gram slik at protein per person faktisk overstiger ${minProtein}g.`;
        const secondAttempt = await callGeminiOnce(retryPrompt);
        if (!secondAttempt.errorResponse) {
          check = validateSingle(secondAttempt.parsed);
        }
      }

      if (!check.valid || !check.sanitized) {
        return jsonResponse(
          {
            error: 'Oppskriften oppfylte ikke allergi- eller proteinkravet',
            violations: check.violations,
          },
          422,
          corsHeaders
        );
      }

      if (chefModes?.quickMealsOnly && (check.sanitized.prepTimeMinutes || 25) > 20) {
        check.sanitized.prepTimeMinutes = 20;
      }

      return jsonResponse(
        {
          mode: 'SINGLE_DAY',
          day: check.sanitized,
        },
        200,
        corsHeaders
      );
    }

    // WEEKLY_PLAN (med 1 automatisk retry hvis en dag avvises)
    const validateWeek = (p: any) => {
      const rawDays: MealDayPayload[] = Array.isArray(p?.days) ? p.days : [];
      const sanitizedDays: MealDayPayload[] = [];
      const allViolations: string[] = [];

      for (let i = 0; i < rawDays.length; i++) {
        const fallbackNum = (i % 5) + 1;
        const fallbackName = DAY_NAMES[fallbackNum - 1];
        const check = validateAndSanitizeDay(rawDays[i], fallbackNum, fallbackName, servings, minProtein);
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
      return { sanitizedDays, allViolations };
    };

    let weekResult = validateWeek(parsed);
    if (weekResult.sanitizedDays.length < 5 && weekResult.allViolations.length > 0) {
      console.warn('[generate-mealplan] Første WEEKLY_PLAN-forsøk avvist, prøver 1 gang til:', weekResult.allViolations);
      const retryPrompt = `${systemPrompt}\n\nVIKTIG KORREKSJON — FORRIGE UKEPLAN BLE AVVIST FORDI:\n- ${weekResult.allViolations.join('\n- ')}\nGenerer 5 salte veganske middager med ekte proteinkilder i store nok mengder til at hver rett faktisk har ${minProtein}-${maxProtein}g utregnet protein per person.`;
      const secondAttempt = await callGeminiOnce(retryPrompt);
      if (!secondAttempt.errorResponse) {
        weekResult = validateWeek(secondAttempt.parsed);
      }
    }

    if (weekResult.sanitizedDays.length < 5) {
      return jsonResponse(
        {
          error: 'En eller flere retter fra KI-kokken oppfylte ikke allergi- eller proteinkravet',
          violations: weekResult.allViolations,
        },
        422,
        corsHeaders
      );
    }

    return jsonResponse(
      {
        mode: 'WEEKLY_PLAN',
        servingsPerMeal: servings,
        days: weekResult.sanitizedDays.slice(0, 5),
      },
      200,
      corsHeaders
    );
  } catch (err) {
    console.error('[generate-mealplan] Intern feil:', err);
    return jsonResponse({ error: 'Intern feil i KI-kokken. Prøv igjen senere.' }, 500, corsHeaders);
  }
});
