// Turns "the database has not been upgraded" errors into an instruction a human can follow.
export interface DbErr { code?: string | null; message?: string | null }
/** PGRST205 / 42P01 (relation missing) or PGRST202 / 42883 (function missing): a migration has not been run. */
export const isSchemaMissing = (e: DbErr | null | undefined) =>
  !!e && (['PGRST205', '42P01', 'PGRST202', '42883'].includes(e.code ?? '') || /schema cache|does not exist|could not find the (table|function)/i.test(e.message ?? ''));
export const MIGRATION_HELP =
  'The database has not been upgraded to the version this app needs. In Supabase, open the SQL Editor and run the missing migration file(s) from supabase/migrations/, in numeric order (see docs/DEPLOYMENT.md, "Upgrading"). If you already ran it, run:  notify pgrst, \'reload schema\';';
export const friendlyDbError = (e: DbErr) => (isSchemaMissing(e) ? MIGRATION_HELP : e.message ?? 'Unknown database error');
