-- Guild system (replaces parties). Additive and idempotent: hosted startup runs
-- `prisma db push` first, which already creates these objects, then records this
-- migration as applied. Every statement must therefore be safe to re-run.

DO $$ BEGIN
  CREATE TYPE "guild_rank" AS ENUM ('master', 'officer', 'member');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "guild_recruitment" AS ENUM ('open', 'apply', 'invite');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS "guilds" (
  "id"                   UUID NOT NULL DEFAULT gen_random_uuid(),
  "name"                 TEXT NOT NULL,
  "name_normalized"      TEXT,
  "tag"                  TEXT,
  "tag_normalized"       TEXT,
  "color_preset_id"      TEXT NOT NULL,
  "description"          TEXT,
  "motd"                 TEXT,
  "emblem_url"           TEXT,
  "recruitment"          "guild_recruitment" NOT NULL DEFAULT 'open',
  "max_members"          INTEGER NOT NULL DEFAULT 50,
  "master_id"            UUID,
  "member_count"         INTEGER NOT NULL DEFAULT 0,
  "active_members_7d"    INTEGER NOT NULL DEFAULT 0,
  "messages_7d"          INTEGER NOT NULL DEFAULT 0,
  "activity_score"       INTEGER NOT NULL DEFAULT 0,
  "activity_computed_at" TIMESTAMPTZ(6),
  "tag_changed_at"       TIMESTAMPTZ(6),
  "last_message_at"      TIMESTAMPTZ(6),
  "disbanded_at"         TIMESTAMPTZ(6),
  "created_at"           TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"           TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "guilds_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "guilds_name_normalized_key" ON "guilds"("name_normalized");
CREATE UNIQUE INDEX IF NOT EXISTS "guilds_tag_normalized_key" ON "guilds"("tag_normalized");
CREATE INDEX IF NOT EXISTS "guilds_disbanded_at_activity_score_idx" ON "guilds"("disbanded_at", "activity_score" DESC);
CREATE INDEX IF NOT EXISTS "guilds_master_id_idx" ON "guilds"("master_id");

CREATE TABLE IF NOT EXISTS "guild_members" (
  "id"             UUID NOT NULL DEFAULT gen_random_uuid(),
  "guild_id"       UUID NOT NULL,
  "user_id"        UUID NOT NULL,
  "rank"           "guild_rank" NOT NULL DEFAULT 'member',
  "joined_at"      TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "last_active_at" TIMESTAMPTZ(6),
  CONSTRAINT "guild_members_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "guild_members_user_id_key" ON "guild_members"("user_id");
CREATE INDEX IF NOT EXISTS "guild_members_guild_id_rank_idx" ON "guild_members"("guild_id", "rank");

CREATE TABLE IF NOT EXISTS "guild_invites" (
  "id"           UUID NOT NULL DEFAULT gen_random_uuid(),
  "guild_id"     UUID NOT NULL,
  "invitee_id"   UUID NOT NULL,
  "inviter_id"   UUID NOT NULL,
  "status"       TEXT NOT NULL DEFAULT 'pending',
  "created_at"   TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "responded_at" TIMESTAMPTZ(6),
  CONSTRAINT "guild_invites_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "guild_invites_guild_id_invitee_id_key" ON "guild_invites"("guild_id", "invitee_id");
CREATE INDEX IF NOT EXISTS "guild_invites_invitee_id_status_idx" ON "guild_invites"("invitee_id", "status");
CREATE INDEX IF NOT EXISTS "guild_invites_status_created_at_idx" ON "guild_invites"("status", "created_at");

CREATE TABLE IF NOT EXISTS "guild_applications" (
  "id"             UUID NOT NULL DEFAULT gen_random_uuid(),
  "guild_id"       UUID NOT NULL,
  "applicant_id"   UUID NOT NULL,
  "message"        TEXT,
  "status"         TEXT NOT NULL DEFAULT 'pending',
  "reviewed_by_id" UUID,
  "created_at"     TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "responded_at"   TIMESTAMPTZ(6),
  CONSTRAINT "guild_applications_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "guild_applications_guild_id_applicant_id_key" ON "guild_applications"("guild_id", "applicant_id");
CREATE INDEX IF NOT EXISTS "guild_applications_applicant_id_status_idx" ON "guild_applications"("applicant_id", "status");
CREATE INDEX IF NOT EXISTS "guild_applications_guild_id_status_idx" ON "guild_applications"("guild_id", "status");
CREATE INDEX IF NOT EXISTS "guild_applications_status_created_at_idx" ON "guild_applications"("status", "created_at");

CREATE TABLE IF NOT EXISTS "guild_messages" (
  "id"         UUID NOT NULL DEFAULT gen_random_uuid(),
  "guild_id"   UUID NOT NULL,
  "user_id"    UUID NOT NULL,
  "username"   TEXT NOT NULL,
  "content"    TEXT NOT NULL,
  "source"     TEXT NOT NULL DEFAULT 'guild',
  "is_deleted" BOOLEAN NOT NULL DEFAULT false,
  "edited_at"  TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "guild_messages_pkey" PRIMARY KEY ("id", "created_at")
);
CREATE INDEX IF NOT EXISTS "guild_messages_guild_id_created_at_idx" ON "guild_messages"("guild_id", "created_at" DESC);
CREATE INDEX IF NOT EXISTS "guild_messages_user_id_created_at_idx" ON "guild_messages"("user_id", "created_at" DESC);

CREATE TABLE IF NOT EXISTS "guild_name_holds" (
  "id"              UUID NOT NULL DEFAULT gen_random_uuid(),
  "name_normalized" TEXT,
  "tag_normalized"  TEXT,
  "guild_id"        UUID,
  "released_at"     TIMESTAMPTZ(6) NOT NULL,
  "created_at"      TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "guild_name_holds_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "guild_name_holds_name_normalized_idx" ON "guild_name_holds"("name_normalized");
CREATE INDEX IF NOT EXISTS "guild_name_holds_tag_normalized_idx" ON "guild_name_holds"("tag_normalized");
CREATE INDEX IF NOT EXISTS "guild_name_holds_released_at_idx" ON "guild_name_holds"("released_at");

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'guilds_master_id_fkey') THEN
    ALTER TABLE "guilds" ADD CONSTRAINT "guilds_master_id_fkey"
      FOREIGN KEY ("master_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'guild_members_guild_id_fkey') THEN
    ALTER TABLE "guild_members" ADD CONSTRAINT "guild_members_guild_id_fkey"
      FOREIGN KEY ("guild_id") REFERENCES "guilds"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'guild_members_user_id_fkey') THEN
    ALTER TABLE "guild_members" ADD CONSTRAINT "guild_members_user_id_fkey"
      FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'guild_invites_guild_id_fkey') THEN
    ALTER TABLE "guild_invites" ADD CONSTRAINT "guild_invites_guild_id_fkey"
      FOREIGN KEY ("guild_id") REFERENCES "guilds"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'guild_invites_invitee_id_fkey') THEN
    ALTER TABLE "guild_invites" ADD CONSTRAINT "guild_invites_invitee_id_fkey"
      FOREIGN KEY ("invitee_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'guild_invites_inviter_id_fkey') THEN
    ALTER TABLE "guild_invites" ADD CONSTRAINT "guild_invites_inviter_id_fkey"
      FOREIGN KEY ("inviter_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'guild_applications_guild_id_fkey') THEN
    ALTER TABLE "guild_applications" ADD CONSTRAINT "guild_applications_guild_id_fkey"
      FOREIGN KEY ("guild_id") REFERENCES "guilds"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'guild_applications_applicant_id_fkey') THEN
    ALTER TABLE "guild_applications" ADD CONSTRAINT "guild_applications_applicant_id_fkey"
      FOREIGN KEY ("applicant_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'guild_applications_reviewed_by_id_fkey') THEN
    ALTER TABLE "guild_applications" ADD CONSTRAINT "guild_applications_reviewed_by_id_fkey"
      FOREIGN KEY ("reviewed_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'guild_messages_user_id_fkey') THEN
    ALTER TABLE "guild_messages" ADD CONSTRAINT "guild_messages_user_id_fkey"
      FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'guild_messages_guild_id_fkey') THEN
    ALTER TABLE "guild_messages" ADD CONSTRAINT "guild_messages_guild_id_fkey"
      FOREIGN KEY ("guild_id") REFERENCES "guilds"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
