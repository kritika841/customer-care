import { operationsDb } from "../lib/operations/schema";
try {
  const db = await operationsDb();
  const { results } = await db
    .prepare(
      "SELECT tablename,rowsecurity FROM pg_tables WHERE schemaname='public' AND tablename LIKE 'support_%' ORDER BY tablename"
    )
    .all();
  console.log(JSON.stringify({ ok: true, security: results }));
} catch (e) {
  console.error(
    "Could not apply customer support schema:",
    e instanceof Error ? e.message : "Database unavailable"
  );
  process.exitCode = 1;
}
