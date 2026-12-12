DO $$ BEGIN
  IF to_regclass('party_messages') IS NOT NULL THEN DELETE FROM "party_messages"; END IF;
  IF to_regclass('party_invites') IS NOT NULL THEN DELETE FROM "party_invites"; END IF;
  IF to_regclass('party_members') IS NOT NULL THEN DELETE FROM "party_members"; END IF;
  IF to_regclass('parties') IS NOT NULL THEN DELETE FROM "parties"; END IF;
END $$;
