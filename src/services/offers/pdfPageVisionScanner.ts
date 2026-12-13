import fs from 'node:fs';
import path from 'node:path';
import type {
  FlyerPageAsset,
  FlyerPageScanResult,
  NormalizedOffer,
  OfferScanStatusMeta,
  OfferSource,
  StoreChain,
  WeeklyOffersDataset
} from '../../types/contracts';
import {
  categorizeOffer,
  checkVeganAndPeanutSafety,
  computeDiscountMetrics,
  extractNormalizedTags
} from './categorizer';
import { getCurrentWeekDateRange } from './mattilbudParser';

/**
 * Standard antall kundeavis-sider som sendes samlet i hvert Gemini Vision-kall.
 * Kan overstyres med miljøvariabelen GEMINI_SCAN_BATCH_SIZE (begrenset til 1..10).
 */
export const DEFAULT_GEMINI_BATCH_SIZE = 6;

const GEMINI_OFFERS_OFFER_ITEM_SCHEMA = {
  type: 'object',
  properties: {
    productName: { type: 'string' },
    offerPrice: { type: 'number' },
    regularPrice: { type: 'number' },
    unitDescription: { type: 'string' },
    unitPrice: { type: 'number' },
    detectedTags: {
      type: 'array',
      items: { type: 'string' }
    },
    detectedIngredientsOrAllergens: {
      type: 'array',
      items: { type: 'string' }
    }
  },
  required: ['productName', 'offerPrice']
};

/**
 * System-instruks for Gemini Vision Multimodal analyse av én kundeavis-side
 */
export const GEMINI_FLYER_PAGE_SYSTEM_PROMPT = `
Du er en spesialisert norsk dagligvare-OCR og Vision-assistent for vegansk og peanøttfritt kosthold.
Du analyserer et bilde av én enkelt side fra en norsk kundeavis (Rema 1000, Kiwi, Meny, Coop Extra, Spar, Joker eller Oda).

Oppgave:
1. Les og identifiser ALLE matvarer og tilbud som er trykket på denne spesifikke kundeavis-siden.
2. For hvert produkt: les nøyaktig produktnavn, tilbudspris i NOK, ordinær førpris (hvis oppgitt), enhetsbeskrivelse (f.eks. "400g", "1 stk", "pr kg"), og oppgitte ingredienser/allergener.
3. Vær EKSTREMT oppmerksom på allergener og ingredienser:
   - Noter eksplisitt om varen inneholder peanøtt (eller derivater som satay, arachis, peanøttolje).
   - Noter eksplisitt om varen inneholder animalske ingredienser (kjøtt, kylling, svin, storfekjøtt, fisk, skalldyr, gelatin, melk, egg, ost, smør).
4. Returner utelukkende et gyldig JSON-objekt som følger det angitte skjemaet.
`.trim();

/**
 * System-instruks for Gemini Vision Multimodal batch-analyse av flere kundeavis-sider samtidig
 */
export const GEMINI_FLYER_BATCH_SYSTEM_PROMPT = `
Du er en spesialisert norsk dagligvare-OCR og Vision-assistent for vegansk og peanøttfritt kosthold.
Du får servert flere sider fra én norsk kundeavis i samme forespørsel, hver tydelig merket med sidetall ("=== SIDE X av Y ===").

Oppgave:
1. Analyser ALLE vedlagte sider nøye, side for side, uten å hoppe over noen side eller blande varer mellom sidene.
2. Returner ett objekt i "pages"-listen for HVER vedlagte side med nøyaktig riktig "pageNumber".
3. Hvis en side ikke har mattilbud (f.eks. forside uten pris eller ren non-food/tekst), returner den med "offers": [].
4. For hvert tilbud: les nøyaktig produktnavn, tilbudspris i NOK (tall), ordinær førpris (hvis oppgitt), enhetsbeskrivelse (f.eks. "400g", "1 stk", "pr kg"), og oppgitte ingredienser/allergener.
5. Vær EKSTREMT oppmerksom på allergener og animalske ingredienser i "detectedIngredientsOrAllergens":
   - Noter eksplisitt hvis varen inneholder peanøtt (peanøtt, peanut, satay, arachis).
   - Noter eksplisitt hvis varen inneholder animalske ingredienser (kjøtt, kylling, svin, storfe, lam, fisk, skalldyr, gelatin, melk, egg, ost, smør, fløte, rømme, yoghurt, honning).
6. Finn aldri opp varer som ikke står trykket i bildene. Returner kun gyldig JSON etter skjemaet.
`.trim();

/**
 * JSON Schema for strukturert Gemini Vision uttrekk per kundeavis-side
 */
export const GEMINI_PAGE_RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    pageNumber: { type: 'integer' },
    flyerId: { type: 'string' },
    offers: {
      type: 'array',
      items: GEMINI_OFFERS_OFFER_ITEM_SCHEMA
    }
  },
  required: ['offers']
};

/**
 * JSON Schema for strukturert Gemini Vision batch-uttrekk over flere kundeavis-sider
 */
export const GEMINI_BATCH_RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    pages: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          pageNumber: { type: 'integer' },
          offers: {
            type: 'array',
            items: GEMINI_OFFERS_OFFER_ITEM_SCHEMA
          }
        },
        required: ['pageNumber', 'offers']
      }
    }
  },
  required: ['pages']
};

/**
 * Rå kandidatvare som vises på en spesifikk side
 */
export interface RawPageItemCandidate {
  rawId: string;
  productName: string;
  offerPrice: number;
  regularPrice?: number;
  unitDescription?: string;
  unitPrice?: number;
  tags?: string[];
  allergens?: string[];
  imageUrl?: string;
}

/**
 * Konverterer Mattilbud/Tjek-slugs til StoreChain enum
 */
export function mapSlugToStoreChain(slug: string): StoreChain {
  switch (slug.toLowerCase()) {
    case 'kiwi':
      return 'KIWI';
    case 'rema-1000':
    case 'rema':
      return 'REMA_1000';
    case 'extra':
    case 'coop-extra':
      return 'COOP_EXTRA';
    case 'meny':
      return 'MENY';
    case 'spar':
    case 'eurospar':
      return 'SPAR';
    case 'joker':
      return 'JOKER';
    case 'oda':
      return 'ODA';
    default:
      return 'KIWI';
  }
}

/**
 * Konverterer StoreChain enum til undermappenavn for kundeaviser
 */
export function mapStoreChainToFolder(chain: StoreChain): string {
  switch (chain) {
    case 'KIWI':
      return 'kiwi';
    case 'REMA_1000':
      return 'rema-1000';
    case 'COOP_EXTRA':
      return 'extra';
    case 'MENY':
      return 'meny';
    case 'SPAR':
      return 'spar';
    case 'JOKER':
      return 'joker';
    case 'ODA':
      return 'oda';
    default:
      return (chain as string).toLowerCase().replace(/_/g, '-');
  }
}

/**
 * Struktur for den menneskeredigerbare offers.json per butikkmappe
 */
export interface EditableStoreOffersFile {
  chain: StoreChain;
  weekKey: string;
  updatedAt?: string;
  description?: string;
  pages: Array<{
    pageNumber: number;
    imageFile?: string;
    items: RawPageItemCandidate[];
  }>;
}

// In-memory cache for parsed offers.json
const storeOffersCache = new Map<string, EditableStoreOffersFile>();

/**
 * Tømmer cachet offers.json fra minnet (f.eks. ved ny skanning eller re-kjøring)
 */
export function clearStoreOffersCache(): void {
  storeOffersCache.clear();
}

/**
 * Leser metadata om aktiv uke fra data/flyers/latest-week.json hvis den finnes,
 * med fall-back til inneværende ISO-uke fra kalenderen.
 */
export function resolveActiveWeekMetadata(referenceDate: Date = new Date()): {
  weekKey: string;
  year: number;
  weekNumber: number;
  validFrom: string;
  validUntil: string;
} {
  const fallback = getCurrentWeekDateRange(referenceDate);
  const fallbackWeekKey = `${fallback.year}-W${String(fallback.weekNumber).padStart(2, '0')}`;
  const pointerPath = path.resolve(process.cwd(), 'data/flyers/latest-week.json');

  if (fs.existsSync(pointerPath)) {
    try {
      const pointer = JSON.parse(fs.readFileSync(pointerPath, 'utf-8'));
      const weekKey =
        typeof pointer?.weekKey === 'string' && /^\d{4}-W\d{2}$/.test(pointer.weekKey)
          ? pointer.weekKey
          : fallbackWeekKey;
      const year = typeof pointer?.year === 'number' ? pointer.year : fallback.year;
      const weekNumber = typeof pointer?.weekNumber === 'number' ? pointer.weekNumber : fallback.weekNumber;
      const validFrom = typeof pointer?.validFrom === 'string' ? pointer.validFrom : fallback.validFrom;
      const validUntil = typeof pointer?.validUntil === 'string' ? pointer.validUntil : fallback.validUntil;

      return { weekKey, year, weekNumber, validFrom, validUntil };
    } catch {
      // ignore
    }
  }

  return {
    weekKey: fallbackWeekKey,
    year: fallback.year,
    weekNumber: fallback.weekNumber,
    validFrom: fallback.validFrom,
    validUntil: fallback.validUntil
  };
}

/**
 * Utleder aktiv uke-nøkkel (f.eks. 2026-W50) dynamisk fra lokal filsti eller latest-week.json.
 */
export function resolveActiveWeekKey(localFilePath?: string): string {
  if (localFilePath) {
    const match = localFilePath.match(/(\d{4}-W\d{2})/);
    if (match) {
      return match[1];
    }
  }

  return resolveActiveWeekMetadata().weekKey;
}

/**
 * Finner filbanen til offers.json for en gitt kjede eller lokal filbane
 */
export function resolveStoreOffersJsonPath(chain: StoreChain, localFilePath?: string): string | null {
  if (localFilePath) {
    const dir = path.dirname(localFilePath);
    const candidate = path.join(dir, 'offers.json');
    if (fs.existsSync(candidate)) return candidate;
  }

  const folder = mapStoreChainToFolder(chain);

  // 1. Sjekk latest-week.json peker
  const pointerPath = path.resolve(process.cwd(), 'data/flyers/latest-week.json');
  if (fs.existsSync(pointerPath)) {
    try {
      const pointer = JSON.parse(fs.readFileSync(pointerPath, 'utf-8'));
      const weekDir = pointer.weekDir || path.join('data/flyers', pointer.weekKey);
      const candidate = path.resolve(process.cwd(), weekDir, folder, 'offers.json');
      if (fs.existsSync(candidate)) return candidate;
    } catch {
      // ignore
    }
  }

  // 2. Sjekk direkte i data/flyers/<folder>/offers.json
  const fallback = path.resolve(process.cwd(), 'data/flyers', folder, 'offers.json');
  if (fs.existsSync(fallback)) return fallback;

  return null;
}

/**
 * Leser tilbudskandidater direkte fra butikkens egne offers.json hvis den eksisterer.
 * Returnerer null hvis siden ikke er skannet ennå.
 */
export function loadOffersFromStoreJson(page: FlyerPageAsset): RawPageItemCandidate[] | null {
  const filePath = resolveStoreOffersJsonPath(page.chain, page.localFilePath);
  if (!filePath || !fs.existsSync(filePath)) return null;

  try {
    let data = storeOffersCache.get(filePath);
    if (!data) {
      const raw = fs.readFileSync(filePath, 'utf-8');
      data = JSON.parse(raw) as EditableStoreOffersFile;
      storeOffersCache.set(filePath, data);
    }

    if (data && Array.isArray(data.pages)) {
      const pageEntry = data.pages.find((p) => p.pageNumber === page.pageNumber);
      if (pageEntry && Array.isArray(pageEntry.items)) {
        return pageEntry.items;
      }
      // Siden er ikke registrert i offers.json ennå – returner null slik at Gemini Vision skanner denne siden.
      return null;
    }
  } catch (err) {
    console.warn(`[FlyerScanner] Kunne ikke lese ${filePath}:`, err);
  }

  return null;
}

/**
 * Lagrer eller oppdaterer tilbud i butikkens offers.json (både i data/ og public/data/)
 * når AI Vision skanner en ny side eller brukeren oppdaterer tilbudene.
 */
export function saveOffersToStoreJson(
  chain: StoreChain,
  pageNumber: number,
  items: RawPageItemCandidate[],
  options?: { localFilePath?: string; imageFileName?: string; weekKey?: string }
): void {
  try {
    let filePath = resolveStoreOffersJsonPath(chain, options?.localFilePath);
    const folder = mapStoreChainToFolder(chain);

    if (!filePath) {
      const pointerPath = path.resolve(process.cwd(), 'data/flyers/latest-week.json');
      const activeMeta = resolveActiveWeekMetadata();
      let weekDir = path.join('data/flyers', activeMeta.weekKey);
      let weekKey = options?.weekKey || activeMeta.weekKey;

      if (fs.existsSync(pointerPath)) {
        try {
          const pointer = JSON.parse(fs.readFileSync(pointerPath, 'utf-8'));
          weekDir = pointer.weekDir || path.join('data/flyers', pointer.weekKey);
          weekKey = pointer.weekKey || weekKey;
        } catch {
          // ignore
        }
      }

      const targetDir = path.resolve(process.cwd(), weekDir, folder);
      if (!fs.existsSync(targetDir)) {
        fs.mkdirSync(targetDir, { recursive: true });
      }
      filePath = path.join(targetDir, 'offers.json');
      options = { ...options, weekKey };
    }

    let fileData: EditableStoreOffersFile;
    if (fs.existsSync(filePath)) {
      try {
        fileData = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
      } catch {
        fileData = {
          chain,
          weekKey: options?.weekKey || resolveActiveWeekKey(options?.localFilePath),
          description: 'Redigerbare tilbudsfunn fra ukens kundeavis. Legg til, fjern eller endre varer her.',
          pages: []
        };
      }
    } else {
      fileData = {
        chain,
        weekKey: options?.weekKey || resolveActiveWeekKey(options?.localFilePath),
        description: 'Redigerbare tilbudsfunn fra ukens kundeavis. Legg til, fjern eller endre varer her.',
        pages: []
      };
    }

    fileData.updatedAt = new Date().toISOString();

    const existingPageIndex = fileData.pages.findIndex((p) => p.pageNumber === pageNumber);
    const pageObj = {
      pageNumber,
      imageFile: options?.imageFileName || path.basename(options?.localFilePath || `page-${pageNumber}.webp`),
      items
    };

    if (existingPageIndex >= 0) {
      fileData.pages[existingPageIndex] = pageObj;
    } else {
      fileData.pages.push(pageObj);
      fileData.pages.sort((a, b) => a.pageNumber - b.pageNumber);
    }

    fs.writeFileSync(filePath, JSON.stringify(fileData, null, 2) + '\n', 'utf-8');
    storeOffersCache.set(filePath, fileData);

    // Speil også til public/data/ hvis data/flyers finnes i stien
    if (filePath.includes('/data/flyers/')) {
      const publicPath = filePath.replace('/data/flyers/', '/public/data/flyers/');
      const publicDir = path.dirname(publicPath);
      if (!fs.existsSync(publicDir)) {
        fs.mkdirSync(publicDir, { recursive: true });
      }
      fs.writeFileSync(publicPath, JSON.stringify(fileData, null, 2) + '\n', 'utf-8');
    }
  } catch (err) {
    console.warn(`[FlyerScanner] Feil under lagring av offers.json for ${chain}:`, err);
  }
}

/**
 * Leser fysisk nedlastede kundeavis-sider (WebP) fra data/flyers/<ÅR>-W<UKE>/<kjede>/
 * (eller data/flyers/<kjede>/) og konverterer dem til `FlyerPageAsset[]` med Base64 Data URI
 * for multimodal AI Vision-prosessering.
 */
export function loadDownloadedFlyerPages(baseDir = path.resolve(process.cwd(), 'data/flyers')): FlyerPageAsset[] {
  const assets: FlyerPageAsset[] = [];
  if (!fs.existsSync(baseDir)) return assets;

  // Sjekk om latest-week.json peker til en spesifikk ukeskatalog
  let targetDir = baseDir;
  const pointerPath = path.join(baseDir, 'latest-week.json');
  if (fs.existsSync(pointerPath)) {
    try {
      const pointer = JSON.parse(fs.readFileSync(pointerPath, 'utf-8'));
      const candidateDir = path.resolve(process.cwd(), pointer.weekDir || path.join('data/flyers', pointer.weekKey));
      if (fs.existsSync(candidateDir)) {
        targetDir = candidateDir;
      }
    } catch (err) {
      console.warn('[FlyerScanner] Kunne ikke lese latest-week.json:', err);
    }
  }

  const chainFolders = fs
    .readdirSync(targetDir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name);

  for (const folder of chainFolders) {
    const chainDir = path.join(targetDir, folder);
    const manifestPath = path.join(chainDir, 'manifest.json');
    if (!fs.existsSync(manifestPath)) continue;

    let manifest: {
      slug?: string;
      publicationId?: string;
      totalPagesInFlyer?: number;
      validFrom?: string;
      validUntil?: string;
      downloadedFiles?: Array<{
        type: string;
        pageNumber: number;
        fileName: string;
        localPath?: string;
      }>;
    };

    try {
      manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
    } catch {
      continue;
    }

    const chainEnum = mapSlugToStoreChain(manifest.slug || folder);
    const fallbackRange = resolveActiveWeekMetadata();
    const validFrom = manifest.validFrom || fallbackRange.validFrom;
    const validUntil = manifest.validUntil || fallbackRange.validUntil;
    const totalPages = manifest.totalPagesInFlyer || manifest.downloadedFiles?.length || 4;

    for (const file of manifest.downloadedFiles || []) {
      if (file.type !== 'PAGE_IMAGE') continue;
      const filePath = file.localPath && fs.existsSync(file.localPath)
        ? file.localPath
        : path.join(chainDir, file.fileName);

      if (!fs.existsSync(filePath)) continue;

      try {
        const buffer = fs.readFileSync(filePath);
        const base64 = buffer.toString('base64');
        const dataUri = `data:image/webp;base64,${base64}`;

        assets.push({
          chain: chainEnum,
          flyerId: manifest.publicationId || `${folder}-flyer`,
          pageNumber: file.pageNumber,
          totalPages,
          imageUrlOrBase64: dataUri,
          localFilePath: filePath,
          mimeType: 'image/webp',
          validFrom,
          validUntil
        });
      } catch (err) {
        console.warn(`Kunne ikke lese bilde fra ${filePath}:`, err);
      }
    }
  }

  return assets;
}

/**
 * Henter fysisk nedlastede kundeavis-sider for gitte kjeder.
 * Returnerer KUN faktiske nedlastede sider fra disk — aldri gamle eller syntetiske maler.
 */
export async function downloadMattilbudFlyerPages(
  chains: StoreChain[] = ['KIWI', 'REMA_1000', 'MENY', 'COOP_EXTRA', 'SPAR', 'JOKER'],
  _referenceDate: Date = new Date()
): Promise<FlyerPageAsset[]> {
  const downloadedAssets = loadDownloadedFlyerPages();
  const matchedAssets = downloadedAssets.filter((a) => chains.includes(a.chain));

  const foundChains = new Set(matchedAssets.map((a) => a.chain));
  const missingChains = chains.filter((c) => !foundChains.has(c) && c !== 'ODA');

  if (matchedAssets.length === 0) {
    console.warn(
      '[FlyerScanner] ⚠️ Fant ingen nedlastede kundeavis-sider på disk. Kjør `node scripts/download-flyers.mjs` først.'
    );
    return [];
  }

  if (missingChains.length > 0) {
    console.warn(
      `[FlyerScanner] ⚠️ Mangler nedlastede kundeavis-sider for: ${missingChains.join(', ')}. Hopper over uten fallback.`
    );
  }

  return matchedAssets;
}

/**
 * Hjelper for å rense og normalisere en rå vare-kandidat til `NormalizedOffer`
 */
function normalizeCandidate(
  cand: RawPageItemCandidate,
  chain: StoreChain,
  source: OfferSource,
  validFrom: string,
  validUntil: string,
  pageContext?: { pageNumber?: number; flyerImageUrl?: string }
): { offer?: NormalizedOffer; isSafe: boolean; reason?: string } {
  const safety = checkVeganAndPeanutSafety(cand.productName, '', cand.allergens ?? []);
  if (!safety.isVeganSafe) {
    return { isSafe: false, reason: safety.rejectionReason };
  }

  const category = categorizeOffer(cand.productName, cand.tags);
  const normalizedTags = extractNormalizedTags(cand.productName, cand.tags);
  const { discountAmountNok, discountPercent } = computeDiscountMetrics(cand.offerPrice, cand.regularPrice);

  const flyerImageUrl = pageContext?.flyerImageUrl;
  const imageUrl = cand.imageUrl || flyerImageUrl;

  const offer: NormalizedOffer = {
    id: `${chain.toLowerCase()}-${cand.rawId}`,
    productName: cand.productName,
    normalizedTags,
    chain,
    category,
    offerPrice: cand.offerPrice,
    regularPrice: cand.regularPrice,
    discountAmountNok,
    discountPercent,
    unitDescription: cand.unitDescription,
    unitPrice: cand.unitPrice,
    validFrom,
    validUntil,
    source,
    imageUrl,
    flyerImageUrl,
    pageNumber: pageContext?.pageNumber,
    isVeganSafe: true
  };

  return { isSafe: true, offer };
}

export type GeminiBatchStatus = 'OK' | 'RATE_LIMITED' | 'QUOTA_EXHAUSTED' | 'ERROR';

export interface GeminiBatchScanOutcome {
  status: GeminiBatchStatus;
  pages: Map<number, RawPageItemCandidate[]>;
}

function getEffectiveBatchSize(override?: number): number {
  const envRaw = process.env.GEMINI_SCAN_BATCH_SIZE ? parseInt(process.env.GEMINI_SCAN_BATCH_SIZE, 10) : NaN;
  const raw = typeof override === 'number' && !Number.isNaN(override)
    ? override
    : !Number.isNaN(envRaw)
    ? envRaw
    : DEFAULT_GEMINI_BATCH_SIZE;
  return Math.max(1, Math.min(10, raw));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isDailyQuotaExhaustedText(errorText: string): boolean {
  if (/PerDay|GenerateRequestsPerDay|limit:\s*0/i.test(errorText)) {
    return true;
  }
  return /RESOURCE_EXHAUSTED/i.test(errorText) && /day/i.test(errorText);
}

/**
 * Sender en hel batch av kundeavis-sider (standard 6 sider fra samme kjede) i ett enkelt
 * Gemini Vision-kall, lagrer hver skannede side til offers.json, og håndterer 429/kvoter ryddig.
 */
export async function scanFlyerBatchWithGemini(
  batchPages: FlyerPageAsset[],
  apiKey: string,
  options?: {
    weekKey?: string;
    skipInitialDelay?: boolean;
  }
): Promise<GeminiBatchScanOutcome> {
  if (batchPages.length === 0) {
    return { status: 'OK', pages: new Map() };
  }

  const chain = batchPages[0].chain;
  const pageListLabel = batchPages.map((p) => p.pageNumber).join(', ');
  const weekKey = options?.weekKey || resolveActiveWeekKey(batchPages[0].localFilePath);

  const parts: Array<{ text?: string; inline_data?: { mime_type: string; data: string } }> = [];
  for (const page of batchPages) {
    parts.push({
      text: `=== SIDE ${page.pageNumber} av ${page.totalPages} (${page.chain}) ===`
    });
    const isBase64 = page.imageUrlOrBase64.startsWith('data:') || !page.imageUrlOrBase64.startsWith('http');
    if (isBase64) {
      parts.push({
        inline_data: {
          mime_type: page.mimeType,
          data: page.imageUrlOrBase64.replace(/^data:image\/\w+;base64,/, '')
        }
      });
    } else {
      parts.push({
        text: `Kundeavis-bilde URL: ${page.imageUrlOrBase64}`
      });
    }
  }

  parts.push({
    text: `Ekstraher alle tilbud fra ${chain} for følgende eksakte sidetall: [${pageListLabel}]. Returner ett objekt i "pages" per sidetall (med tom offers-liste hvis en side ikke har mattilbud).`
  });

  const requestBody = {
    contents: [
      {
        role: 'user',
        parts
      }
    ],
    systemInstruction: {
      parts: [{ text: GEMINI_FLYER_BATCH_SYSTEM_PROMPT }]
    },
    generationConfig: {
      responseMimeType: 'application/json',
      responseSchema: GEMINI_BATCH_RESPONSE_SCHEMA,
      temperature: 0.1,
      maxOutputTokens: 16384
    }
  };

  const maxRateRetries = 2;
  let rateAttempt = 0;
  let errorAttempt = 0;

  while (true) {
    if (rateAttempt === 0 && errorAttempt === 0) {
      if (!options?.skipInitialDelay) {
        await sleep(5000);
      }
    }

    try {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${apiKey}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(requestBody)
        }
      );

      if (res.status === 429) {
        const errorText = await res.text().catch(() => '');
        if (isDailyQuotaExhaustedText(errorText)) {
          console.warn(
            `[Gemini Vision] ⛔ Dagskvote oppbrukt (429 RESOURCE_EXHAUSTED) ved batch ${chain} side [${pageListLabel}]. Stopper umiddelbart uten nye retries.`
          );
          return { status: 'QUOTA_EXHAUSTED', pages: new Map() };
        }

        rateAttempt++;
        if (rateAttempt <= maxRateRetries) {
          const retryAfterHeader = res.headers.get('retry-after');
          const parsedRetrySec = retryAfterHeader ? parseInt(retryAfterHeader, 10) : NaN;
          const waitMs = !Number.isNaN(parsedRetrySec)
            ? Math.max(15000, Math.min(60000, parsedRetrySec * 1000))
            : rateAttempt === 1
            ? 25000
            : 45000;
          console.warn(
            `[Gemini Vision] ⚠️ 429 Rate limit for ${chain} side [${pageListLabel}]. Venter ${Math.round(waitMs / 1000)}s før forsøk ${rateAttempt + 1}/${maxRateRetries + 1}...`
          );
          await sleep(waitMs);
          continue;
        }

        console.warn(
          `[Gemini Vision] ⚠️ 429 Rate limit vedvarer for ${chain} side [${pageListLabel}] etter ${maxRateRetries} retries.`
        );
        return { status: 'RATE_LIMITED', pages: new Map() };
      }

      if (!res.ok) {
        const errBody = await res.text().catch(() => '');
        if (res.status >= 500 && errorAttempt < 1) {
          errorAttempt++;
          console.warn(
            `[Gemini Vision] Midlertidig serverfeil ${res.status} for ${chain} side [${pageListLabel}], prøver igjen om 5s...`
          );
          await sleep(5000);
          continue;
        }
        console.warn(
          `[Gemini Vision] HTTP ${res.status} for ${chain} side [${pageListLabel}]: ${errBody.slice(0, 200)}`
        );
        return { status: 'ERROR', pages: new Map() };
      }

      const json = await res.json();
      const rawText = json?.candidates?.[0]?.content?.parts?.[0]?.text;
      if (!rawText) {
        if (errorAttempt < 1) {
          errorAttempt++;
          await sleep(5000);
          continue;
        }
        console.warn(`[Gemini Vision] Tomt JSON-svar for ${chain} side [${pageListLabel}].`);
        return { status: 'ERROR', pages: new Map() };
      }

      const parsed = JSON.parse(rawText) as {
        pages?: Array<{
          pageNumber: number;
          offers: Array<{
            productName: string;
            offerPrice: number;
            regularPrice?: number;
            unitDescription?: string;
            unitPrice?: number;
            detectedTags?: string[];
            detectedIngredientsOrAllergens?: string[];
          }>;
        }>;
      };

      if (!Array.isArray(parsed?.pages)) {
        if (errorAttempt < 1) {
          errorAttempt++;
          await sleep(5000);
          continue;
        }
        console.warn(`[Gemini Vision] Ugyldig batch-format for ${chain} side [${pageListLabel}].`);
        return { status: 'ERROR', pages: new Map() };
      }

      const rawMap = new Map<number, RawPageItemCandidate[]>();
      for (const p of parsed.pages) {
        if (typeof p?.pageNumber === 'number' && Array.isArray(p.offers)) {
          rawMap.set(
            p.pageNumber,
            p.offers.map((item, idx) => ({
              rawId: `gemini-p${p.pageNumber}-${idx + 1}`,
              productName: item.productName,
              offerPrice: item.offerPrice,
              regularPrice: item.regularPrice,
              unitDescription: item.unitDescription,
              unitPrice: item.unitPrice,
              tags: item.detectedTags,
              allergens: item.detectedIngredientsOrAllergens
            }))
          );
        }
      }

      const savedPages = new Map<number, RawPageItemCandidate[]>();
      for (const page of batchPages) {
        const candidates = rawMap.get(page.pageNumber) ?? [];
        saveOffersToStoreJson(page.chain, page.pageNumber, candidates, {
          localFilePath: page.localFilePath,
          weekKey
        });
        savedPages.set(page.pageNumber, candidates);
      }

      return { status: 'OK', pages: savedPages };
    } catch (err) {
      if (errorAttempt < 1) {
        errorAttempt++;
        console.warn(
          `[Gemini Vision] Nettverk/parse-feil for ${chain} side [${pageListLabel}], prøver igjen om 5s:`,
          err
        );
        await sleep(5000);
        continue;
      }
      console.warn(`[Gemini Vision] Feil ved batch ${chain} side [${pageListLabel}]:`, err);
      return { status: 'ERROR', pages: new Map() };
    }
  }
}

/**
 * Skanner én enkelt kundeavis-side (leser fra offers.json først, og bruker Gemini batch-kall ved behov).
 * Bruker aldri gamle maler hvis siden ikke er skannet.
 */
export async function scanSingleFlyerPageWithVision(
  page: FlyerPageAsset,
  options?: {
    apiKey?: string;
    forceDeterministic?: boolean;
    forceGeminiScan?: boolean;
    forceRescan?: boolean;
  }
): Promise<FlyerPageScanResult> {
  const apiKey = options?.apiKey || process.env.GEMINI_API_KEY;
  const isDeterministic = options?.forceDeterministic || !apiKey;
  const shouldForceRescan = !!(options?.forceRescan || options?.forceGeminiScan);

  const diskCandidates = loadOffersFromStoreJson(page);
  const alreadyInOffersJson = diskCandidates !== null;

  let rawCandidates: RawPageItemCandidate[] = diskCandidates ?? [];
  let wasScanned = alreadyInOffersJson;

  if (!isDeterministic && apiKey && page.imageUrlOrBase64 && (!alreadyInOffersJson || shouldForceRescan)) {
    const batchOutcome = await scanFlyerBatchWithGemini([page], apiKey, {
      skipInitialDelay: true
    });
    if (batchOutcome.status === 'OK') {
      rawCandidates = batchOutcome.pages.get(page.pageNumber) ?? [];
      wasScanned = true;
    } else if (!alreadyInOffersJson) {
      rawCandidates = [];
      wasScanned = false;
    }
  }

  return buildPageScanResult(page, rawCandidates, wasScanned, Boolean(apiKey));
}

function buildPageScanResult(
  page: FlyerPageAsset,
  rawCandidates: RawPageItemCandidate[],
  wasScanned: boolean,
  hasApiKey: boolean
): FlyerPageScanResult {
  const acceptedOffers: NormalizedOffer[] = [];
  let rejectedCount = 0;

  const folder = mapStoreChainToFolder(page.chain);
  const weekKey = resolveActiveWeekKey(page.localFilePath);
  const imageFileName = page.localFilePath
    ? path.basename(page.localFilePath)
    : `${folder}_${weekKey}_page-${page.pageNumber}.webp`;
  const flyerImageUrl = `/data/flyers/${weekKey}/${folder}/${imageFileName}`;

  for (const cand of rawCandidates) {
    const result = normalizeCandidate(
      cand,
      page.chain,
      hasApiKey ? 'MATTILBUD_OCR' : 'MATTILBUD_SCRAPER',
      page.validFrom,
      page.validUntil,
      {
        pageNumber: page.pageNumber,
        flyerImageUrl
      }
    );

    if (result.isSafe && result.offer) {
      acceptedOffers.push(result.offer);
    } else {
      rejectedCount++;
    }
  }

  return {
    chain: page.chain,
    flyerId: page.flyerId,
    pageNumber: page.pageNumber,
    rawDetectedCount: rawCandidates.length,
    rejectedAllergenOrNonVeganCount: rejectedCount,
    acceptedOffers,
    scannedAt: new Date().toISOString(),
    wasScanned
  };
}

/**
 * Går gjennom kundeavis-sidene:
 * 1. Bruker ferdig skannede/kuraterte sider i `offers.json` (0 Gemini-kall).
 * 2. Sender uskannede sider i multi-side batcher (standard 6 sider per Gemini-kall) per kjede.
 * 3. Stopper ryddig ved utløpt dagskvote eller gjentatt 429-kvotefeil uten å henge, og returnerer
 *    nøyaktige dekningstall i `scanMeta`.
 */
export async function scanFlyerPagesWithAiVision(
  pages: FlyerPageAsset[],
  options?: {
    apiKey?: string;
    forceDeterministic?: boolean;
    forceGeminiScan?: boolean;
    forceRescan?: boolean;
    bypassCache?: boolean;
    batchSize?: number;
    onPageProgress?: (result: FlyerPageScanResult, index: number, total: number) => void;
  }
): Promise<{
  pageResults: FlyerPageScanResult[];
  dataset: WeeklyOffersDataset;
  totalRawDetected: number;
  totalRejected: number;
  scannedPagesCount: number;
  unscannedPagesCount: number;
  geminiBatchCallsMade: number;
  stoppedDueToQuota: boolean;
}> {
  if (options?.bypassCache) {
    clearStoreOffersCache();
  }

  const apiKey = options?.apiKey || process.env.GEMINI_API_KEY;
  const isDeterministic = options?.forceDeterministic || !apiKey;
  const shouldForceRescan = !!(options?.forceRescan || options?.forceGeminiScan);
  const batchSize = getEffectiveBatchSize(options?.batchSize);
  const activeWeekMeta = resolveActiveWeekMetadata();

  // Hold styr på rå funn og skannestatus per side-nøkkel (chain:pageNumber)
  const resolvedPageData = new Map<
    string,
    { rawCandidates: RawPageItemCandidate[]; wasScanned: boolean }
  >();
  const unscannedByChain = new Map<StoreChain, FlyerPageAsset[]>();

  for (const page of pages) {
    const key = `${page.chain}:${page.pageNumber}`;
    const diskCandidates = loadOffersFromStoreJson(page);
    if (diskCandidates !== null && !shouldForceRescan) {
      resolvedPageData.set(key, { rawCandidates: diskCandidates, wasScanned: true });
    } else {
      resolvedPageData.set(key, { rawCandidates: [], wasScanned: false });
      const list = unscannedByChain.get(page.chain) ?? [];
      list.push(page);
      unscannedByChain.set(page.chain, list);
    }
  }

  let geminiBatchCallsMade = 0;
  let consecutiveQuotaErrors = 0;
  let stoppedDueToQuota = false;

  if (!isDeterministic && apiKey && unscannedByChain.size > 0) {
    const batches: FlyerPageAsset[][] = [];
    for (const chainPages of unscannedByChain.values()) {
      const sorted = [...chainPages].sort((a, b) => a.pageNumber - b.pageNumber);
      for (let i = 0; i < sorted.length; i += batchSize) {
        batches.push(sorted.slice(i, i + batchSize));
      }
    }

    console.log(
      `[Gemini Vision] Skanner ${batches.reduce((acc, b) => acc + b.length, 0)} uskannede sider i ${batches.length} batch-kall (inntil ${batchSize} sider per kall)...`
    );

    for (let bIdx = 0; bIdx < batches.length; bIdx++) {
      const batch = batches[bIdx];
      geminiBatchCallsMade++;

      const outcome = await scanFlyerBatchWithGemini(batch, apiKey, {
        weekKey: activeWeekMeta.weekKey,
        skipInitialDelay: geminiBatchCallsMade === 1
      });

      if (outcome.status === 'OK') {
        consecutiveQuotaErrors = 0;
        for (const page of batch) {
          const key = `${page.chain}:${page.pageNumber}`;
          resolvedPageData.set(key, {
            rawCandidates: outcome.pages.get(page.pageNumber) ?? [],
            wasScanned: true
          });
        }
      } else if (outcome.status === 'QUOTA_EXHAUSTED') {
        stoppedDueToQuota = true;
        console.warn(
          `[Gemini Vision] ⛔ Dagskvote oppbrukt etter ${geminiBatchCallsMade} batch-kall. Stopper ryddig og beholder ferdigskannede sider.`
        );
        break;
      } else if (outcome.status === 'RATE_LIMITED') {
        consecutiveQuotaErrors++;
        if (consecutiveQuotaErrors >= 2) {
          stoppedDueToQuota = true;
          console.warn(
            `[Gemini Vision] ⛔ Gjentatt 429-kvotefeil (${consecutiveQuotaErrors} på rad etter ${geminiBatchCallsMade} batch-kall) — stopper ryddig.`
          );
          break;
        }
      } else {
        // Enkeltstående nettverks-/parse-feil på én batch nullstiller 429-teller og lar neste batch kjøre
        consecutiveQuotaErrors = 0;
      }
    }
  } else if (unscannedByChain.size > 0 && isDeterministic) {
    const missingTotal = Array.from(unscannedByChain.values()).reduce((sum, arr) => sum + arr.length, 0);
    console.warn(
      `[FlyerScanner] ⚠️ ${missingTotal} sider mangler i offers.json og GEMINI_API_KEY er ikke aktiv — markeres som uskannet.`
    );
  }

  const pageResults: FlyerPageScanResult[] = [];
  const mergedOffersMap = new Map<string, NormalizedOffer>();
  let totalRawDetected = 0;
  let totalRejected = 0;
  let scannedPagesCount = 0;

  for (let i = 0; i < pages.length; i++) {
    const page = pages[i];
    const key = `${page.chain}:${page.pageNumber}`;
    const resolved = resolvedPageData.get(key) ?? { rawCandidates: [], wasScanned: false };
    const scanResult = buildPageScanResult(
      page,
      resolved.rawCandidates,
      resolved.wasScanned,
      Boolean(apiKey)
    );

    pageResults.push(scanResult);
    totalRawDetected += scanResult.rawDetectedCount;
    totalRejected += scanResult.rejectedAllergenOrNonVeganCount;
    if (scanResult.wasScanned) {
      scannedPagesCount++;
    }

    for (const offer of scanResult.acceptedOffers) {
      const dedupeKey = `${offer.chain}:${offer.productName.toLowerCase().trim()}`;
      if (!mergedOffersMap.has(dedupeKey)) {
        mergedOffersMap.set(dedupeKey, offer);
      }
    }

    if (options?.onPageProgress) {
      options.onPageProgress(scanResult, i + 1, pages.length);
    }
  }

  const totalFlyerPages = pages.length;
  const unscannedPagesCount = totalFlyerPages - scannedPagesCount;
  const allOffers = Array.from(mergedOffersMap.values());
  const nowIso = new Date().toISOString();

  const scanMeta: OfferScanStatusMeta = {
    weekKey: activeWeekMeta.weekKey,
    validFrom: activeWeekMeta.validFrom,
    validUntil: activeWeekMeta.validUntil,
    lastScannedAt: nowIso,
    totalFlyerPages,
    scannedPagesCount,
    unscannedPagesCount,
    geminiBatchCallsMade,
    stoppedDueToQuota,
    isComplete: totalFlyerPages > 0 && unscannedPagesCount === 0 && !stoppedDueToQuota,
    rejectedUnsafeItems: totalRejected
  };

  const dataset: WeeklyOffersDataset = {
    fetchedAt: nowIso,
    weekNumber: activeWeekMeta.weekNumber,
    year: activeWeekMeta.year,
    weekKey: activeWeekMeta.weekKey,
    validFrom: activeWeekMeta.validFrom,
    validUntil: activeWeekMeta.validUntil,
    totalOffers: allOffers.length,
    scanMeta,
    offers: allOffers
  };

  return {
    pageResults,
    dataset,
    totalRawDetected,
    totalRejected,
    scannedPagesCount,
    unscannedPagesCount,
    geminiBatchCallsMade,
    stoppedDueToQuota
  };
}
