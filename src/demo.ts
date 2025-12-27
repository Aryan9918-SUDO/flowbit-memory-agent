import { processInvoice, db } from './agent.js';
import { applyMemoryUpdates } from './db/schema.js';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/* --------------------------------------------------------
    LOADERS & TYPES
--------------------------------------------------------*/
function loadJson<T>(relativePath: string): T {
  const fullPath = path.join(__dirname, '..', relativePath);
  const raw = fs.readFileSync(fullPath, 'utf8');
  return JSON.parse(raw) as T;
}

type HumanCorrection = {
  invoiceId: string;
  vendor: string;
  field: string;
  from: string | null;
  to: string | null;
  reason?: string;
};

type ExtractedInvoiceRaw = {
  invoiceId: string;
  vendor: string;
  rawText: string;
  fields: {
    serviceDate?: string | null;
    currency?: string | null;
    poNumber?: string | null;
    taxTotal: number;
    taxRate: number;
    grossTotal: number;
    lineItems: {
      sku: string | null;
      description?: string | null;
      qty: number;
      unitPrice: number;
    }[];
  };
};


/* --------------------------------------------------------
    BOOTSTRAP HISTORICAL DATA
--------------------------------------------------------*/
function bootstrapFromHumanCorrections(humanCorrections: HumanCorrection[]) {
  const now = new Date().toISOString();

  const bootstrapUpdates = humanCorrections
    .filter(hc => hc.field && typeof hc.field === "string" && hc.field.trim().length > 0)
    .map(hc => ({
      type: 'correction' as const,
      data: {
        id: `HC_${hc.vendor}_${hc.field}_${hc.invoiceId}`,
        vendor: hc.vendor,
        field: hc.field,
        fromValue: hc.from ?? null,
        toValue: hc.to ?? null,
        pattern: hc.reason ?? `Human correction for ${hc.field}`,
        lastSeenInvoiceId: hc.invoiceId,
        createdAt: now
      }
    }));

  if (bootstrapUpdates.length > 0) {
    console.log(`✅ Bootstrapped ${bootstrapUpdates.length} human correction memories`);
    applyMemoryUpdates(db, bootstrapUpdates);
  }
}

function bootstrapFromHistoricalInvoices(allInvoices: ExtractedInvoiceRaw[]) {
  const updates: any[] = [];

  for (const inv of allInvoices) {
    const { vendor, rawText, fields, invoiceId } = inv;

    if (vendor === 'Supplier GmbH' && rawText.includes('Leistungsdatum')) {
      updates.push({
        type: 'vendor',
        data: {
          id: `HIST_VM_LEISTUNGSDATUM_${vendor}_${invoiceId}`,
          vendor,
          pattern: 'Historical: Leistungsdatum -> serviceDate',
          lastSeenInvoiceId: invoiceId
        }
      });
    }

    if (vendor === 'Parts AG' && (rawText.includes('MwSt. inkl.') || rawText.includes('Prices incl. VAT'))) {
      updates.push({
        type: 'correction',
        data: {
          id: `HIST_CM_VAT_INCLUSIVE_${vendor}_${invoiceId}`,
          vendor,
          field: 'taxTotal',
          pattern: 'Historical: VAT-inclusive tax behaviour',
          lastSeenInvoiceId: invoiceId
        }
      });
    }

    const firstLine = fields.lineItems[0];
    if (vendor === 'Freight & Co' && firstLine && /Seefracht|Shipping/i.test(firstLine.description ?? '')) {
      updates.push({
        type: 'correction',
        data: {
          id: `HIST_CM_FREIGHT_SKU_${vendor}_${invoiceId}`,
          vendor,
          field: 'lineItems[0].sku',
          toValue: 'FREIGHT',
          pattern: 'Historical: description ~ /Seefracht|Shipping/ -> FREIGHT',
          lastSeenInvoiceId: invoiceId
        }
      });
    }

    if (vendor === 'Freight & Co' && rawText.includes('Skonto')) {
      updates.push({
        type: 'vendor',
        data: {
          id: `HIST_VM_FREIGHT_SKONTO_${vendor}_${invoiceId}`,
          vendor,
          pattern: 'Historical: Skonto terms present',
          lastSeenInvoiceId: invoiceId
        }
      });
    }
  }

  if (updates.length > 0) {
    console.log(`✅ Bootstrapped ${updates.length} historical memories from invoices`);
    applyMemoryUpdates(db, updates);
  }
}


/* --------------------------------------------------------
    DEMO — PROCESS INVOICES IN ORDER
--------------------------------------------------------*/
async function runDemo() {
  const invoices = loadJson<ExtractedInvoiceRaw[]>('data/invoices_extracted.json');
  const humanCorrections = loadJson<HumanCorrection[]>('data/human_corrections.json');

  bootstrapFromHumanCorrections(humanCorrections);
  bootstrapFromHistoricalInvoices(invoices);

  console.log('=== FLOWBIT AI MEMORY AGENT DEMO ===\n');

  const ORDER = [
    'INV-A-001','INV-A-002','INV-A-003','INV-A-004',
    'INV-B-001','INV-B-002','INV-B-003','INV-B-004',
    'INV-C-001','INV-C-002','INV-C-003','INV-C-004'
  ];
  for (const id of ORDER) {
  console.log(`\n🔹 Processing ${id} ...`);

  const invoice = invoices.find(i => i.invoiceId === id) as any;
  if (!invoice) {
    console.warn(`❌ Invoice ${id} not found, skipping.`);
    continue;
  }

  const result = await processInvoice(invoice as any);
  console.log(JSON.stringify(result, null, 2));
}






/* --------------------------------------------------------
    MEMORY SNAPSHOT
--------------------------------------------------------*/
console.log(`\n === MEMORY SNAPSHOT (SQLite) ===`);

const vendor = db.prepare(`
  SELECT id, vendor, pattern, confidence, approvals, rejections, lastUsed, lastSeenInvoiceId
  FROM vendor_memory
  ORDER BY vendor;
`).all();

const correction = db.prepare(`
  SELECT id, vendor, field, reason AS pattern, confidence, approvals, rejections, lastUsed
  FROM correction_memory
  ORDER BY vendor;
`).all();

const resolution = db.prepare(`
  SELECT id, invoiceId, memoryId, decision, confidence, timestamp
  FROM resolution_memory
  ORDER BY timestamp DESC
  LIMIT 5;
`).all();

console.log(`\n Vendor Memory:`);
console.table(vendor);

console.log(`\n Correction Memory:`);
console.table(correction);

console.log(`\n Recent Resolution Decisions:`);
console.table(resolution);

console.log("\n Memory snapshot complete — demo finished.");

}

runDemo();

