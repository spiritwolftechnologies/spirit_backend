-- Run this against an existing database before `npm run prisma:push`.
-- It preserves all onboarding JSON while changing the profile key from userId
-- to an independent id so each workspace can have its own profile.
BEGIN;

ALTER TABLE onboarding_profiles ADD COLUMN IF NOT EXISTS id TEXT;
UPDATE onboarding_profiles SET id = gen_random_uuid()::text WHERE id IS NULL;
ALTER TABLE onboarding_profiles ALTER COLUMN id SET NOT NULL;

DO $$
DECLARE primary_key_name TEXT;
BEGIN
  SELECT constraint_name INTO primary_key_name
  FROM information_schema.table_constraints
  WHERE table_schema = current_schema()
    AND table_name = 'onboarding_profiles'
    AND constraint_type = 'PRIMARY KEY';
  IF primary_key_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE onboarding_profiles DROP CONSTRAINT %I', primary_key_name);
  END IF;
END $$;

ALTER TABLE onboarding_profiles ADD CONSTRAINT onboarding_profiles_pkey PRIMARY KEY (id);
ALTER TABLE onboarding_profiles ADD COLUMN IF NOT EXISTS workspace_id TEXT;
COMMIT;
