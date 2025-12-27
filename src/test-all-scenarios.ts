import { processInvoice } from "./agent.js";
import fs from "node:fs";

const invoices = JSON.parse(fs.readFileSync("./data/invoices_extracted.json", "utf8"));

(async () => {
  console.log("=== FULL MEMORY TEST (12 invoices) ===");
  for (const inv of invoices) {
    const result = await processInvoice(inv);
    console.log(inv.invoiceId, "=>", result.requiresHumanReview ? "REVIEW ⚠️" : "AUTO ✓");
  }
})();
