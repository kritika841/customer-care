"use client";

import SupportPanel from "./SupportPanel";

export default function SupportDashboard({
  userId = "",
  userLabel,
  userEmail,
  userRole,
  isAdmin,
  initialView = "tickets",
  initialQuery = "",
}: {
  userId?: string;
  userLabel: string;
  userEmail: string;
  userRole: string;
  isAdmin: boolean;
  initialView?: "tickets" | "queue" | "comments" | "delays" | "calls" | "security" | "ai" | "insights" | "settings" | "logs" | "users";
  initialQuery?: string;
}) {
  return (
    <SupportPanel
      active={true}
      isAdmin={isAdmin}
      userId={userId}
      userLabel={userLabel}
      userEmail={userEmail}
      userRole={userRole}
      initialView={initialView}
      initialQuery={initialQuery}
    />
  );
}
