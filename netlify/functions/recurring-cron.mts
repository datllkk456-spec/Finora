import type { Config } from "@netlify/functions";
import { processDueRecurring } from "../lib/recurring.js";

export default async () => {
  try {
    const processed = await processDueRecurring();
    return Response.json({ processed });
  } catch (error) {
    console.error("Scheduled recurring transactions failed", error);
    return Response.json({ error: "Không thể xử lý giao dịch định kỳ." }, { status: 500 });
  }
};

export const config: Config = {
  schedule: "@daily",
};
