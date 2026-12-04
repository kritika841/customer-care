import { logActivity, withRequestDatabase } from "../../../../../lib/database";
import { errorResponse, HttpError } from "../../../../../lib/http";
import { access, manager } from "../../../../../lib/operations/access";
import {
  buildDelayedOrdersCsv,
  buildDelayedOrdersXlsx,
  getDelayedOrdersReport,
} from "../../../../../lib/operations/delayed-orders";
import { operationsDb } from "../../../../../lib/operations/schema";

export const dynamic = "force-dynamic";

export async function GET(r: Request) {
  return withRequestDatabase(async () => {
    try {
      const u = await access(r, "support");
      if (!manager(u)) {
        throw new HttpError(403, "Manager access required to export delayed orders");
      }
      const url = new URL(r.url);
      const format = (url.searchParams.get("format") || "xlsx").toLowerCase();
      const minDays = Number(url.searchParams.get("minDays") || 7);
      const lookbackParam = url.searchParams.get("lookbackDays");
      const lookbackDays =
        lookbackParam === "0" || lookbackParam === "all"
          ? 0
          : Number(lookbackParam || 60);
      const aggregator = url.searchParams.get("aggregator") || "all";
      const courier = url.searchParams.get("courier") || "all";
      const status = url.searchParams.get("status") || "all";
      const includeRtoAndLost = url.searchParams.get("includeRtoAndLost") === "1";
      const onlyWithTicket = url.searchParams.get("onlyWithTicket") === "1";
      const search = url.searchParams.get("q") || "";
      const idsParam = (url.searchParams.get("ids") || "").trim();
      const ids = idsParam
        ? idsParam
            .split(",")
            .map((v) => Number(v.trim()))
            .filter((n) => Number.isFinite(n))
        : undefined;

      const report = await getDelayedOrdersReport(u, {
        minDays,
        lookbackDays,
        aggregator,
        courier,
        status,
        includeRtoAndLost,
        onlyWithTicket,
        search,
        ids,
      });

      const db = await operationsDb();
      await logActivity(
        db,
        "support",
        "delayed_orders_exported",
        `Exported ${report.orders.length} delayed order(s) (>= ${report.filters.minDays}d) as ${format.toUpperCase()}`,
        {
          format,
          count: report.orders.length,
          minDays: report.filters.minDays,
          aggregator: report.filters.aggregator,
          courier: report.filters.courier,
        },
        "info",
        { id: u.id, name: u.name || u.email, role: u.role },
      ).catch(() => null);

      const dateSlug = new Date().toISOString().slice(0, 10);
      const aggSlug =
        report.filters.aggregator !== "all"
          ? `-${report.filters.aggregator.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`
          : "";
      const baseFilename = `satmi-delayed-orders${aggSlug}-${report.filters.minDays}d-${dateSlug}`;

      if (format === "csv") {
        const csv = buildDelayedOrdersCsv(report.orders);
        return new Response(csv, {
          status: 200,
          headers: {
            "Content-Type": "text/csv; charset=utf-8",
            "Content-Disposition": `attachment; filename="${baseFilename}.csv"`,
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
          },
        });
      }

      const xlsxBuf = buildDelayedOrdersXlsx(report.orders, {
        minDays: report.filters.minDays,
        aggregator: report.filters.aggregator,
        exportedBy: u.name || u.email,
      });

      return new Response(new Uint8Array(xlsxBuf), {
        status: 200,
        headers: {
          "Content-Type":
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          "Content-Disposition": `attachment; filename="${baseFilename}.xlsx"`,
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
        },
      });
    } catch (e) {
      return errorResponse(e);
    }
  });
}
