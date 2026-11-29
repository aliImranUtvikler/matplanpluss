-- ============================================================================
-- MATPLAN & TILBUDS-RADAR: KOMPLETT SUPABASE SCHEMA (DUAL-MODE & RLS)
-- ============================================================================
-- Dette skriptet kan kjøres i Supabase SQL Editor.
-- Det oppretter både den enkle tabellen (user_dashboards) for direkte nøkkel-verdi synk
-- og den relasjonelle Husstands- & RLS-modellen med sikker samboer-deling.

-- ----------------------------------------------------------------------------
-- 1. EKSISTERENDE TABELL: user_dashboards (Bakoverkompatibel & Dual-Mode)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.user_dashboards (
    user_id TEXT PRIMARY KEY,
    payload JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_user_dashboards_updated_at ON public.user_dashboards(updated_at DESC);

-- Streng RLS på user_dashboards: Kun autentiserte brukere har tilgang (anon er stengt ute).
-- Kjør supabase/lockdown_rls.sql for å installere can_read_user_dashboard / can_write_user_dashboard og ai_usage_log.
REVOKE ALL ON TABLE public.user_dashboards FROM anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.user_dashboards TO authenticated, service_role;
ALTER TABLE public.user_dashboards ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Anon and authenticated can access dashboards by user_id" ON public.user_dashboards;
DROP POLICY IF EXISTS "Authenticated users read own or household dashboards" ON public.user_dashboards;
DROP POLICY IF EXISTS "Authenticated users insert own or household dashboards" ON public.user_dashboards;
DROP POLICY IF EXISTS "Authenticated users update own or household dashboards" ON public.user_dashboards;
DROP POLICY IF EXISTS "Authenticated users delete own dashboards" ON public.user_dashboards;

CREATE POLICY "Authenticated users read own or household dashboards"
  ON public.user_dashboards FOR SELECT TO authenticated
  USING (public.can_read_user_dashboard(user_id, payload));

CREATE POLICY "Authenticated users insert own or household dashboards"
  ON public.user_dashboards FOR INSERT TO authenticated
  WITH CHECK (public.can_write_user_dashboard(user_id, payload));

CREATE POLICY "Authenticated users update own or household dashboards"
  ON public.user_dashboards FOR UPDATE TO authenticated
  USING (public.can_write_user_dashboard(user_id, payload))
  WITH CHECK (public.can_write_user_dashboard(user_id, payload));

CREATE POLICY "Authenticated users delete own dashboards"
  ON public.user_dashboards FOR DELETE TO authenticated
  USING (user_id = public.canonical_user_id_for_email(lower(trim(coalesce(auth.jwt() ->> 'email', '')))));

-- ----------------------------------------------------------------------------
-- 2. HUSSTANDS- & WORKSPACE-MODELL (Strikte RLS-sikrede tabeller)
-- ----------------------------------------------------------------------------

-- Husstander
CREATE TABLE IF NOT EXISTS public.households (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name TEXT NOT NULL DEFAULT 'Vårt Kjøkken',
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL
);

-- Medlemmer i husstand
CREATE TABLE IF NOT EXISTS public.household_members (
    household_id UUID NOT NULL REFERENCES public.households(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    email TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('owner', 'admin', 'member')),
    joined_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    PRIMARY KEY (household_id, user_id)
);

-- Samboer-invitasjoner (6-sifret kode eller epost)
CREATE TABLE IF NOT EXISTS public.household_invites (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    household_id UUID NOT NULL REFERENCES public.households(id) ON DELETE CASCADE,
    invite_code TEXT NOT NULL UNIQUE,
    invited_email TEXT,
    created_by UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    expires_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now() + interval '14 days'),
    used_at TIMESTAMPTZ
);

-- Felles husstands-dashboard (Single Source of Truth for samboere)
CREATE TABLE IF NOT EXISTS public.household_dashboards (
    household_id UUID PRIMARY KEY REFERENCES public.households(id) ON DELETE CASCADE,
    payload JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    updated_by UUID REFERENCES auth.users(id) ON DELETE SET NULL
);

-- Brukerprofiler med pekere til aktiv husstand
CREATE TABLE IF NOT EXISTS public.user_profiles (
    user_id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    email TEXT NOT NULL,
    display_name TEXT,
    avatar_url TEXT,
    active_household_id UUID REFERENCES public.households(id) ON DELETE SET NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

-- ----------------------------------------------------------------------------
-- 3. HJELPEFUNKSJON FOR Å HINDRE REKURSIV RLS-EVALUERING
-- ----------------------------------------------------------------------------
-- SECURITY DEFINER gjør at funksjonen leser household_members som tabelleier
-- og unngår PostgreSQL "infinite recursion detected in policy for relation household_members"
CREATE OR REPLACE FUNCTION public.my_household_ids()
RETURNS SETOF UUID
LANGUAGE sql
SECURITY DEFINER
STABLE
AS $$
  SELECT household_id FROM public.household_members WHERE user_id = auth.uid();
$$;

-- ----------------------------------------------------------------------------
-- 4. ROW LEVEL SECURITY (RLS) POLICIES
-- ----------------------------------------------------------------------------
ALTER TABLE public.households ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.household_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.household_invites ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.household_dashboards ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_profiles ENABLE ROW LEVEL SECURITY;

-- Households policy
DROP POLICY IF EXISTS "Medlemmer har tilgang til sin husstand" ON public.households;
CREATE POLICY "Medlemmer har tilgang til sin husstand"
ON public.households
FOR ALL
TO authenticated
USING (id IN (SELECT public.my_household_ids()))
WITH CHECK (id IN (SELECT public.my_household_ids()));

-- Household members policy (Benytter my_household_ids() for å hindre rekursjon)
DROP POLICY IF EXISTS "Medlemmer kan se andre medlemmer i samme husstand" ON public.household_members;
CREATE POLICY "Medlemmer kan se andre medlemmer i samme husstand"
ON public.household_members
FOR ALL
TO authenticated
USING (household_id IN (SELECT public.my_household_ids()))
WITH CHECK (household_id IN (SELECT public.my_household_ids()));

-- Household invites policy
DROP POLICY IF EXISTS "Medlemmer kan administrere husstandens invitasjoner" ON public.household_invites;
CREATE POLICY "Medlemmer kan administrere husstandens invitasjoner"
ON public.household_invites
FOR ALL
TO authenticated
USING (household_id IN (SELECT public.my_household_ids()))
WITH CHECK (household_id IN (SELECT public.my_household_ids()));

-- Household dashboards policy (Felles data)
DROP POLICY IF EXISTS "Medlemmer kan lese felles dashboard" ON public.household_dashboards;
CREATE POLICY "Medlemmer kan lese felles dashboard"
ON public.household_dashboards
FOR SELECT
TO authenticated
USING (household_id IN (SELECT public.my_household_ids()));

DROP POLICY IF EXISTS "Medlemmer kan oppdatere felles dashboard" ON public.household_dashboards;
CREATE POLICY "Medlemmer kan oppdatere felles dashboard"
ON public.household_dashboards
FOR ALL
TO authenticated
USING (household_id IN (SELECT public.my_household_ids()))
WITH CHECK (household_id IN (SELECT public.my_household_ids()));

-- User profiles policy
DROP POLICY IF EXISTS "Brukere kan administrere egen profil" ON public.user_profiles;
CREATE POLICY "Brukere kan administrere egen profil"
ON public.user_profiles
FOR ALL
TO authenticated
USING (user_id = auth.uid())
WITH CHECK (user_id = auth.uid());

-- ----------------------------------------------------------------------------
-- 5. RPC DATABASE-FUNKSJONER (Sikker eksekvering i skyen)
-- ----------------------------------------------------------------------------

-- Hent eller opprett en privat husstand for den innloggede brukeren
CREATE OR REPLACE FUNCTION public.get_or_create_user_household()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
    v_user_id UUID := auth.uid();
    v_user_email TEXT := auth.jwt() ->> 'email';
    v_user_name TEXT := auth.jwt() ->> 'name';
    v_household_id UUID;
    v_dashboard JSONB;
BEGIN
    IF v_user_id IS NULL THEN
        RAISE EXCEPTION 'Ikke autentisert';
    END IF;

    -- 1. Sjekk aktiv husstand fra profil
    SELECT active_household_id INTO v_household_id
    FROM public.user_profiles
    WHERE user_id = v_user_id;

    -- 2. Sjekk om brukeren er medlem i en eksisterende husstand
    IF v_household_id IS NULL THEN
        SELECT household_id INTO v_household_id
        FROM public.household_members
        WHERE user_id = v_user_id
        LIMIT 1;
    END IF;

    -- 3. Hvis ingen husstand finnes, opprett ny privat husstand
    IF v_household_id IS NULL THEN
        INSERT INTO public.households (name, created_by)
        VALUES (COALESCE(v_user_name, 'Min') || 's Kjøkken', v_user_id)
        RETURNING id INTO v_household_id;

        INSERT INTO public.household_members (household_id, user_id, email, role)
        VALUES (v_household_id, v_user_id, COALESCE(v_user_email, ''), 'owner');

        -- Rent, tomt start-dashboard for den nye private brukeren (ingen forhåndsutfylte 41 varer)
        v_dashboard := jsonb_build_object(
            'householdId', v_household_id::text,
            'updatedAt', timezone('utc'::text, now()),
            'macroTargets', jsonb_build_object(
                'minProteinGrams', 45,
                'maxProteinGrams', 55,
                'maxKcal', 750,
                'targetCarbDryWeightGrams', 80,
                'servings', 2,
                'minPlantCount', 6,
                'dietaryNote', 'Mitt private kjøkken'
            ),
            'inventoryStockMap', '{}'::jsonb,
            'customInventoryItems', '[]'::jsonb,
            'inventoryInitialized', true,
            'checkedShoppingItemIds', '[]'::jsonb,
            'preferredLocation', jsonb_build_object(
                'label', 'Oslo Sentrum',
                'lat', 59.9139,
                'lng', 10.7522,
                'travelMode', 'WALKING'
            ),
            'chefModes', jsonb_build_object(
                'focusOffers', true,
                'prioritizePantry', true,
                'budgetLevel', 'NORMAL',
                'cookingStyle', 'VARMT_OG_KRAFTIG'
            )
        );

        INSERT INTO public.household_dashboards (household_id, payload, updated_by)
        VALUES (v_household_id, v_dashboard, v_user_id);
    END IF;

    -- 4. Opprett/oppdater profil
    INSERT INTO public.user_profiles (user_id, email, display_name, active_household_id, updated_at)
    VALUES (v_user_id, COALESCE(v_user_email, ''), v_user_name, v_household_id, timezone('utc'::text, now()))
    ON CONFLICT (user_id) DO UPDATE
    SET active_household_id = v_household_id, updated_at = timezone('utc'::text, now());

    -- 5. Hent payload
    SELECT payload INTO v_dashboard
    FROM public.household_dashboards
    WHERE household_id = v_household_id;

    RETURN jsonb_build_object(
        'householdId', v_household_id::text,
        'dashboard', v_dashboard
    );
END;
$$;

-- Opprett en samboer-invitasjon med 6-sifret kode
CREATE OR REPLACE FUNCTION public.create_household_invite(p_invite_code TEXT, p_invited_email TEXT DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
    v_user_id UUID := auth.uid();
    v_household_id UUID;
    v_clean_code TEXT := upper(trim(p_invite_code));
    v_invite_id UUID;
BEGIN
    IF v_user_id IS NULL THEN
        RAISE EXCEPTION 'Ikke autentisert';
    END IF;

    -- Hent brukerens aktive husstand
    SELECT active_household_id INTO v_household_id
    FROM public.user_profiles
    WHERE user_id = v_user_id;

    IF v_household_id IS NULL THEN
        SELECT household_id INTO v_household_id
        FROM public.household_members
        WHERE user_id = v_user_id
        LIMIT 1;
    END IF;

    IF v_household_id IS NULL THEN
        RAISE EXCEPTION 'Du har ingen aktiv husstand å invitere til.';
    END IF;

    -- Slett eventuelle gamle utløpte invitasjoner med samme kode
    DELETE FROM public.household_invites WHERE upper(invite_code) = v_clean_code;

    INSERT INTO public.household_invites (household_id, invite_code, invited_email, created_by)
    VALUES (v_household_id, v_clean_code, NULLIF(trim(p_invited_email), ''), v_user_id)
    RETURNING id INTO v_invite_id;

    RETURN jsonb_build_object(
        'success', true,
        'inviteId', v_invite_id,
        'inviteCode', v_clean_code,
        'householdId', v_household_id::text
    );
END;
$$;

-- Koble til samboers husstand med invitasjonskode
CREATE OR REPLACE FUNCTION public.join_household_by_code(p_invite_code TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
    v_user_id UUID := auth.uid();
    v_user_email TEXT := auth.jwt() ->> 'email';
    v_household_id UUID;
    v_invite RECORD;
    v_dashboard JSONB;
BEGIN
    IF v_user_id IS NULL THEN
        RAISE EXCEPTION 'Ikke autentisert';
    END IF;

    SELECT * INTO v_invite
    FROM public.household_invites
    WHERE upper(invite_code) = upper(trim(p_invite_code))
      AND (used_at IS NULL)
      AND (expires_at > timezone('utc'::text, now()))
    LIMIT 1;

    IF v_invite IS NULL THEN
        RAISE EXCEPTION 'Ugyldig eller utløpt invitasjonskode.';
    END IF;

    v_household_id := v_invite.household_id;

    -- Legg til brukeren som medlem
    INSERT INTO public.household_members (household_id, user_id, email, role)
    VALUES (v_household_id, v_user_id, COALESCE(v_user_email, ''), 'member')
    ON CONFLICT (household_id, user_id) DO NOTHING;

    -- Marker invitasjonen som brukt
    UPDATE public.household_invites
    SET used_at = timezone('utc'::text, now())
    WHERE id = v_invite.id;

    -- Oppdater aktiv husstand for brukeren
    UPDATE public.user_profiles
    SET active_household_id = v_household_id, updated_at = timezone('utc'::text, now())
    WHERE user_id = v_user_id;

    -- Hent det felles dashboardet
    SELECT payload INTO v_dashboard
    FROM public.household_dashboards
    WHERE household_id = v_household_id;

    RETURN jsonb_build_object(
        'success', true,
        'householdId', v_household_id::text,
        'dashboard', v_dashboard
    );
END;
$$;

-- Forlat husstand (tilbake til en ny privat husstand)
CREATE OR REPLACE FUNCTION public.leave_household()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
    v_user_id UUID := auth.uid();
    v_current_household_id UUID;
    v_new_household_id UUID;
    v_dashboard JSONB;
BEGIN
    IF v_user_id IS NULL THEN
        RAISE EXCEPTION 'Ikke autentisert';
    END IF;

    SELECT active_household_id INTO v_current_household_id
    FROM public.user_profiles
    WHERE user_id = v_user_id;

    IF v_current_household_id IS NOT NULL THEN
        DELETE FROM public.household_members
        WHERE household_id = v_current_household_id AND user_id = v_user_id;
    END IF;

    -- Opprett en ny separat privat husstand
    INSERT INTO public.households (name, created_by)
    VALUES ('Mitt Kjøkken (Privat)', v_user_id)
    RETURNING id INTO v_new_household_id;

    INSERT INTO public.household_members (household_id, user_id, email, role)
    VALUES (v_new_household_id, v_user_id, COALESCE(auth.jwt() ->> 'email', ''), 'owner');

    v_dashboard := jsonb_build_object(
        'householdId', v_new_household_id::text,
        'updatedAt', timezone('utc'::text, now()),
        'macroTargets', jsonb_build_object('minProteinGrams', 45, 'maxProteinGrams', 55, 'maxKcal', 750, 'servings', 2),
        'inventoryStockMap', '{}'::jsonb,
        'customInventoryItems', '[]'::jsonb,
        'inventoryInitialized', true,
        'checkedShoppingItemIds', '[]'::jsonb
    );

    INSERT INTO public.household_dashboards (household_id, payload, updated_by)
    VALUES (v_new_household_id, v_dashboard, v_user_id);

    UPDATE public.user_profiles
    SET active_household_id = v_new_household_id, updated_at = timezone('utc'::text, now())
    WHERE user_id = v_user_id;

    RETURN jsonb_build_object(
        'success', true,
        'newHouseholdId', v_new_household_id::text,
        'dashboard', v_dashboard
    );
END;
$$;
