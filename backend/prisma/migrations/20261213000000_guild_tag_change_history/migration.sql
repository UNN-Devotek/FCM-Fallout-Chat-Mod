-- Guild tags may change up to 3 times in any rolling 30-day window. Keep the
-- recent change times; tag_changed_at stays as the latest change.
-- Idempotent: baseline-migrations.sh runs `prisma db push` first, which already
-- adds the column, and then only records this migration as applied. The service
-- counts a guild's tag_changed_at as one change when the history is empty, so the
-- backfill below is a convenience, not required for correctness.
ALTER TABLE "guilds" ADD COLUMN IF NOT EXISTS "tag_change_times" TIMESTAMPTZ(6)[] DEFAULT ARRAY[]::TIMESTAMPTZ(6)[];

UPDATE "guilds"
SET "tag_change_times" = ARRAY["tag_changed_at"]
WHERE "tag_changed_at" IS NOT NULL AND coalesce(cardinality("tag_change_times"), 0) = 0;
