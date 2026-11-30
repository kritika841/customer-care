// Reports names only; never prints credentials.
const aiProvider = (process.env.AI_PROVIDER || "").trim().toLowerCase();
const aiKeys =
  aiProvider === "anthropic"
    ? ["ANTHROPIC_API_KEY"]
    : aiProvider === "gemini"
      ? ["GEMINI_API_KEY"]
      : ["ANTHROPIC_API_KEY | GEMINI_API_KEY"];

const groups: Record<string, string[]> = {
  Database: ["SUPABASE_DB_URL"],
  Authentication: ["SESSION_SECRET", "NEXT_PUBLIC_APP_URL"],
  Gmail: [
    "SUPPORT_MAILBOX",
    "GOOGLE_CLIENT_ID",
    "GOOGLE_CLIENT_SECRET",
    "GOOGLE_REDIRECT_URI",
    "SUPPORT_TOKEN_KEY",
  ],
  Meta: ["META_APP_SECRET", "META_WEBHOOK_VERIFY_TOKEN", "META_SYSTEM_USER_TOKEN"],
  AI: aiKeys,
  Notifications: [
    "GMAIL_PUBSUB_TOPIC",
    "GMAIL_PUSH_SERVICE_ACCOUNT",
    "GMAIL_PUSH_AUDIENCE",
    "CRON_SECRET",
  ],
};

function isValidTokenKey(raw: string | undefined): boolean {
  const v = (raw || "").trim();
  if (!v) return false;
  if (/^[0-9a-f]{64}$/i.test(v)) return true;
  try {
    return Buffer.from(v, "base64").length === 32;
  } catch {
    return false;
  }
}

let missingCount = 0;
for (const [group, names] of Object.entries(groups)) {
  console.log(group);
  for (const name of names) {
    const present =
      name === "SUPABASE_DB_URL"
        ? Boolean(
            process.env.SUPABASE_DB_URL ||
              process.env.DATABASE_URL ||
              process.env.POSTGRES_URL
          )
        : name === "SESSION_SECRET"
          ? Boolean(process.env.SESSION_SECRET && process.env.SESSION_SECRET.length >= 32)
          : name === "SUPPORT_TOKEN_KEY"
            ? isValidTokenKey(process.env.SUPPORT_TOKEN_KEY)
            : name === "SUPPORT_MAILBOX"
              ? true
              : name === "ANTHROPIC_API_KEY | GEMINI_API_KEY"
                ? Boolean(process.env.ANTHROPIC_API_KEY || process.env.GEMINI_API_KEY)
                : Boolean(process.env[name]);
    if (!present) missingCount++;
    console.log(`  ${present ? "READY" : "MISSING"} ${name}`);
  }
}
const liveOutbound = process.env.AI_LIVE_OUTBOUND_ENABLED === "true";
console.log("LaunchGate");
console.log(
  `  ${liveOutbound ? "LIVE_AUTO_ENABLED" : "SAFE_MODE (AI_LIVE_OUTBOUND_ENABLED=false)"}`,
);
if (missingCount > 0) {
  process.exitCode = 1;
}
