import SupportDashboard from "./SupportDashboard";
import { isAdmin, isSupportManager, requirePageUser } from "../lib/auth/access";

export const dynamic = "force-dynamic";

export default async function Home({
  searchParams,
}: {
  searchParams?: Promise<{ view?: string; q?: string }>;
}) {
  const user = await requirePageUser();
  const params = (await searchParams) || {};
  const admin = isAdmin(user);
  const canManage = isSupportManager(user);
  const initialView =
    params.view === "queue"
      ? "queue"
      : params.view === "comments"
        ? "comments"
        : params.view === "delays"
          ? "delays"
          : params.view === "calls"
            ? "calls"
            : canManage && params.view === "security"
              ? "security"
              : canManage && params.view === "ai"
                ? "ai"
                : canManage && params.view === "insights"
                  ? "insights"
                  : canManage && params.view === "settings"
                    ? "settings"
                    : canManage && params.view === "logs"
                      ? "logs"
                      : admin && params.view === "users"
                        ? "users"
                        : "tickets";

  return (
    <SupportDashboard
      userId={user.id}
      userLabel={user.name}
      userEmail={user.email}
      userRole={user.role}
      isAdmin={admin}
      initialView={initialView}
      initialQuery={typeof params.q === "string" ? params.q : ""}
    />
  );
}
