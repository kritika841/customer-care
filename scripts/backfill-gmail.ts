// One-shot CLI backfill for Gmail history (inbound + outbound threads).
// Usage: node --env-file=.env.local --import tsx scripts/backfill-gmail.ts --days=180
import {
  DEFAULT_GMAIL_IMPORT_DAYS,
  startGmailBackfill,
  syncMailbox,
} from "../lib/operations/gmail";
import { mailbox } from "../lib/operations/support";

function parseDaysArg(argv: string[]): number {
  for (const arg of argv) {
    if (arg.startsWith("--days=")) {
      const parsed = Number(arg.slice("--days=".length));
      if (Number.isFinite(parsed) && parsed >= 1 && parsed <= 730) {
        return Math.floor(parsed);
      }
    }
  }
  return DEFAULT_GMAIL_IMPORT_DAYS;
}

async function main() {
  const days = parseDaysArg(process.argv.slice(2));
  console.log(`Starting Gmail backfill for ${mailbox()} (past ${days} days)...`);

  let totalImported = 0;
  let totalPages = 0;

  const first = await startGmailBackfill({
    days,
    maxPages: 10,
    timeBudgetMs: 180_000,
  });
  totalImported += Number(first.imported || 0);
  totalPages += Number(first.pagesProcessed || 0);
  console.log(
    `[batch 1] since=${first.importSince} imported=${first.imported || 0} pages=${first.pagesProcessed || 0} complete=${Boolean(first.importComplete)}`,
  );

  let batch = 2;
  let hasMore = Boolean(first.hasMore);
  while (hasMore) {
    const next = await syncMailbox({
      maxPages: 10,
      timeBudgetMs: 180_000,
    });
    if (next.busy) {
      console.log("Mailbox sync lock is currently held by another process; retrying in 5s...");
      await new Promise((r) => setTimeout(r, 5000));
      continue;
    }
    totalImported += Number(next.imported || 0);
    totalPages += Number(next.pagesProcessed || 0);
    hasMore = Boolean(next.hasMore);
    console.log(
      `[batch ${batch}] imported=${next.imported || 0} pages=${next.pagesProcessed || 0} complete=${Boolean(next.importComplete)}`,
    );
    batch++;
  }

  console.log(
    `Backfill complete for ${mailbox()}: ${totalImported} thread(s) processed across ${totalPages} page(s).`,
  );
  process.exit(0);
}

main().catch((err) => {
  console.error("Gmail backfill failed:", err instanceof Error ? err.message : err);
  process.exit(1);
});
