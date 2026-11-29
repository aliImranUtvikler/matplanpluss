-- ============================================================================
-- MATPLAN & TILBUDS-RADAR: FULL SIKKERHETSLÅS (RLS & AI RATE-LIMIT LOG)
-- ============================================================================
-- Lim inn og kjør hele dette skriptet i Supabase Dashboard -> SQL Editor.
-- Krever at Google Provider er aktivert under Authentication -> Providers -> Google.

-- ----------------------------------------------------------------------------
-- 1. TABELL FOR PERSISTENT AI RATE-LIMITING (kun service_role / Edge Function)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.ai_usage_log (
  id BIGSERIAL PRIMARY KEY,
  user_email TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_ai_usage_log_email_time
  ON public.ai_usage_log (user_email, created_at DESC);

ALTER TABLE public.ai_usage_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.ai_usage_log FROM anon, authenticated;

-- ----------------------------------------------------------------------------
-- 2. KANONISK BRUKER-ID HELPER (matcher getCanonicalUserId i klienten)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.canonical_user_id_for_email(p_email TEXT)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT 'user_' || trim(both '_' from regexp_replace(lower(trim(coalesce(p_email, ''))), '[^a-z0-9]+', '_', 'g'));
$$;

-- ----------------------------------------------------------------------------
-- 3. SECURITY DEFINER RLS-HJELPERE FOR public.user_dashboards
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.can_read_user_dashboard(p_user_id TEXT, p_payload JSONB)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = public, pg_temp
AS $$
DECLARE
  v_email TEXT := lower(trim(coalesce(auth.jwt() ->> 'email', '')));
BEGIN
  IF v_email = '' THEN
    RETURN FALSE;
  END IF;

  -- Egen privat dashboard-rad
  IF p_user_id = public.canonical_user_id_for_email(v_email) THEN
    RETURN TRUE;
  END IF;

  -- Felles husstandsrad (household_*)
  IF p_user_id LIKE 'household_%' THEN
    IF EXISTS (
      SELECT 1
      FROM jsonb_array_elements_text(coalesce(p_payload -> 'household' -> 'memberEmails', '[]'::jsonb)) AS m(email)
      WHERE lower(trim(m.email)) = v_email
    ) THEN
      RETURN TRUE;
    END IF;

    IF EXISTS (
      SELECT 1
      FROM public.user_dashboards d
      CROSS JOIN LATERAL jsonb_array_elements_text(coalesce(d.payload -> 'household' -> 'memberEmails', '[]'::jsonb)) AS m(email)
      WHERE d.user_id = p_user_id
        AND lower(trim(m.email)) = v_email
    ) THEN
      RETURN TRUE;
    END IF;

    IF EXISTS (
      SELECT 1
      FROM public.user_dashboards inv
      WHERE (inv.user_id LIKE 'invite_HUS-%' OR inv.user_id = 'invite_email_' || v_email)
        AND inv.updated_at > now() - interval '7 days'
        AND inv.payload ->> 'householdId' = p_user_id
    ) THEN
      RETURN TRUE;
    END IF;

    RETURN FALSE;
  END IF;

  -- E-post-invitasjonsrad: lesbar for mottaker og oppretter
  IF p_user_id = 'invite_email_' || v_email THEN
    RETURN TRUE;
  END IF;

  IF p_user_id LIKE 'invite_email_%'
     AND lower(trim(coalesce(p_payload ->> 'createdByEmail', ''))) = v_email THEN
    RETURN TRUE;
  END IF;

  -- Kode-invitasjonsrad: lesbar for authenticated når den er fersk (< 7 dager)
  IF p_user_id LIKE 'invite_HUS-%' THEN
    RETURN EXISTS (
      SELECT 1
      FROM public.user_dashboards d
      WHERE d.user_id = p_user_id
        AND d.updated_at > now() - interval '7 days'
    );
  END IF;

  RETURN FALSE;
END;
$$;

CREATE OR REPLACE FUNCTION public.can_write_user_dashboard(p_user_id TEXT, p_payload JSONB)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = public, pg_temp
AS $$
DECLARE
  v_email TEXT := lower(trim(coalesce(auth.jwt() ->> 'email', '')));
BEGIN
  IF v_email = '' THEN
    RETURN FALSE;
  END IF;

  -- Egen privat dashboard-rad
  IF p_user_id = public.canonical_user_id_for_email(v_email) THEN
    RETURN TRUE;
  END IF;

  -- Felles husstandsrad (household_*)
  IF p_user_id LIKE 'household_%' THEN
    IF EXISTS (
      SELECT 1
      FROM jsonb_array_elements_text(coalesce(p_payload -> 'household' -> 'memberEmails', '[]'::jsonb)) AS m(email)
      WHERE lower(trim(m.email)) = v_email
    ) THEN
      RETURN TRUE;
    END IF;

    IF EXISTS (
      SELECT 1
      FROM public.user_dashboards d
      CROSS JOIN LATERAL jsonb_array_elements_text(coalesce(d.payload -> 'household' -> 'memberEmails', '[]'::jsonb)) AS m(email)
      WHERE d.user_id = p_user_id
        AND lower(trim(m.email)) = v_email
    ) THEN
      RETURN TRUE;
    END IF;

    IF EXISTS (
      SELECT 1
      FROM public.user_dashboards inv
      WHERE (inv.user_id LIKE 'invite_HUS-%' OR inv.user_id = 'invite_email_' || v_email)
        AND inv.updated_at > now() - interval '7 days'
        AND inv.payload ->> 'householdId' = p_user_id
    ) THEN
      RETURN TRUE;
    END IF;

    RETURN FALSE;
  END IF;

  -- Invitasjonsrader (kode eller e-post): kun skrivbar for oppretter
  IF p_user_id LIKE 'invite_email_%' OR p_user_id LIKE 'invite_HUS-%' THEN
    IF lower(trim(coalesce(p_payload ->> 'createdByEmail', ''))) <> v_email THEN
      RETURN FALSE;
    END IF;

    RETURN NOT EXISTS (
      SELECT 1
      FROM public.user_dashboards d
      WHERE d.user_id = p_user_id
        AND lower(trim(coalesce(d.payload ->> 'createdByEmail', ''))) <> ''
        AND lower(trim(d.payload ->> 'createdByEmail')) <> v_email
    );
  END IF;

  RETURN FALSE;
END;
$$;

-- ----------------------------------------------------------------------------
-- 4. STENG anon 100 % UTE FRA public.user_dashboards OG AKTIVER STRIKT RLS
-- ----------------------------------------------------------------------------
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

NOTIFY pgrst, 'reload schema';
