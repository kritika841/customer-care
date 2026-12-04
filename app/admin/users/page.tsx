import { requirePageAdmin } from "../../../lib/auth/access";
import SupportDashboard from "../../SupportDashboard";

export const dynamic = "force-dynamic";

export default async function UsersPage() {
  const user = await requirePageAdmin();
  return (
    <SupportDashboard
      userId={user.id}
      userLabel={user.name}
      userEmail={user.email}
      userRole={user.role}
      isAdmin={true}
      initialView="users"
    />
  );
}
