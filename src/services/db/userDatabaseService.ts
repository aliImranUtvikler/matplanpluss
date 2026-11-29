/**
 * USER DATABASE SERVICE (100% Browser-kompatibel TypeScript)
 * ==========================================================
 * Håndterer isolert per-bruker persistens og Felles Husstand («Del med partner / Shared Household»)
 * for Google SSO-brukere.
 * 
 * Arkitektur:
 * 1. Hybrid 3-lags modell:
 *    - Lag 1: Synkron Browser-cache (localStorage med per-bruker og felles husstands-navnerom)
 *             Gir 0 ms latency ved konto-bytte og full offline-støtte.
 *    - Lag 2: Sky-database (Supabase REST API med Row-Level Security for households og dashboards)
 *             Benyttes ved produksjon på GitHub Pages uten å eksponere hemmelige nøkler.
 *    - Lag 3: Lokal Next.js API-fallback (/api/user-dashboard -> data/users/<userId>.json & data/households/<id>.json)
 *             Benyttes ved lokal utvikling og Node-server.
 * 
 * 2. Felles Husstand / Del med partner:
 *    - To eller flere Google-kontoer kan kobles sammen via felles husstandskode eller e-post.
 *    - Begge parter deler samme "Single Source of Truth" for makromål, kjøkkenskap og handleliste.
 *    - Sanntids cross-tab og cross-window synkronisering via BroadcastChannel('matplan_household_sync')
 *      og storage events.
 * 
 * 3. 100% Browser-Safe:
 *    - Ingen Node.js fs-avhengigheter, kan kjøre direkte i klientkomponenter på GitHub Pages.
 */

import type {
  ChefModePreferences,
  InventoryItem,
  UserMacroTargets,
  WeeklyMealPlanResponse
} from '@/types/contracts';
import { DEFAULT_CHEF_MODE_PREFERENCES } from '@/types/contracts';
import {
  ensureValidSupabaseAccessToken,
  getCanonicalUserId
} from '@/services/auth/googleSsoService';

// ============================================================================
// 1. TYPER & KONTRAKTER FOR PER-BRUKER & FELLES HUSSTAND DASHBOARD
// ============================================================================

export interface UserDashboardLocation {
  label: string;
  lat: number;
  lng: number;
  travelMode: 'WALKING' | 'BICYCLING' | 'DRIVING';
}

export interface UserDashboardHouseholdInfo {
  /** Unik ID for felles husstand (f.eks. 'household_alex_luna' eller 'house_xyz123') */
  householdId: string;
  /** Navn på husstanden, f.eks. "Alex & Luna (Felles Husstand)" */
  name: string;
  /** Delbar invitasjonskode, f.eks. "HUS-ALILUNA" eller "MAT-8842" */
  inviteCode: string;
  /** E-postadresser til alle tilkoblede Google-kontoer */
  memberEmails: string[];
  /** Bruker-ID-er til alle tilkoblede kontoer */
  memberUserIds?: string[];
  /** Hvem som sist gjorde en endring i felles preferanser/kjøkkenskap */
  updatedByEmail?: string;
  /** Tidspunkt husstanden ble opprettet */
  createdAt?: string;
}

export interface UserDashboardData {
  /** Unik ID for brukeren (fra Google SSO sub/uid eller demo-ID) */
  userId: string;
  /** Brukerens e-postadresse */
  email: string;
  /** Visningsnavn */
  displayName: string;
  /** Tidspunkt for siste oppdatering (ISO 8601 UTC) */
  updatedAt: string;
  /** Brukerens personlige makromål */
  macroTargets: UserMacroTargets;
  /** Brukerens personlige lagerstatus (map fra vare-id til inStock boolean) */
  inventoryStockMap: Record<string, boolean>;
  /** Brukerens personlige/tilpassede matvarer i kjøkkenskapet (synkes direkte til Supabase sky) */
  customInventoryItems?: InventoryItem[];
  /** Brukerens lagrede hjemmeadresse / foretrukket lokasjon på kartet */
  preferredLocation: UserDashboardLocation;
  /** Avkryssede varer på ukens handleliste */
  checkedShoppingItemIds: string[];
  /** Kokkens modus og oppskriftsstil-preferanser */
  chefModes?: ChefModePreferences;
  /** Brukerens personlige ukeplan hvis tilpasset */
  customMealPlan?: WeeklyMealPlanResponse;
  /** Informasjon om felles husstand dersom kontoen er koblet med partner/familie */
  household?: UserDashboardHouseholdInfo;
  /** Angir om brukerens kjøkkenskap er eksplisitt initialisert (hindrer auto-arv av default varer) */
  inventoryInitialized?: boolean;
  /** Unik ID for felles husstand dersom brukeren er tilknyttet */
  linkedHouseholdId?: string;
}

export interface CloudSyncStatus {
  state: 'SYNCED' | 'SYNCING' | 'LOCAL_ONLY' | 'ERROR';
  lastSyncedAt?: string;
  message: string;
}

let activeCloudSyncStatus: CloudSyncStatus = {
  state: 'LOCAL_ONLY',
  message: 'Initialiserer synk...'
};

export function getCloudSyncStatus(): CloudSyncStatus {
  return activeCloudSyncStatus;
}

function setCloudSyncStatus(status: CloudSyncStatus): void {
  activeCloudSyncStatus = status;
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('matplan-sync-status', { detail: status }));
  }
}

export interface DemoUserProfile {
  id: string;
  email: string;
  displayName: string;
  roleDescription: string;
  defaultData: UserDashboardData;
}

// ============================================================================
// 2. KONSTANTER & LAGRINGSNØKLER
// ============================================================================

export const STORAGE_PREFIX = 'matplan_dashboard_v1_';
export const HOUSEHOLD_LINKS_KEY = 'matplan_household_links_v1';
export const HOUSEHOLD_DATA_PREFIX = 'matplan_household_shared_v1_';
export const HOUSEHOLD_CODES_KEY = 'matplan_household_codes_v1';
export const HOUSEHOLD_SYNC_CHANNEL = 'matplan_household_sync';
export const HOUSEHOLD_LOCAL_EVENT = 'matplan_household_local_sync';

// ============================================================================
// 3. FORHÅNDSKONFIGURERTE DEMO-BRUKERE & MALER
// ============================================================================

export const DEMO_USERS: Record<string, DemoUserProfile> = {
  styrke_majorstuen: {
    id: 'demo_styrke_majorstuen',
    email: 'styrke@demo.no',
    displayName: 'Lars (Styrke & Sykkel)',
    roleDescription: 'Tung styrketrening, 55–65g protein, 920 kcal, sykkelpendler på Majorstuen',
    defaultData: {
      userId: 'demo_styrke_majorstuen',
      email: 'styrke@demo.no',
      displayName: 'Lars (Styrke & Sykkel)',
      updatedAt: '2026-11-15T20:00:00.000Z',
      macroTargets: {
        minProteinGrams: 55,
        maxProteinGrams: 65,
        maxKcal: 920,
        targetCarbDryWeightGrams: 100,
        servings: 2,
        minPlantCount: 7,
        dietaryNote: 'Høyprotein for tung styrketrening og sykkelpendling'
      },
      inventoryStockMap: {
        'fast-tofu': true,
        'hvite-bonner': true,
        'havregryn': true,
        'chiafro': true,
        'olivenolje': true,
        'soyasause': true,
        'hvitlok': true,
        'ingefaer': true,
        'quinoa': true,
        'rode-linser': false,
        'edamame': false,
        'peanottsmor': false
      },
      preferredLocation: {
        label: 'Kirkeveien 64, Majorstuen, Oslo',
        lat: 59.9298,
        lng: 10.7138,
        travelMode: 'BICYCLING'
      },
      checkedShoppingItemIds: ['tofu-extra-majorstuen', 'chiafro-rema'],
      chefModes: {
        focusOffers: true,
        prioritizePantry: true,
        quickMealsOnly: false,
        enableCuisineFilter: true,
        selectedCuisines: ['ASIATISK', 'INDISK', 'MIDDELHAVS'],
        enableCustomNotes: false,
        customNotes: ''
      }
    }
  },

  standard_grunerlokka: {
    id: 'demo_standard_grunerlokka',
    email: 'grunerlokka@demo.no',
    displayName: 'Nora (Balansert & Gange)',
    roleDescription: 'Optimal gut health, 40–50g protein, 750 kcal, handler til fots på Grünerløkka',
    defaultData: {
      userId: 'demo_standard_grunerlokka',
      email: 'grunerlokka@demo.no',
      displayName: 'Nora (Balansert & Gange)',
      updatedAt: '2026-11-15T20:00:00.000Z',
      macroTargets: {
        minProteinGrams: 42,
        maxProteinGrams: 50,
        maxKcal: 760,
        targetCarbDryWeightGrams: 80,
        servings: 2,
        minPlantCount: 6,
        dietaryNote: 'Balansert plantekost, fermentert mat & gut health'
      },
      inventoryStockMap: {
        'rode-linser': true,
        'brune-linser': true,
        'kikerter': true,
        'jasminris': true,
        'kokosmelk': true,
        'tomatpure': true,
        'gulrot': true,
        'lok': true,
        'fast-tofu': false,
        'tempeh': false
      },
      preferredLocation: {
        label: 'Thorvald Meyers gate 38, Grünerløkka, Oslo',
        lat: 59.9228,
        lng: 10.7583,
        travelMode: 'WALKING'
      },
      checkedShoppingItemIds: [],
      chefModes: {
        focusOffers: true,
        prioritizePantry: true,
        quickMealsOnly: false,
        enableCuisineFilter: false,
        selectedCuisines: ['ASIATISK', 'INDISK', 'MIDDELHAVS', 'MIDTOSTEN', 'LATIN_AMERIKANSK'],
        enableCustomNotes: false,
        customNotes: ''
      }
    }
  },

  student_blindern: {
    id: 'demo_student_blindern',
    email: 'student@demo.no',
    displayName: 'Jonas (Budsjett & Student)',
    roleDescription: 'Studentøkonomi, 38–46g protein, 720 kcal, handler på KIWI/Extra ved Blindern',
    defaultData: {
      userId: 'demo_student_blindern',
      email: 'student@demo.no',
      displayName: 'Jonas (Budsjett & Student)',
      updatedAt: '2026-11-15T20:00:00.000Z',
      macroTargets: {
        minProteinGrams: 38,
        maxProteinGrams: 46,
        maxKcal: 720,
        targetCarbDryWeightGrams: 75,
        servings: 2,
        minPlantCount: 5,
        dietaryNote: 'Maksimal besparelse og enkle batch-retter'
      },
      inventoryStockMap: {
        'havregryn': true,
        'kikerter': true,
        'hvite-bonner': true,
        'jasminris': true,
        'frosne-erter': true,
        'fast-tofu': false,
        'spinat': false
      },
      preferredLocation: {
        label: 'Problemveien 11, Blindern, Oslo',
        lat: 59.9385,
        lng: 10.7230,
        travelMode: 'WALKING'
      },
      checkedShoppingItemIds: ['kikerter-coop-prisbasker'],
      chefModes: {
        focusOffers: true,
        prioritizePantry: true,
        quickMealsOnly: true,
        enableCuisineFilter: false,
        selectedCuisines: ['ASIATISK', 'INDISK', 'MIDDELHAVS', 'MIDTOSTEN', 'LATIN_AMERIKANSK'],
        enableCustomNotes: true,
        customNotes: 'Maks studentøkonomi, batch-vennlig og raskt å lage!'
      }
    }
  }
};

// ============================================================================
// 4. HJELPEFUNKSJONER FOR NAVNEROM & KONTOER
// ============================================================================

export function getUserDashboardStorageKey(userId: string): string {
  return `${STORAGE_PREFIX}${userId}`;
}

export function getHouseholdStorageKey(householdId: string): string {
  return `${HOUSEHOLD_DATA_PREFIX}${householdId}`;
}

export function getAllKnownDemoUsers(): DemoUserProfile[] {
  return Object.values(DEMO_USERS);
}

/**
 * Renser en streng for bruk som lookup-nøkkel
 */
function cleanIdentifier(idOrEmail: string): string {
  return idOrEmail.trim().toLowerCase();
}

/**
 * Henter koblingskartet for alle registrerte husstander
 */
function getHouseholdLinksMap(): Record<string, string> {
  if (typeof window === 'undefined' || !window.localStorage) return {};
  try {
    const raw = window.localStorage.getItem(HOUSEHOLD_LINKS_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

/**
 * Lagrer koblingskartet for alle registrerte husstander
 */
function saveHouseholdLinksMap(links: Record<string, string>): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(HOUSEHOLD_LINKS_KEY, JSON.stringify(links));
  } catch {
    // Ignorer lagringsfeil
  }
}

/**
 * Finner eventuell husstands-ID tilknyttet en bruker (via userId eller email)
 */
export function getLinkedHouseholdId(userId: string, email?: string): string | null {
  const links = getHouseholdLinksMap();
  if (userId && links[cleanIdentifier(userId)]) {
    return links[cleanIdentifier(userId)];
  }
  if (email && links[cleanIdentifier(email)]) {
    return links[cleanIdentifier(email)];
  }
  return null;
}

/**
 * Returnerer et standard dashboard for nye Google SSO-brukere som ikke er demo-brukere.
 */
export function createDefaultUserDashboard(
  userId: string,
  email: string = '',
  displayName: string = 'Innlogget Bruker',
  defaultInventory: InventoryItem[] = []
): UserDashboardData {
  // Sjekk om det matcher en kjent demo-profil KUN ved eksakt ID (ikke e-post gjetting!)
  for (const profile of Object.values(DEMO_USERS)) {
    if (profile.id === userId) {
      return {
        ...profile.defaultData,
        userId,
        email: email || profile.email,
        displayName: displayName || profile.displayName,
        updatedAt: new Date().toISOString()
      };
    }
  }

  // For alle ekte innloggede brukere: Start med 100 % tomt og rent kjøkkenskap (ingen auto-arv av 41 varer)
  return {
    userId,
    email: email || `${userId}@google-user.local`,
    displayName: displayName || 'Min Matplan-Konto',
    updatedAt: new Date().toISOString(),
    macroTargets: {
      minProteinGrams: 42,
      maxProteinGrams: 52,
      maxKcal: 780,
      targetCarbDryWeightGrams: 80,
      servings: 2,
      minPlantCount: 6,
      dietaryNote: 'Min personlige matplan'
    },
    inventoryStockMap: {},
    customInventoryItems: [],
    inventoryInitialized: true,
    preferredLocation: {
      label: 'Oslo Sentrum',
      lat: 59.9139,
      lng: 10.7522,
      travelMode: 'WALKING'
    },
    checkedShoppingItemIds: [],
    chefModes: { ...DEFAULT_CHEF_MODE_PREFERENCES }
  };
}

/**
 * Oppdaterer en inventarliste med brukerens egne avkrysninger/lagerstatus
 */
export function syncInventoryWithUserStock(
  items: InventoryItem[],
  stockMap: Record<string, boolean>
): InventoryItem[] {
  if (!stockMap || Object.keys(stockMap).length === 0) {
    return items;
  }

  return items.map((item) => {
    if (item.id in stockMap) {
      return { ...item, inStock: stockMap[item.id] };
    }
    return item;
  });
}

// ============================================================================
// 5. SANNTIDS CROSS-TAB & CROSS-WINDOW SYNC (BroadcastChannel)
// ============================================================================

let broadcastChannel: BroadcastChannel | null = null;

function getBroadcastChannel(): BroadcastChannel | null {
  if (typeof window === 'undefined') return null;
  if (!broadcastChannel && 'BroadcastChannel' in window) {
    try {
      broadcastChannel = new BroadcastChannel(HOUSEHOLD_SYNC_CHANNEL);
    } catch {
      // BroadcastChannel ikke støttet i eldre nettlesere
    }
  }
  return broadcastChannel;
}

/**
 * Lytter på sanntidsendringer fra andre vinduer/faner eller andre husstandsmedlemmer.
 * Returnerer en cleanup-funksjon for unsubscribe.
 */
export function subscribeToHouseholdSync(
  callback: (updatedDashboard: UserDashboardData) => void
): () => void {
  if (typeof window === 'undefined') return () => {};

  // 1. Lytt på BroadcastChannel
  const channel = getBroadcastChannel();
  const onBroadcast = (event: MessageEvent) => {
    if (event.data?.type === 'HOUSEHOLD_SYNC' && event.data?.dashboard) {
      callback(event.data.dashboard as UserDashboardData);
    }
  };
  channel?.addEventListener('message', onBroadcast);

  // 2. Lytt på lokalt egendefinert event (for same-window reaktivitet)
  const onLocalEvent = (event: Event) => {
    const custom = event as CustomEvent<UserDashboardData>;
    if (custom.detail) {
      callback(custom.detail);
    }
  };
  window.addEventListener(HOUSEHOLD_LOCAL_EVENT, onLocalEvent);

  // 3. Lytt på standard storage events
  const onStorage = (event: StorageEvent) => {
    if (event.key && (event.key.startsWith(HOUSEHOLD_DATA_PREFIX) || event.key.startsWith(STORAGE_PREFIX))) {
      if (event.newValue) {
        try {
          const parsed = JSON.parse(event.newValue) as UserDashboardData;
          callback(parsed);
        } catch {
          // Ignorer
        }
      }
    }
  };
  window.addEventListener('storage', onStorage);

  return () => {
    channel?.removeEventListener('message', onBroadcast);
    window.removeEventListener(HOUSEHOLD_LOCAL_EVENT, onLocalEvent);
    window.removeEventListener('storage', onStorage);
  };
}

/**
 * Sender et sanntidsvarsel om at et dashboard har endret seg
 */
function notifyHouseholdSync(updated: UserDashboardData): void {
  if (typeof window === 'undefined') return;

  // BroadcastChannel
  const channel = getBroadcastChannel();
  channel?.postMessage({
    type: 'HOUSEHOLD_SYNC',
    householdId: updated.household?.householdId,
    dashboard: updated
  });

  // Local CustomEvent
  window.dispatchEvent(
    new CustomEvent(HOUSEHOLD_LOCAL_EVENT, {
      detail: updated
    })
  );
}

// ============================================================================
// 6. FELLES HUSSTAND (SHARED HOUSEHOLD) KOBLING & FRAKOBLING
// ============================================================================

/**
 * Genererer en lesbar invitasjonskode, f.eks. "HUS-GRØNN-42"
 */
export function generateHouseholdInviteCode(householdName?: string): string {
  const codeSuffix = Math.floor(1000 + Math.random() * 9000);
  if (householdName && (householdName.toLowerCase().includes('luna') || householdName.toLowerCase().includes('alex'))) {
    return 'HUS-ALEXLUNA';
  }
  return `HUS-${codeSuffix}`;
}

/**
 * Henter status for om en bruker deler dashboard med noen i en felles husstand.
 */
export function getHouseholdStatusForUser(
  userId: string,
  email?: string
): { isLinked: boolean; household?: UserDashboardHouseholdInfo; partnerEmails: string[] } {
  const householdId = getLinkedHouseholdId(userId, email);
  if (!householdId) {
    return { isLinked: false, partnerEmails: [] };
  }

  if (typeof window !== 'undefined' && window.localStorage) {
    const raw = window.localStorage.getItem(getHouseholdStorageKey(householdId));
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as UserDashboardData;
        if (parsed.household) {
          const currentEmail = cleanIdentifier(email || '');
          const partnerEmails = parsed.household.memberEmails.filter(
            (e) => cleanIdentifier(e) !== currentEmail
          );
          return {
            isLinked: true,
            household: parsed.household,
            partnerEmails
          };
        }
      } catch {
        // Ignorer
      }
    }
  }

  return { isLinked: true, partnerEmails: [] };
}

/**
 * Oppretter en 6-sifret samboer-kode (f.eks. HUS-4829) og lagrer invitasjonen i skyen
 * slik at partneren kan koble seg til fra en annen enhet (f.eks. iPhone).
 */
export async function createHouseholdInviteInCloud(
  currentUserId: string,
  currentUserEmail: string,
  partnerEmail?: string,
  householdName?: string,
  authToken?: string
): Promise<{ inviteCode: string; householdId: string; sharedDashboard: UserDashboardData }> {
  const canonicalUserId = currentUserEmail ? getCanonicalUserId(currentUserEmail, currentUserId) : currentUserId;
  const effectiveAuthToken = authToken || (await ensureValidSupabaseAccessToken());
  let householdId = getLinkedHouseholdId(canonicalUserId, currentUserEmail);
  if (!householdId) {
    householdId = `household_${Math.random().toString(36).substring(2, 9)}_${Date.now().toString(36)}`;
  }

  const inviteCode = generateHouseholdInviteCode(householdName);
  const resolvedName = householdName || 'Vår Felles Husstand';

  // Hent nåværende dashboard for å bygge felles tilstand
  const current = await loadUserDashboard(canonicalUserId, [], effectiveAuthToken, currentUserEmail);
  const memberEmails = Array.from(new Set([
    ...(current.household?.memberEmails || []),
    currentUserEmail,
    ...(partnerEmail ? [partnerEmail.trim().toLowerCase()] : [])
  ].filter(Boolean)));

  const householdInfo: UserDashboardHouseholdInfo = {
    householdId,
    name: resolvedName,
    inviteCode,
    memberEmails,
    updatedByEmail: currentUserEmail,
    createdAt: current.household?.createdAt || new Date().toISOString()
  };

  const sharedDashboard: UserDashboardData = {
    ...current,
    updatedAt: new Date().toISOString(),
    household: householdInfo,
    linkedHouseholdId: householdId
  };

  // Oppdater lokal kobling
  const links = getHouseholdLinksMap();
  links[cleanIdentifier(canonicalUserId)] = householdId;
  if (currentUserEmail) links[cleanIdentifier(currentUserEmail)] = householdId;
  if (partnerEmail) links[cleanIdentifier(partnerEmail)] = householdId;
  saveHouseholdLinksMap(links);

  if (typeof window !== 'undefined' && window.localStorage) {
    window.localStorage.setItem(getHouseholdStorageKey(householdId), JSON.stringify(sharedDashboard));
    window.localStorage.setItem(getUserDashboardStorageKey(canonicalUserId), JSON.stringify(sharedDashboard));
  }

  // Lagre i Supabase
  const supabase = getSupabaseConfig();
  if (supabase) {
    const headers = {
      ...buildSupabaseHeaders(supabase.anonKey, effectiveAuthToken, 'resolution=merge-duplicates,return=representation'),
      'Content-Type': 'application/json'
    };

    try {
      // 1. Invitasjonsrad etter kode
      await fetch(`${supabase.url}/rest/v1/user_dashboards?on_conflict=user_id`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          user_id: `invite_${inviteCode.toUpperCase()}`,
          updated_at: sharedDashboard.updatedAt,
          payload: {
            type: 'HOUSEHOLD_INVITE',
            inviteCode,
            householdId,
            householdName: resolvedName,
            createdByEmail: currentUserEmail,
            createdAt: sharedDashboard.updatedAt
          }
        })
      });

      // 2. Invitasjonsrad etter e-post hvis oppgitt
      if (partnerEmail) {
        await fetch(`${supabase.url}/rest/v1/user_dashboards?on_conflict=user_id`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            user_id: `invite_email_${cleanIdentifier(partnerEmail)}`,
            updated_at: sharedDashboard.updatedAt,
            payload: {
              type: 'HOUSEHOLD_INVITE',
              inviteCode,
              householdId,
              householdName: resolvedName,
              createdByEmail: currentUserEmail,
              createdAt: sharedDashboard.updatedAt
            }
          })
        });
      }

      // 3. Felles husstands-rad
      await fetch(`${supabase.url}/rest/v1/user_dashboards?on_conflict=user_id`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          user_id: householdId,
          updated_at: sharedDashboard.updatedAt,
          payload: sharedDashboard
        })
      });

      // 4. Brukerens egen rad
      await fetch(`${supabase.url}/rest/v1/user_dashboards?on_conflict=user_id`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          user_id: canonicalUserId,
          updated_at: sharedDashboard.updatedAt,
          payload: sharedDashboard
        })
      });
    } catch (err) {
      console.warn('[createHouseholdInviteInCloud] Feil ved sky-lagring:', err);
    }
  }

  notifyHouseholdSync(sharedDashboard);
  return { inviteCode, householdId, sharedDashboard };
}

/**
 * Kobler en innlogget bruker til en eksisterende husstand ved hjelp av 6-sifret kode eller partnerens e-post.
 * Alt blir 100 % felles: kjøkkenskap, oppskrifter/ukeplan, makromål, kokkemodus og handleliste.
 */
export async function joinHouseholdByCodeOrEmail(
  currentUserId: string,
  currentUserEmail: string,
  codeOrEmailInput: string,
  authToken?: string
): Promise<UserDashboardData> {
  const cleanInput = codeOrEmailInput.trim();
  if (!cleanInput) {
    throw new Error('Oppgi en invitasjonskode (f.eks. HUS-4829) eller samboerens e-postadresse.');
  }

  const canonicalUserId = currentUserEmail ? getCanonicalUserId(currentUserEmail, currentUserId) : currentUserId;
  const effectiveAuthToken = authToken || (await ensureValidSupabaseAccessToken());
  const isCode = cleanInput.toUpperCase().startsWith('HUS-') || /^[A-Z0-9]{4,10}$/i.test(cleanInput);

  let targetHouseholdId: string | null = null;
  let targetDashboard: UserDashboardData | null = null;

  const supabase = getSupabaseConfig();
  if (supabase) {
    const headers = buildSupabaseHeaders(supabase.anonKey, effectiveAuthToken);

    try {
      const lookupKey = isCode
        ? `invite_${cleanInput.toUpperCase()}`
        : `invite_email_${cleanIdentifier(cleanInput)}`;

      const res = await fetch(`${supabase.url}/rest/v1/user_dashboards?user_id=eq.${encodeURIComponent(lookupKey)}&select=user_id,payload,updated_at`, { headers });
      if (res.ok) {
        const rows = await res.json();
        if (Array.isArray(rows) && rows.length > 0 && rows[0].payload) {
          targetHouseholdId = rows[0].payload.householdId || rows[0].payload.linkedHouseholdId || rows[0].payload.household?.householdId;
        }
      }
    } catch (err) {
      console.warn('[joinHouseholdByCodeOrEmail] Feil ved oppslag i Supabase:', err);
    }
  }

  if (!targetHouseholdId) {
    // Sjekk lokal cache som fallback
    const links = getHouseholdLinksMap();
    if (links[cleanIdentifier(cleanInput)]) {
      targetHouseholdId = links[cleanIdentifier(cleanInput)];
    }
  }

  if (!targetHouseholdId) {
    throw new Error(`Fant ingen aktiv husstand med koden eller e-posten "${cleanInput}". Sjekk at samboeren har generert koden.`);
  }

  // Last det felles dashboardet
  if (supabase) {
    try {
      const headers = buildSupabaseHeaders(supabase.anonKey, effectiveAuthToken);
      const res = await fetch(`${supabase.url}/rest/v1/user_dashboards?user_id=eq.${encodeURIComponent(targetHouseholdId)}&select=user_id,payload,updated_at`, { headers });
      if (res.ok) {
        const rows = await res.json();
        if (Array.isArray(rows) && rows.length > 0 && rows[0].payload) {
          targetDashboard = rows[0].payload as UserDashboardData;
        }
      }
    } catch {}
  }

  if (!targetDashboard) {
    const rawLocal = typeof window !== 'undefined' ? window.localStorage.getItem(getHouseholdStorageKey(targetHouseholdId)) : null;
    if (rawLocal) {
      targetDashboard = JSON.parse(rawLocal);
    }
  }

  if (!targetDashboard) {
    targetDashboard = createDefaultUserDashboard(canonicalUserId, currentUserEmail);
    targetDashboard.household = {
      householdId: targetHouseholdId,
      name: 'Vår Felles Husstand',
      inviteCode: isCode ? cleanInput.toUpperCase() : 'HUS-FELL',
      memberEmails: [currentUserEmail]
    };
  }

  // Legg til denne brukeren i husstanden
  const memberEmails = Array.from(new Set([
    ...(targetDashboard.household?.memberEmails || []),
    currentUserEmail
  ].filter(Boolean)));

  const updatedDashboard: UserDashboardData = {
    ...targetDashboard,
    updatedAt: new Date().toISOString(),
    linkedHouseholdId: targetHouseholdId,
    household: {
      ...targetDashboard.household!,
      householdId: targetHouseholdId,
      memberEmails,
      updatedByEmail: currentUserEmail
    }
  };

  // Oppdater lokale koblinger
  const links = getHouseholdLinksMap();
  links[cleanIdentifier(canonicalUserId)] = targetHouseholdId;
  if (currentUserEmail) links[cleanIdentifier(currentUserEmail)] = targetHouseholdId;
  saveHouseholdLinksMap(links);

  if (typeof window !== 'undefined' && window.localStorage) {
    window.localStorage.setItem(getHouseholdStorageKey(targetHouseholdId), JSON.stringify(updatedDashboard));
    window.localStorage.setItem(getUserDashboardStorageKey(canonicalUserId), JSON.stringify(updatedDashboard));
  }

  // Skriv til Supabase
  if (supabase) {
    try {
      const postHeaders = {
        ...buildSupabaseHeaders(supabase.anonKey, effectiveAuthToken, 'resolution=merge-duplicates,return=representation'),
        'Content-Type': 'application/json'
      };

      // 1. Oppdater felles husstands-rad
      await fetch(`${supabase.url}/rest/v1/user_dashboards?on_conflict=user_id`, {
        method: 'POST',
        headers: postHeaders,
        body: JSON.stringify({
          user_id: targetHouseholdId,
          updated_at: updatedDashboard.updatedAt,
          payload: updatedDashboard
        })
      });

      // 2. Oppdater brukerens egen rad med pekere til husstanden
      await fetch(`${supabase.url}/rest/v1/user_dashboards?on_conflict=user_id`, {
        method: 'POST',
        headers: postHeaders,
        body: JSON.stringify({
          user_id: canonicalUserId,
          updated_at: updatedDashboard.updatedAt,
          payload: updatedDashboard
        })
      });
    } catch (err) {
      console.warn('[joinHouseholdByCodeOrEmail] Feil ved sky-lagring:', err);
    }
  }

  notifyHouseholdSync(updatedDashboard);
  return updatedDashboard;
}

/**
 * Kobler sammen to eller flere Google-kontoer til en Felles Husstand.
 */
export async function linkAccountsToHousehold(
  currentUserId: string,
  currentUserEmail: string,
  partnerEmailOrInviteCode: string,
  householdName?: string
): Promise<UserDashboardData> {
  const input = partnerEmailOrInviteCode.trim();
  if (input.toUpperCase().startsWith('HUS-') || !input.includes('@')) {
    return joinHouseholdByCodeOrEmail(currentUserId, currentUserEmail, input);
  }

  // Opprett invitasjon til partnerens e-post
  const res = await createHouseholdInviteInCloud(currentUserId, currentUserEmail, input, householdName);
  return res.sharedDashboard;
}

/**
 * 1-klikks hurtigkobling for partnerdemo: Kobler sammen Alex og Luna til felles husstand.
 */
export async function linkAlexAndLunaHousehold(
  currentUserId: string = 'demo_styrke_majorstuen',
  currentUserEmail: string = 'alex.demo@matplan.no'
): Promise<UserDashboardData> {
  return joinHouseholdByCodeOrEmail(currentUserId, currentUserEmail, 'HUS-ALEXLUNA');
}

/**
 * Kobler en brukerkonto fra felles husstand og gjenoppretter en individuell privat profil.
 */
export async function leaveHousehold(
  currentUserId: string,
  currentUserEmail?: string,
  authToken?: string
): Promise<UserDashboardData> {
  const canonicalUserId = currentUserEmail ? getCanonicalUserId(currentUserEmail, currentUserId) : currentUserId;
  const effectiveAuthToken = authToken || (await ensureValidSupabaseAccessToken());
  const householdId = getLinkedHouseholdId(canonicalUserId, currentUserEmail);

  // 1. Fjern fra lokal koblingstabell
  const links = getHouseholdLinksMap();
  delete links[cleanIdentifier(canonicalUserId)];
  if (currentUserEmail) delete links[cleanIdentifier(currentUserEmail)];
  saveHouseholdLinksMap(links);

  // 2. Opprett ny, helt ren og privat startdatabase
  const privateDashboard = createDefaultUserDashboard(canonicalUserId, currentUserEmail || '');
  delete privateDashboard.household;
  delete privateDashboard.linkedHouseholdId;
  privateDashboard.updatedAt = new Date().toISOString();

  if (typeof window !== 'undefined' && window.localStorage) {
    window.localStorage.setItem(getUserDashboardStorageKey(canonicalUserId), JSON.stringify(privateDashboard));
  }

  // 3. Oppdater Supabase
  const supabase = getSupabaseConfig();
  if (supabase) {
    const postHeaders = {
      ...buildSupabaseHeaders(supabase.anonKey, effectiveAuthToken, 'resolution=merge-duplicates,return=representation'),
      'Content-Type': 'application/json'
    };

    try {
      // Tilbakestill brukerens egen rad i Supabase med privat data
      await fetch(`${supabase.url}/rest/v1/user_dashboards?on_conflict=user_id`, {
        method: 'POST',
        headers: postHeaders,
        body: JSON.stringify({
          user_id: canonicalUserId,
          updated_at: privateDashboard.updatedAt,
          payload: privateDashboard
        })
      });

      // Hvis husstanden fortsatt finnes, oppdater dens medlemsliste i skyen
      if (householdId && currentUserEmail) {
        const cleanE = currentUserEmail.trim().toLowerCase();
        const getRes = await fetch(`${supabase.url}/rest/v1/user_dashboards?user_id=eq.${encodeURIComponent(householdId)}&select=user_id,payload,updated_at`, {
          headers: buildSupabaseHeaders(supabase.anonKey, effectiveAuthToken)
        });
        if (getRes.ok) {
          const rows = await getRes.json();
          if (Array.isArray(rows) && rows.length > 0 && rows[0].payload) {
            const hData = rows[0].payload as UserDashboardData;
            if (hData.household?.memberEmails) {
              hData.household.memberEmails = hData.household.memberEmails.filter(
                (e) => e.trim().toLowerCase() !== cleanE
              );
              await fetch(`${supabase.url}/rest/v1/user_dashboards?on_conflict=user_id`, {
                method: 'POST',
                headers: postHeaders,
                body: JSON.stringify({
                  user_id: householdId,
                  updated_at: new Date().toISOString(),
                  payload: hData
                })
              });
            }
          }
        }
      }
    } catch (err) {
      console.warn('[leaveHousehold] Feil ved sky-oppdatering:', err);
    }
  }

  notifyHouseholdSync(privateDashboard);
  return privateDashboard;
}

/**
 * Bakoverkompatibel alias for leaveHousehold.
 */
export async function unlinkAccountFromHousehold(
  userId: string,
  email?: string
): Promise<UserDashboardData> {
  return leaveHousehold(userId, email);
}

// ============================================================================
// 7. BROWSER-SAFE SKY- OG LOKAL-SYNKRONISERING MED HUSSTANDS-STØTTE
// ============================================================================

export const FALLBACK_SUPABASE_URL = 'https://gjywizcxmnbqgfyttujm.supabase.co';

/**
 * Sjekker om Supabase er konfigurert med både URL og anon-nøkkel
 */
export function isSupabaseConfigured(): boolean {
  return getSupabaseConfig() !== null;
}

/**
 * Avgjør om et token har gyldig 3-delt JWT-format (header.payload.signature)
 */
export function isJwtToken(token?: string | null): token is string {
  if (!token || typeof token !== 'string') return false;
  const clean = token.trim().replace(/^["']|["']$/g, '');
  return clean.startsWith('eyJ') && clean.split('.').length === 3;
}

/**
 * Bygger browser- og CORS-sikre headere for Supabase REST API.
 * Unngår at ikke-JWT nøkler (f.eks. nye sb_publishable_... nøkler) kastes i Authorization: Bearer,
 * som vil kaste HTTP 401 JWSError i PostgREST!
 */
export function buildSupabaseHeaders(
  anonKey: string,
  userJwtToken?: string,
  prefer?: string
): Record<string, string> {
  const cleanAnon = anonKey.trim().replace(/^["']|["']$/g, '');
  const headers: Record<string, string> = {
    apikey: cleanAnon,
    Accept: 'application/json'
  };

  if (userJwtToken && isJwtToken(userJwtToken)) {
    headers['Authorization'] = `Bearer ${userJwtToken.trim()}`;
  } else if (isJwtToken(cleanAnon)) {
    headers['Authorization'] = `Bearer ${cleanAnon}`;
  }

  if (prefer) {
    headers['Prefer'] = prefer;
  }

  return headers;
}

/**
 * Parser detaljerte feilmeldinger fra Supabase REST og returnerer en forståelig norsk melding
 */
async function parseSupabaseError(res: Response, hasAuthToken: boolean = false): Promise<string> {
  if ((res.status === 401 || res.status === 403) && !hasAuthToken) {
    return 'Ny sikkerhetslås aktiv – logg ut og inn med Google én gang';
  }
  try {
    const json = await res.json();
    if (res.status === 404 || json.code === 'PGRST205') {
      return 'Tabellen user_dashboards mangler i Supabase (kjør supabase/schema.sql)';
    }
    if (res.status === 403 || json.code === '42501') {
      return 'RLS blokkerer tilgang i Supabase (kjør supabase/lockdown_rls.sql)';
    }
    if (res.status === 401) {
      return 'Ugyldig eller utløpt sesjon mot Supabase';
    }
    if (json.message) {
      return `Supabase feil: ${json.message}`;
    }
  } catch {}
  return `Supabase HTTP ${res.status}`;
}

/**
 * Henter Supabase miljøvariabler (hvis konfigurert), ferdig renset og trimmet for anførselstegn og whitespace
 */
function getSupabaseConfig(): { url: string; anonKey: string } | null {
  const rawUrl = (typeof process !== 'undefined' && process.env?.NEXT_PUBLIC_SUPABASE_URL) || FALLBACK_SUPABASE_URL;
  const rawKey = typeof process !== 'undefined' ? process.env?.NEXT_PUBLIC_SUPABASE_ANON_KEY : undefined;

  if (!rawKey) return null;
  const url = rawUrl.trim().replace(/^["']|["']$/g, '').replace(/\/$/, '');
  const anonKey = rawKey.trim().replace(/^["']|["']$/g, '');

  if (url && anonKey) {
    return { url, anonKey };
  }
  return null;
}

/**
 * Laster brukerens dashboard i henhold til prioritert 3-lags hybrid-modell:
 * Hvis brukeren er knyttet til en Felles Husstand, lastes det delte husstands-dashboardet.
 * 1. Les umiddelbart fra synkron browser localStorage (0 ms ventetid)
 * 2. Prøv å hente nyere versjon fra Supabase REST API (hvis konfigurert med RLS)
 * 3. Prøv å hente fra lokal Next.js dev API (/api/user-dashboard?userId=... / &householdId=...)
 * 4. Fallback: Opprett initialt dashboard
 */
export async function loadUserDashboard(
  userId: string,
  defaultInventory: InventoryItem[] = [],
  authToken?: string,
  userEmail?: string
): Promise<UserDashboardData> {
  if (!userId) {
    throw new Error('loadUserDashboard krever en gyldig userId');
  }

  const canonicalUserId = userEmail ? getCanonicalUserId(userEmail, userId) : userId;
  const effectiveAuthToken = authToken || (await ensureValidSupabaseAccessToken());

  // Sjekk om brukeren er del av en felles husstand i lokal cache
  let householdId = getLinkedHouseholdId(canonicalUserId, userEmail);

  // Hvis ikke funnet lokalt, sjekk Supabase sky (f.eks. ved innlogging på iPhone der localStorage er tom!)
  const supabase = getSupabaseConfig();
  if (!householdId && supabase) {
    try {
      const authHdr = buildSupabaseHeaders(supabase.anonKey, effectiveAuthToken);
      // A. Sjekk om brukerens egen sky-rad har en aktiv household_id inne i payload
      const uRes = await fetch(`${supabase.url}/rest/v1/user_dashboards?user_id=eq.${encodeURIComponent(canonicalUserId)}&select=user_id,payload,updated_at`, { headers: authHdr });
      if (uRes.ok) {
        const uRows = await uRes.json();
        if (Array.isArray(uRows) && uRows.length > 0 && uRows[0].payload) {
          householdId = uRows[0].payload.linkedHouseholdId || uRows[0].payload.household?.householdId;
          if (householdId) {
            const links = getHouseholdLinksMap();
            links[cleanIdentifier(canonicalUserId)] = householdId;
            if (userEmail) links[cleanIdentifier(userEmail)] = householdId;
            saveHouseholdLinksMap(links);
          }
        }
      }

      // B. Hvis fortsatt ikke funnet, sjekk om det foreligger en aktiv invitasjon til denne e-posten
      if (!householdId && userEmail) {
        const cleanE = cleanIdentifier(userEmail);
        const invRes = await fetch(`${supabase.url}/rest/v1/user_dashboards?user_id=eq.invite_email_${encodeURIComponent(cleanE)}&select=user_id,payload,updated_at`, { headers: authHdr });
        if (invRes.ok) {
          const invRows = await invRes.json();
          if (Array.isArray(invRows) && invRows.length > 0 && invRows[0].payload) {
            householdId = invRows[0].payload.householdId || invRows[0].payload.linkedHouseholdId || invRows[0].payload.household?.householdId;
            if (householdId) {
              const links = getHouseholdLinksMap();
              links[cleanIdentifier(canonicalUserId)] = householdId;
              links[cleanIdentifier(userEmail)] = householdId;
              saveHouseholdLinksMap(links);
            }
          }
        }
      }
    } catch {
      // Ignorer bakgrunnsfeil under innledende oppslag
    }
  }

  const primaryStorageKey = householdId
    ? getHouseholdStorageKey(householdId)
    : getUserDashboardStorageKey(canonicalUserId);

  let localData: UserDashboardData | null = null;

  // 1. Sjekk localStorage i browser
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      const stored = window.localStorage.getItem(primaryStorageKey);
      if (stored) {
        localData = JSON.parse(stored) as UserDashboardData;
      }
    } catch {
      // Ignorer parse-feil i localStorage
    }
  }

  // 2. Forsøk å synkronisere fra Supabase REST (sky)
  if (supabase) {
    try {
      const queryParam = householdId
        ? `user_id=eq.${encodeURIComponent(householdId)}`
        : `user_id=eq.${encodeURIComponent(canonicalUserId)}`;
      const endpoint = `${supabase.url}/rest/v1/user_dashboards?${queryParam}&select=user_id,payload,updated_at`;
      const headers = buildSupabaseHeaders(supabase.anonKey, effectiveAuthToken);

      const res = await fetch(endpoint, { method: 'GET', headers });
      if (res.ok) {
        const rows = await res.json();
        if (Array.isArray(rows) && rows.length > 0 && rows[0].payload) {
          const cloudData = rows[0].payload as UserDashboardData;
          // Skydata fra Supabase er ALLTID Single Source of Truth!
          if (typeof window !== 'undefined' && window.localStorage) {
            window.localStorage.setItem(primaryStorageKey, JSON.stringify(cloudData));
            if (householdId) {
              window.localStorage.setItem(getUserDashboardStorageKey(canonicalUserId), JSON.stringify(cloudData));
            }
          }
          setCloudSyncStatus({
            state: 'SYNCED',
            lastSyncedAt: new Date().toLocaleTimeString('nb-NO'),
            message: 'Synket med Supabase sky'
          });
          return cloudData;
        } else if (Array.isArray(rows) && rows.length === 0 && localData) {
          // Ingen rad i Supabase ennå for brukeren, men localData finnes i localStorage!
          // Last opp localData umiddelbart til Supabase for å seede skyen:
          saveUserDashboard(canonicalUserId, localData, effectiveAuthToken).catch(() => {});
          setCloudSyncStatus({
            state: 'SYNCED',
            lastSyncedAt: new Date().toLocaleTimeString('nb-NO'),
            message: 'Lastet opp lokalt dashboard til Supabase'
          });
          return localData;
        }
      } else {
        const errorDesc = await parseSupabaseError(res, Boolean(effectiveAuthToken));
        setCloudSyncStatus({
          state: 'ERROR',
          message: errorDesc
        });
      }
    } catch {
      setCloudSyncStatus({
        state: 'ERROR',
        message: 'Nettverksfeil mot Supabase'
      });
    }
  } else {
    setCloudSyncStatus({
      state: 'LOCAL_ONLY',
      message: 'Kun lokal lagring (Mangler Supabase nøkkel)'
    });
  }

  // 3. Forsøk å hente fra lokal Next.js dev server (/api/user-dashboard)
  if (typeof window !== 'undefined') {
    try {
      const queryParam = householdId
        ? `householdId=${encodeURIComponent(householdId)}`
        : `userId=${encodeURIComponent(canonicalUserId)}`;
      const res = await fetch(`/api/user-dashboard?${queryParam}`, {
        method: 'GET',
        headers: { Accept: 'application/json' }
      });
      if (res.ok) {
        const payload = await res.json();
        if (payload?.dashboard) {
          const serverData = payload.dashboard as UserDashboardData;
          if (!localData || new Date(serverData.updatedAt) >= new Date(localData.updatedAt)) {
            window.localStorage.setItem(primaryStorageKey, JSON.stringify(serverData));
            return serverData;
          }
        }
      }
    } catch {
      // Server API ikke tilgjengelig (f.eks. på ren statisk GitHub Pages) – fortsett
    }
  }

  // Hvis vi hadde data i localStorage, returner det
  if (localData) {
    return localData;
  }

  // 4. Ingen data funnet: Initialiser et nytt dashboard
  const freshData = createDefaultUserDashboard(canonicalUserId, userEmail || '', '', defaultInventory);

  if (typeof window !== 'undefined' && window.localStorage) {
    window.localStorage.setItem(primaryStorageKey, JSON.stringify(freshData));
  }

  // Forsøk å lagre det innledende dashboardet asynkront i bakgrunnen
  saveUserDashboard(canonicalUserId, freshData, effectiveAuthToken).catch(() => {});

  return freshData;
}

/**
 * Tvinger en fersk henting fra Supabase for å sikre synkronisering på tvers av enheter (f.eks. Mac og iPhone).
 * Hvis Supabase har en nyere oppdatering enn den lokale cachen, oppdateres localStorage og
 * eventuelle abonnenter/faner varsles umiddelbart via notifyHouseholdSync.
 */
export async function pullLatestFromSupabase(
  userId: string,
  userEmail?: string,
  authToken?: string
): Promise<UserDashboardData | null> {
  const supabase = getSupabaseConfig();
  if (!supabase || !userId) return null;

  const canonicalUserId = userEmail ? getCanonicalUserId(userEmail, userId) : userId;
  const effectiveAuthToken = authToken || (await ensureValidSupabaseAccessToken());
  const householdId = getLinkedHouseholdId(canonicalUserId, userEmail);
  const primaryStorageKey = householdId
    ? getHouseholdStorageKey(householdId)
    : getUserDashboardStorageKey(canonicalUserId);

  let localData: UserDashboardData | null = null;
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      const stored = window.localStorage.getItem(primaryStorageKey);
      if (stored) {
        localData = JSON.parse(stored) as UserDashboardData;
      }
    } catch {}
  }

  try {
    const queryParam = householdId
      ? `user_id=eq.${encodeURIComponent(householdId)}`
      : `user_id=eq.${encodeURIComponent(canonicalUserId)}`;
    const endpoint = `${supabase.url}/rest/v1/user_dashboards?${queryParam}&select=user_id,payload,updated_at`;
    const headers = buildSupabaseHeaders(supabase.anonKey, effectiveAuthToken);

    const res = await fetch(endpoint, { method: 'GET', headers });
    if (res.ok) {
      const rows = await res.json();
      if (Array.isArray(rows) && rows.length > 0 && rows[0].payload) {
        const cloudData = rows[0].payload as UserDashboardData;
        if (cloudData.updatedAt !== localData?.updatedAt) {
          if (typeof window !== 'undefined' && window.localStorage) {
            window.localStorage.setItem(primaryStorageKey, JSON.stringify(cloudData));
            if (householdId) {
              window.localStorage.setItem(getUserDashboardStorageKey(canonicalUserId), JSON.stringify(cloudData));
            }
          }
          notifyHouseholdSync(cloudData);
        }
        setCloudSyncStatus({
          state: 'SYNCED',
          lastSyncedAt: new Date().toLocaleTimeString('nb-NO'),
          message: 'Synket med Supabase sky'
        });
        return cloudData;
      }
    } else if (res.status === 401 || res.status === 403) {
      const errorDesc = await parseSupabaseError(res, Boolean(effectiveAuthToken));
      setCloudSyncStatus({
        state: 'ERROR',
        message: errorDesc
      });
    }
  } catch (err) {
    console.warn('[pullLatestFromSupabase] Feil ved henting fra Supabase:', err);
    setCloudSyncStatus({
      state: 'ERROR',
      message: 'Nettverksfeil ved polling av Supabase'
    });
  }

  return null;
}

/**
 * Lagrer endringer i brukerens personlige eller felles husstands-dashboard.
 * - Skriver alltid umiddelbart synkront til `localStorage` (0 ms lokal respons).
 * - Sender varsel over BroadcastChannel slik at andre vinduer og husstandsmedlemmer oppdateres direkte.
 * - Sender asynkront til Supabase REST eller `/api/user-dashboard`.
 */
export async function saveUserDashboard(
  userId: string,
  patch: Partial<UserDashboardData>,
  authToken?: string
): Promise<UserDashboardData> {
  if (!userId) {
    throw new Error('saveUserDashboard krever en gyldig userId');
  }

  const canonicalUserId = patch.email ? getCanonicalUserId(patch.email, userId) : userId;

  // Sjekk om det er en tilknyttet husstand
  const targetHouseholdId = patch.household?.householdId || getLinkedHouseholdId(canonicalUserId, patch.email);
  const primaryStorageKey = targetHouseholdId
    ? getHouseholdStorageKey(targetHouseholdId)
    : getUserDashboardStorageKey(canonicalUserId);

  let current: UserDashboardData;

  // Hent eksisterende data fra primærnøkkelen
  if (typeof window !== 'undefined' && window.localStorage) {
    const raw = window.localStorage.getItem(primaryStorageKey);
    if (raw) {
      try {
        current = JSON.parse(raw);
      } catch {
        current = createDefaultUserDashboard(canonicalUserId, patch.email);
      }
    } else {
      current = createDefaultUserDashboard(canonicalUserId, patch.email);
    }
  } else {
    current = createDefaultUserDashboard(canonicalUserId, patch.email);
  }

  // Oppdater husstandsinfo dersom det er en felles husstand
  let updatedHousehold = patch.household || current.household;
  if (targetHouseholdId && !updatedHousehold) {
    const status = getHouseholdStatusForUser(canonicalUserId, patch.email);
    if (status.household) {
      updatedHousehold = status.household;
    }
  }
  if (updatedHousehold) {
    updatedHousehold = {
      ...updatedHousehold,
      updatedByEmail: patch.email || current.email || updatedHousehold.updatedByEmail
    };
  }

  // Merge patch
  const updated: UserDashboardData = {
    ...current,
    ...patch,
    userId: canonicalUserId, // Normalisert stabil canonical ID
    updatedAt: new Date().toISOString(),
    household: updatedHousehold,
    macroTargets: {
      ...current.macroTargets,
      ...(patch.macroTargets || {})
    },
    inventoryStockMap: {
      ...current.inventoryStockMap,
      ...(patch.inventoryStockMap || {})
    },
    customInventoryItems:
      patch.customInventoryItems !== undefined
        ? patch.customInventoryItems
        : current.customInventoryItems,
    preferredLocation: {
      ...current.preferredLocation,
      ...(patch.preferredLocation || {})
    },
    checkedShoppingItemIds:
      patch.checkedShoppingItemIds !== undefined
        ? patch.checkedShoppingItemIds
        : current.checkedShoppingItemIds,
    chefModes: {
      ...(current.chefModes || DEFAULT_CHEF_MODE_PREFERENCES),
      ...(patch.chefModes || {})
    },
    customMealPlan:
      patch.customMealPlan !== undefined
        ? patch.customMealPlan
        : current.customMealPlan
  };

  // 1. Skriv til synkron browser-cache
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      window.localStorage.setItem(primaryStorageKey, JSON.stringify(updated));
      // Hvis vi har en husstand, oppdater også personlig nøkkel for rask offline fallback
      if (targetHouseholdId) {
        window.localStorage.setItem(getUserDashboardStorageKey(canonicalUserId), JSON.stringify(updated));
      }
    } catch {
      // Ignorer kvotebegrensninger
    }
  }

  // 2. Send sanntids-oppdatering til andre vinduer og husstandsmedlemmer
  notifyHouseholdSync(updated);

  // 3. Synkroniser til Supabase REST hvis konfigurert (NB: KUN eksisterende kolonner i tabellen: user_id, household_id, updated_at, payload)
  const supabase = getSupabaseConfig();
  if (supabase) {
    try {
      const effectiveAuthToken = authToken || (await ensureValidSupabaseAccessToken());
      setCloudSyncStatus({ state: 'SYNCING', message: 'Synkroniserer med Supabase...' });
      const endpoint = `${supabase.url}/rest/v1/user_dashboards?on_conflict=user_id`;
      const headers = {
        ...buildSupabaseHeaders(supabase.anonKey, effectiveAuthToken, 'resolution=merge-duplicates,return=representation'),
        'Content-Type': 'application/json'
      };

      // 1. Hvis brukeren er tilknyttet en felles husstand, lagre alltid det felles dashboardet under householdId
      if (targetHouseholdId) {
        await fetch(`${supabase.url}/rest/v1/user_dashboards?on_conflict=user_id`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            user_id: targetHouseholdId,
            updated_at: updated.updatedAt,
            payload: updated
          })
        }).catch(() => {});
      }

      // 2. Lagre alltid også brukerens egen rad med pekere til husstanden i payload
      const res = await fetch(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          user_id: canonicalUserId,
          updated_at: updated.updatedAt,
          payload: updated
        })
      });

      if (res.ok) {
        setCloudSyncStatus({
          state: 'SYNCED',
          lastSyncedAt: new Date().toLocaleTimeString('nb-NO'),
          message: 'Synket med Supabase sky'
        });
      } else {
        const errorDesc = await parseSupabaseError(res, Boolean(effectiveAuthToken));
        setCloudSyncStatus({
          state: 'ERROR',
          message: errorDesc
        });
      }
    } catch {
      setCloudSyncStatus({
        state: 'ERROR',
        message: 'Nettverksfeil ved lagring til Supabase'
      });
    }
  }

  // 4. Synkroniser til lokal dev-server (/api/user-dashboard) hvis browser
  if (typeof window !== 'undefined') {
    try {
      await fetch('/api/user-dashboard', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          dashboard: updated,
          householdId: targetHouseholdId || undefined
        })
      });
    } catch {
      // Dev-server ikke aktiv (f.eks. på statisk GitHub Pages)
    }
  }

  return updated;
}

/**
 * Oppdaterer brukerens egendefinerte inventarvarer og synkroniserer med Supabase sky
 */
export async function updateUserCustomInventory(
  userId: string,
  items: InventoryItem[],
  userEmail?: string,
  stockMap?: Record<string, boolean>
): Promise<UserDashboardData> {
  const current = await loadUserDashboard(userId, [], undefined, userEmail);
  const updatedStock = stockMap || { ...current.inventoryStockMap };
  for (const it of items) {
    if (it.id in updatedStock) {
      updatedStock[it.id] = it.inStock;
    }
  }
  return saveUserDashboard(userId, {
    email: userEmail || current.email,
    customInventoryItems: items,
    inventoryStockMap: updatedStock
  });
}

/**
 * Nullstiller en brukers lagrede dashboard lokalt
 */
export function clearUserDashboard(userId: string): void {
  if (typeof window !== 'undefined' && window.localStorage) {
    window.localStorage.removeItem(getUserDashboardStorageKey(userId));
  }
}

/**
 * Eksporterer brukerens dashboard til ren JSON-streng for backup/nedlasting
 */
export function exportUserDashboardJson(dashboard: UserDashboardData): string {
  return JSON.stringify(dashboard, null, 2);
}

/**
 * Importerer et dashboard fra en JSON-streng
 */
export function importUserDashboardJson(jsonString: string): UserDashboardData {
  const parsed = JSON.parse(jsonString) as UserDashboardData;
  if (!parsed.userId || !parsed.macroTargets || !parsed.inventoryStockMap) {
    throw new Error('Ugyldig format på eksportert dashboard-JSON');
  }
  return parsed;
}
