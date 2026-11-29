import type {
  InventoryItem,
  NormalizedOffer,
  ShoppingListItem,
  StoreChain
} from '../../types/contracts';

/**
 * Kjente synonymer og søketermer for vanlige oppskriftsingredienser i matplanen.
 * Strengt begrenset til ekte råvareidentiteter (ingen merkenavn eller vage paraplyord).
 */
const INGREDIENT_SYNONYMS: Record<string, string[]> = {
  tofu: ['tofu', 'fast tofu', 'silketofu'],
  'fast tofu': ['tofu', 'fast tofu', 'silketofu'],
  'myk tofu': ['silketofu', 'myk tofu', 'silken tofu'],
  edamame: ['edamame', 'edamamebønner', 'soyabønner'],
  edamamebønner: ['edamame', 'edamamebønner', 'soyabønner'],
  'svarte bønner': ['svarte bønner', 'sorte bønner'],
  kidneybønner: ['kidneybønner'],
  'hvite bønner': ['hvite bønner', 'cannellinibønner', 'store hvite bønner'],
  'røde linser': ['røde linser'],
  'røde linser (tørre)': ['røde linser'],
  'grønne linser': ['grønne linser'],
  'grønne linser (tørre)': ['grønne linser'],
  kikerter: ['kikerter'],
  kikertfusilli: ['kikertpasta', 'kikertfusilli', 'linsepasta', 'bønnepasta'],
  kikertpasta: ['kikertpasta', 'kikertfusilli', 'linsepasta', 'bønnepasta'],
  'glutenrik ris': ['sushiris', 'klebrig ris', 'jasminris'],
  jasminris: ['jasminris'],
  basmatiris: ['basmatiris'],
  fullkornsris: ['fullkornsris', 'brun ris'],
  ris: ['jasminris', 'basmatiris', 'fullkornsris', 'sushiris'],
  brokkoli: ['brokkoli'],
  vårløk: ['vårløk'],
  rødløk: ['rødløk'],
  'gul løk': ['gul løk', 'kepaløk'],
  potet: ['potet', 'poteter', 'mandelpotet', 'mandelpoteter', 'småpoteter', 'perlepotet', 'morenepotet', 'nypoteter'],
  poteter: ['potet', 'poteter', 'mandelpotet', 'mandelpoteter', 'småpoteter', 'perlepotet', 'morenepotet', 'nypoteter'],
  søtpotet: ['søtpotet', 'søtpoteter'],
  kimchi: ['kimchi'],
  gochujang: ['gochujang', 'koreansk chilipasta'],
  soyasaus: ['soyasaus', 'tamari'],
  'soyasaus / tamari': ['soyasaus', 'tamari'],
  sesamolje: ['sesamolje'],
  riseddik: ['riseddik'],
  hvitløk: ['hvitløk'],
  ingefær: ['ingefær'],
  'hvitløk & ingefær': ['hvitløk', 'ingefær'],
  'soya chunks': ['soya chunks', 'soyagranulat', 'soya mince', 'soyabiter'],
  'trs soya mince': ['soya chunks', 'soya mince', 'soyagranulat'],
  spinat: ['babyspinat', 'spinat'],
  tomater: ['tomat', 'tomater', 'cherrytomat', 'plommetomat', 'småtomat', 'klasetomat', 'bifftomat'],
  'hakkede tomater': ['hakkede tomater', 'flådde tomater', 'knuste tomater', 'passata'],
  kokosmelk: ['kokosmelk'],
  solsikkekjerner: ['solsikkekjerner'],
  pasta: ['fullkornspasta', 'fiberpasta', 'pasta', 'penne', 'fusilli', 'spaghetti'],
  tahini: ['tahini', 'sesampasta'],
  tempeh: ['tempeh'],
  gulrot: ['gulrot', 'gulrøtter'],
  gulrøtter: ['gulrot', 'gulrøtter'],
  miso: ['miso', 'hvit miso', 'misopasta'],
  'miso paste': ['miso', 'hvit miso', 'misopasta'],
  cashew: ['cashewnøtter', 'cashew'],
  cashewnøtter: ['cashewnøtter', 'cashew'],
  quinoa: ['quinoa'],
  avokado: ['avokado', 'avocado'],
  mango: ['mango'],
  paprika: ['paprika', 'spisspaprika', 'snackpaprika'],
  'paprika rød': ['paprika', 'rød paprika', 'spisspaprika', 'snackpaprika'],
  epler: ['epler', 'eple'],
  klementiner: ['klementiner'],
  pærer: ['pærer', 'pære'],
  næringsgjær: ['næringsgjær', 'nooch'],
  sesamfrø: ['sesamfrø']
};

/**
 * Produktkategorier som aldri skal matche en råvare/grønnsak/belgvekst/ris/tofu,
 * med mindre ingrediensen selv eksplisitt ber om det ordet.
 */
const NEGATIVE_GUARD_TERMS = [
  'kaffe',
  'filtermalt',
  'kokmalt',
  'potetgull',
  'superchips',
  'sørlandschips',
  'chips',
  'snacks',
  'popcorn',
  'melis',
  'sukker',
  'vaniljesukker',
  'bakepulver',
  'marsipan',
  'pepperkake',
  'sjokolade',
  'kokesjokolade',
  'glasur',
  'vaniljestang',
  'grøtris',
  'risgrøt',
  'brus',
  'julebrus',
  'battery',
  'energidrikk',
  'alkoholfritt øl',
  'øl',
  'gløgg',
  'te',
  'kornbrød',
  'surdeigsbrød',
  'grovbrød',
  'speltbrød',
  'solsikkebrød',
  'bondebrød',
  'flatbrød',
  'rundstykker',
  'familiebriks',
  'brød'
];

const GENERIC_UMBRELLA_KEYWORDS = new Set([
  'bønner',
  'linser',
  'ris',
  'pasta',
  'fusilli',
  'soya',
  'belgvekster',
  'belgfrukter',
  'tomater',
  'løk'
]);

function buildWordBoundaryRegex(term: string): RegExp {
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^a-zæøå0-9-])${escaped}($|[^a-zæøå0-9-])`, 'i');
}

function cleanIngredientName(ingredientName: string): string {
  return ingredientName
    .split('(')[0]
    .replace(/[^\p{L}\p{N}\s\/\-&]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function getOfferPrimaryName(productName: string): string {
  return productName
    .split(/\s+(?:med\s+|m\/|m\s+|smak\s+av\s+)/i)[0]
    .trim()
    .toLowerCase();
}

function buildIngredientSearchKeywords(
  ingredientName: string,
  customSearchKeywords: string[] = []
): { cleanName: string; keywords: string[] } {
  const cleanName = cleanIngredientName(ingredientName);
  if (cleanName.length < 2) {
    return { cleanName, keywords: [] };
  }

  // Splitt sammensatte ingredienser (f.eks. "Soyasaus / Tamari", "Hvitløk & Ingefær")
  const splitParts = cleanName
    .split(/[\/&,]| og /)
    .map((k) => k.trim())
    .filter((k) => k.length >= 2);

  const matchedSynonyms: string[] = [];
  const hasExactSynonymEntry = Object.prototype.hasOwnProperty.call(INGREDIENT_SYNONYMS, cleanName);

  if (hasExactSynonymEntry) {
    matchedSynonyms.push(...INGREDIENT_SYNONYMS[cleanName]);
  }

  // Sjekk synonymer per splittet del (f.eks. "hvitløk" og "ingefær") eller eksakt helords-treff
  for (const part of splitParts) {
    if (Object.prototype.hasOwnProperty.call(INGREDIENT_SYNONYMS, part)) {
      matchedSynonyms.push(...INGREDIENT_SYNONYMS[part]);
    }
  }

  if (!hasExactSynonymEntry) {
    const wordsInCleanName = cleanName.split(/\s+/);
    for (const [key, synonyms] of Object.entries(INGREDIENT_SYNONYMS)) {
      if (cleanName.includes('søtpotet') && key.includes('potet') && !key.includes('søtpotet')) {
        continue;
      }
      const keyWords = key.split(/\s+/);
      const isWordMatch = keyWords.every((kw) => wordsInCleanName.includes(kw));
      if (isWordMatch) {
        matchedSynonyms.push(...synonyms);
      }
    }
  }

  // Filtrer bort vage paraplyord fra customSearchKeywords når ingrediensen er mer spesifikk
  const filteredCustom = customSearchKeywords
    .map((k) => k.trim().toLowerCase())
    .filter((k) => {
      if (k.length < 2) return false;
      if (k === cleanName) return true;
      return !GENERIC_UMBRELLA_KEYWORDS.has(k);
    });

  // Ikke behold udelelig sammensatt navn hvis det har flere deler, eller behold for eksakt tag-treff
  const keywords = Array.from(
    new Set([cleanName, ...splitParts, ...matchedSynonyms, ...filteredCustom])
  ).filter((k) => k.length >= 2);

  return { cleanName, keywords };
}

function isBlockedByNegativeGuard(
  cleanName: string,
  customSearchKeywords: string[],
  offerNameLower: string,
  offerTagsLower: string[]
): boolean {
  const ingredientText = `${cleanName} ${customSearchKeywords.join(' ')}`.toLowerCase();

  for (const guardTerm of NEGATIVE_GUARD_TERMS) {
    const guardRegex = buildWordBoundaryRegex(guardTerm);
    const offerHasGuard =
      guardRegex.test(offerNameLower) || offerTagsLower.includes(guardTerm);

    if (offerHasGuard && !guardRegex.test(ingredientText)) {
      return true;
    }
  }

  return false;
}

/**
 * Beregner en streng match-score (0..100) mellom en ingrediens (med ev. ekstra `searchKeywords`)
 * og et `NormalizedOffer` med ordgrense-matching og negative ekskluderingsvakter.
 */
export function scoreOfferMatchForIngredient(
  ingredientName: string,
  offer: NormalizedOffer,
  customSearchKeywords: string[] = []
): number {
  const { cleanName, keywords } = buildIngredientSearchKeywords(
    ingredientName,
    customSearchKeywords
  );
  if (keywords.length === 0) return 0;

  const offerNameLower = offer.productName.toLowerCase();
  const offerPrimaryName = getOfferPrimaryName(offer.productName);
  const offerTagsLower = offer.normalizedTags.map((t) => t.toLowerCase().trim());

  if (isBlockedByNegativeGuard(cleanName, customSearchKeywords, offerNameLower, offerTagsLower)) {
    return 0;
  }

  let bestScore = 0;

  if (offerTagsLower.includes(cleanName)) {
    bestScore = Math.max(bestScore, 100);
  }

  for (const kw of keywords) {
    if (offerTagsLower.includes(kw)) {
      bestScore = Math.max(bestScore, kw === cleanName ? 100 : 95);
    }

    const wordRegex = buildWordBoundaryRegex(kw);
    if (wordRegex.test(offerPrimaryName)) {
      bestScore = Math.max(bestScore, kw === cleanName ? 100 : 90);
    }
  }

  return bestScore;
}

/**
 * Tar imot en `ShoppingListItem[]` og matcher hver vare mot `NormalizedOffer[]`
 * basert på `normalizedTags` og valgfri `InventoryItem[]` (`searchKeywords`).
 */
export function matchOffersToShoppingList(
  shoppingList: ShoppingListItem[],
  offers: NormalizedOffer[],
  inventoryItems: InventoryItem[] = [],
  minScoreThreshold: number = 65
): ShoppingListItem[] {
  const safeOffers = offers.filter((o) => o.isVeganSafe);

  return shoppingList.map((item) => {
    const matchingInventory = inventoryItems.find(
      (inv) =>
        inv.name.toLowerCase() === item.ingredientName.toLowerCase() ||
        inv.searchKeywords.some((k) => k.toLowerCase() === item.ingredientName.toLowerCase())
    );

    const searchKeywords = matchingInventory?.searchKeywords ?? [];

    const scoredMatches = safeOffers
      .map((offer) => ({
        offer,
        score: scoreOfferMatchForIngredient(item.ingredientName, offer, searchKeywords)
      }))
      .filter((entry) => entry.score >= minScoreThreshold)
      .sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        const savingA = a.offer.discountAmountNok ?? 0;
        const savingB = b.offer.discountAmountNok ?? 0;
        if (savingB !== savingA) return savingB - savingA;
        return a.offer.offerPrice - b.offer.offerPrice;
      });

    return {
      ...item,
      matchedOffers: scoredMatches.map((m) => m.offer)
    };
  });
}

/**
 * Grupperer tilbud per kjede (`StoreChain`) for rask oppslag i rute-optimalisering.
 */
export function groupOffersByChain(
  offers: NormalizedOffer[]
): Record<StoreChain, NormalizedOffer[]> {
  const grouped: Record<StoreChain, NormalizedOffer[]> = {
    REMA_1000: [],
    KIWI: [],
    MENY: [],
    COOP_EXTRA: [],
    SPAR: [],
    JOKER: [],
    ODA: []
  };

  for (const offer of offers) {
    if (offer.isVeganSafe && grouped[offer.chain]) {
      grouped[offer.chain].push(offer);
    }
  }

  return grouped;
}

/**
 * Finner de beste matchende tilbudene for et oppgitt ingrediensnavn (f.eks. "Fast tofu", "Edamamebønner", "Brokkoli", "Kimchi").
 *
 * - Tar hensyn til parenteser og mengdebeskrivelser (f.eks. "(198g (99g per pers))")
 * - Bruker strenge synonymer, ordgrense-matching og negative ekskluderingsvakter
 * - Returnerer unike tilbud sortert etter treffscore og lavest pris / høyest rabatt
 * - 100% browser-sikker (ingen Node-avhengigheter, perfekt for direkte bruk i React-komponenter)
 */
export function findMatchingOffersForIngredientName(
  ingredientName: string,
  offers: NormalizedOffer[] = [],
  limit: number = 3
): NormalizedOffer[] {
  if (!ingredientName || !offers || offers.length === 0) return [];

  const safeOffers = offers.filter((o) => o.isVeganSafe);
  const scoredOffers: Array<{ offer: NormalizedOffer; score: number }> = [];

  for (const offer of safeOffers) {
    const score = scoreOfferMatchForIngredient(ingredientName, offer);
    if (score >= 75) {
      scoredOffers.push({ offer, score });
    }
  }

  scoredOffers.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    const savingA = a.offer.discountAmountNok ?? 0;
    const savingB = b.offer.discountAmountNok ?? 0;
    if (savingB !== savingA) return savingB - savingA;
    return a.offer.offerPrice - b.offer.offerPrice;
  });

  // Dedupliser: Maks 1 tilbud per butikkjede for å gi brukeren mangfold (f.eks. KIWI vs EXTRA)
  const seenChains = new Set<string>();
  const result: NormalizedOffer[] = [];

  for (const entry of scoredOffers) {
    if (!seenChains.has(entry.offer.chain)) {
      seenChains.add(entry.offer.chain);
      result.push(entry.offer);
      if (result.length >= limit) break;
    }
  }

  return result;
}

/**
 * Hjelper som returnerer kort visningsnavn for en butikkjede (f.eks. "KIWI", "EXTRA", "REMA").
 */
export function getStoreChainShortName(chain: StoreChain): string {
  switch (chain) {
    case 'KIWI':
      return 'KIWI';
    case 'COOP_EXTRA':
      return 'EXTRA';
    case 'REMA_1000':
      return 'REMA';
    case 'MENY':
      return 'MENY';
    case 'SPAR':
      return 'SPAR';
    case 'JOKER':
      return 'JOKER';
    case 'ODA':
      return 'ODA';
    default:
      return chain;
  }
}

/**
 * Hjelper som returnerer farger og styling for butikkjede-badger i Tailwind CSS.
 */
export function getStoreChainBadgeStyle(chain: StoreChain): {
  bg: string;
  text: string;
  border: string;
  badgeClass: string;
  label: string;
} {
  const shortName = getStoreChainShortName(chain);

  switch (chain) {
    case 'KIWI':
      return {
        bg: 'bg-[#EAF2EC]',
        text: 'text-[#2F523A]',
        border: 'border-[#C9DEC9]',
        badgeClass: 'bg-[#EAF2EC] text-[#2F523A] border-[#C9DEC9] hover:bg-[#DDEADF]',
        label: shortName
      };
    case 'COOP_EXTRA':
      return {
        bg: 'bg-[#FBF0EC]',
        text: 'text-[#8F3F29]',
        border: 'border-[#ECCBC0]',
        badgeClass: 'bg-[#FBF0EC] text-[#8F3F29] border-[#ECCBC0] hover:bg-[#F6E2DA]',
        label: shortName
      };
    case 'REMA_1000':
      return {
        bg: 'bg-[#EDF2F7]',
        text: 'text-[#2B4C6F]',
        border: 'border-[#CBD8E6]',
        badgeClass: 'bg-[#EDF2F7] text-[#2B4C6F] border-[#CBD8E6] hover:bg-[#DFEAF3]',
        label: shortName
      };
    case 'MENY':
      return {
        bg: 'bg-[#F9EDF0]',
        text: 'text-[#7D3547]',
        border: 'border-[#E7C6CE]',
        badgeClass: 'bg-[#F9EDF0] text-[#7D3547] border-[#E7C6CE] hover:bg-[#F3DEE3]',
        label: shortName
      };
    case 'SPAR':
      return {
        bg: 'bg-[#FBEFEE]',
        text: 'text-[#8A3333]',
        border: 'border-[#E8C5C5]',
        badgeClass: 'bg-[#FBEFEE] text-[#8A3333] border-[#E8C5C5] hover:bg-[#F5E0DF]',
        label: shortName
      };
    case 'JOKER':
      return {
        bg: 'bg-[#EAF4F6]',
        text: 'text-[#295A66]',
        border: 'border-[#C5DFE5]',
        badgeClass: 'bg-[#EAF4F6] text-[#295A66] border-[#C5DFE5] hover:bg-[#DCECEF]',
        label: shortName
      };
    case 'ODA':
      return {
        bg: 'bg-[#FAF3E6]',
        text: 'text-[#7A5622]',
        border: 'border-[#E8D6B5]',
        badgeClass: 'bg-[#FAF3E6] text-[#7A5622] border-[#E8D6B5] hover:bg-[#F4E8D2]',
        label: shortName
      };
    default:
      return {
        bg: 'bg-[#F2EDE4]',
        text: 'text-[#5C544B]',
        border: 'border-[#E6DFD3]',
        badgeClass: 'bg-[#F2EDE4] text-[#5C544B] border-[#E6DFD3]',
        label: shortName
      };
  }
}

