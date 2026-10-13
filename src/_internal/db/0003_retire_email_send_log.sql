-- `email_send_log` shipped in the app's own migrations (`db/0001_green_thena.sql`) for a
-- `sendEmail()` that was never built, so no platform code ever wrote to it. The platform no longer
-- ships it: new apps never get it, and this drops it from existing ones. The one exception to "a
-- platform migration never references an app table": the table was the platform's to begin with.
-- An app that wrote rows to it made the table its own, so a non-empty one stays.
-- Two IFs, not one AND: PL/pgSQL plans a condition whole, and the SELECT can't be planned on a
-- database that never had the table.
DO $$
BEGIN
  IF to_regclass('public.email_send_log') IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM public.email_send_log) THEN
      DROP TABLE "email_send_log";
    END IF;
  END IF;
END $$;
