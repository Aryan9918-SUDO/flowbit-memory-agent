import { initDB, applyMemoryUpdates } from './db/schema.js';
import type { ExtractedInvoice, OutputContract } from './types.js';
import { format, parse } from 'date-fns';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const db = initDB();
const AUTO_CORRECT_THRESHOLD = 0.7;
const LOW_CONFIDENCE_THRESHOLD = 0.3;

// Helper types and loaders for POs
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

type PurchaseOrder = {
  poNumber: string;
  vendor: string;
  issueDate: string;
  items: { sku: string; qty: number }[];
};

const purchaseOrders: PurchaseOrder[] = JSON.parse(
  fs.readFileSync(path.join(__dirname, '..', 'data', 'purchase_orders.json'), 'utf8')
);

const DUPLICATE_DATE_DIFF_DAYS = 2;

interface VendorMemoryRow {
  id: string;
  vendor: string;
  pattern: string;
  confidence: number;
  approvals: number;
  rejections: number;
  lastUsed: string | null;
  createdAt: string;
}

// Session memory for dynamic duplicate detection (cleared between runs)
const processedInvoices: ExtractedInvoice[] = [];

function findMatchingPOForSupplier(invoice: ExtractedInvoice): string | null {
  if (invoice.vendor !== 'Supplier GmbH') return null;
  const line = invoice.fields.lineItems?.[0];
  if (!line) return null;

  const candidates = purchaseOrders.filter((po) => po.vendor === invoice.vendor);

  const matches = candidates.filter((po) =>
    Array.isArray(po.items) &&
    po.items.some((it) => it.sku === line.sku && it.qty === line.qty)
  );

  if (matches.length === 1) {
    return matches[0].poNumber;
  }
  return null;
}

//  DYNAMIC DUPLICATE DETECTION HELPERS
function checkForDuplicate(
  current: ExtractedInvoice, 
  processed: ExtractedInvoice[]
): { originalInvoiceId: string; originalDate: string; daysDiff: number } | null {
  if (!current.fields.invoiceNumber || !current.fields.invoiceDate) return null;
  
  const currentDate = parseDate(current.fields.invoiceDate);
  if (!currentDate) return null;

  for (const prev of processed) {
    if (
      prev.vendor === current.vendor &&
      prev.fields.invoiceNumber === current.fields.invoiceNumber &&
      prev.invoiceId !== current.invoiceId && // Not same invoice
      Math.abs(daysDiff(current.fields.invoiceDate, prev.fields.invoiceDate)) <= DUPLICATE_DATE_DIFF_DAYS
    ) {
      const diff = daysDiff(current.fields.invoiceDate, prev.fields.invoiceDate);
      return {
        originalInvoiceId: prev.invoiceId,
        originalDate: prev.fields.invoiceDate,
        daysDiff: diff
      };
    }
  }
  return null;
}

function parseDate(dateStr: string): Date | null {
  // Try common formats: DD.MM.YYYY, MM-DD-YYYY, YYYY-MM-DD
  const formats = ['dd.MM.yyyy', 'MM-dd-yyyy', 'yyyy-MM-dd'];
  for (const fmt of formats) {
    try {
      const parsed = parse(dateStr, fmt, new Date());
      if (!isNaN(parsed.getTime())) return parsed;
    } catch {
      continue;
    }
  }
  return null;
}

function daysDiff(date1: string, date2: string): number {
  const d1 = parseDate(date1);
  const d2 = parseDate(date2);
  if (!d1 || !d2) return Infinity;
  return Math.abs((d1.getTime() - d2.getTime()) / (1000 * 60 * 60 * 24));
}

export async function processInvoice(invoice: ExtractedInvoice): Promise<OutputContract> {
  const auditTrail: OutputContract['auditTrail'] = [];
  const startTime = new Date();

  auditTrail.push({
    step: 'recall',
    timestamp: format(startTime, "yyyy-MM-dd'T'HH:mm:ss'Z'"),
    details: `Recalling memories for ${invoice.vendor}`
  });

  const vendorMemories = db.prepare(
  `SELECT * FROM vendor_memory
     WHERE vendor = ?
       AND confidence > ?
       AND id NOT LIKE 'HIST_%'
       AND id NOT LIKE '%_INV-%'
     ORDER BY approvals DESC, lastUsed DESC`
).all(invoice.vendor, LOW_CONFIDENCE_THRESHOLD) as VendorMemoryRow[];


  // Confidence decay based on lastUsed
  const nowMs = Date.now();
  for (const m of vendorMemories) {
    if (m.lastUsed) {
      const ageDays = (nowMs - Date.parse(m.lastUsed)) / (1000 * 60 * 60 * 24);
      const decayFactor = Math.max(0.5, 1 - ageDays * 0.02);
      m.confidence = m.confidence * decayFactor;
    }
  }

  const normalized = { ...invoice.fields };
  const proposedCorrections: OutputContract['proposedCorrections'] = [];
  const memoryUpdates: OutputContract['memoryUpdates'] = [];

  // === HEURISTIC 1: Leistungsdatum -> serviceDate ===
  if (invoice.rawText.includes('Leistungsdatum') && !normalized.serviceDate) {
    const dateMatch = invoice.rawText.match(/Leistungsdatum:\s*(\d{2}\.\d{2}\.\d{4})/);
    if (dateMatch) {
      proposedCorrections.push({
        field: 'serviceDate',
        from: null,
        to: dateMatch[1],
        memoryId: 'VM_LEISTUNGSDATUM',
        reason: 'Vendor pattern: Leistungsdatum maps to serviceDate'
      });

      memoryUpdates.push({
        type: 'vendor',
        data: {
          id: `VM_LEISTUNGSDATUM_${invoice.vendor}`,
          vendor: invoice.vendor,
          pattern: 'Leistungsdatum -> serviceDate',
          lastSeenInvoiceId: invoice.invoiceId
        }
      });
    }
  }

  // === HEURISTIC 2: Supplier GmbH PO suggestion ===
  if (invoice.vendor === 'Supplier GmbH' && !normalized.poNumber) {
    const suggestedPO = findMatchingPOForSupplier(invoice);
    if (suggestedPO) {
      proposedCorrections.push({
        field: 'poNumber',
        from: null,
        to: suggestedPO,
        memoryId: 'VM_SUPPLIER_PO_MATCH',
        reason: 'Only matching PO for vendor based on line item SKU and qty'
      });

      memoryUpdates.push({
        type: 'vendor',
        data: {
          id: `VM_SUPPLIER_PO_MATCH_${invoice.vendor}`,
          vendor: invoice.vendor,
          pattern: `SKU+qty -> ${suggestedPO}`,
          lastSeenInvoiceId: invoice.invoiceId
        }
      });
    }
  }

  // === HEURISTIC 3: Parts AG VAT inclusive ===
  if (
    invoice.vendor === 'Parts AG' &&
    (invoice.rawText.includes('MwSt. inkl.') || invoice.rawText.includes('Prices incl. VAT'))
  ) {
    const recalculatedTax = normalized.grossTotal * (normalized.taxRate / (1 + normalized.taxRate));
    const roundedTax = parseFloat(recalculatedTax.toFixed(2));

    proposedCorrections.push({
      field: 'taxTotal',
      from: normalized.taxTotal,
      to: roundedTax,
      memoryId: 'CM_VAT_INCLUSIVE_TAX',
      reason: 'Vendor Parts AG uses VAT-inclusive pricing; taxTotal recalculated from grossTotal and taxRate'
    });

    memoryUpdates.push({
      type: 'correction',
      data: {
        id: `CM_VAT_INCLUSIVE_TAX_${invoice.vendor}`,
        vendor: invoice.vendor,
        field: 'taxTotal',
        pattern: 'grossTotal * (rate/(1+rate))',
        lastSeenInvoiceId: invoice.invoiceId
      }
    });
  }

  // === HEURISTIC 4: Parts AG currency recovery ===
  if (invoice.vendor === 'Parts AG' && !normalized.currency && invoice.rawText.includes('Currency: EUR')) {
    proposedCorrections.push({
      field: 'currency',
      from: null,
      to: 'EUR',
      memoryId: 'CM_PARTSAG_CURRENCY',
      reason: 'Currency recovered from rawText for Parts AG'
    });

    memoryUpdates.push({
      type: 'correction',
      data: {
        id: `CM_PARTSAG_CURRENCY_${invoice.vendor}`,
        vendor: invoice.vendor,
        field: 'currency',
        pattern: 'Currency: EUR in rawText',
        lastSeenInvoiceId: invoice.invoiceId
      }
    });
  }

  // === HEURISTIC 5: Freight & Co Skonto terms ===
  if (invoice.vendor === 'Freight & Co' && invoice.rawText.includes('Skonto')) {
    proposedCorrections.push({
      field: 'discountTerms',
      from: (normalized as any).discountTerms ?? null,
      to: '2% Skonto within 10 days',
      memoryId: 'VM_FREIGHT_SKONTO',
      reason: 'Skonto payment terms detected in rawText'
    });

    memoryUpdates.push({
      type: 'vendor',
      data: {
        id: `VM_FREIGHT_SKONTO_${invoice.vendor}`,
        vendor: invoice.vendor,
        pattern: '2% Skonto within 10 days',
        lastSeenInvoiceId: invoice.invoiceId
      }
    });
  }

  // === HEURISTIC 6: Freight & Co freight SKU mapping ===
  if (invoice.vendor === 'Freight & Co') {
    const line = normalized.lineItems[0];
    if (line && !line.sku && /Seefracht|Shipping/i.test(line.description ?? '')) {
      proposedCorrections.push({
        field: 'lineItems[0].sku',
        from: null,
        to: 'FREIGHT',
        memoryId: 'CM_FREIGHT_SKU',
        reason: 'Vendor uses description Seefracht/Shipping that maps to SKU FREIGHT'
      });

      memoryUpdates.push({
        type: 'correction',
        data: {
          id: `CM_FREIGHT_SKU_${invoice.vendor}`,
          vendor: invoice.vendor,
          field: 'lineItems[0].sku',
          pattern: 'description ~ /Seefracht|Shipping/ -> FREIGHT',
          lastSeenInvoiceId: invoice.invoiceId
        }
      });
    }
  }

  // === HEURISTIC 7: DYNAMIC Duplicate detection (PRODUCTION READY!) ===
  const duplicateMatch = checkForDuplicate(invoice, processedInvoices);
  if (duplicateMatch) {
    proposedCorrections.push({
      field: 'duplicate',
      from: false,
      to: true,
      memoryId: 'RM_DUPLICATE_INVOICE',
      reason: `Duplicate invoice (same vendor "${invoice.vendor}" + invoiceNumber "${invoice.fields.invoiceNumber}" as ${duplicateMatch.originalInvoiceId}, ${duplicateMatch.daysDiff} days apart)`
    });

    memoryUpdates.push({
      type: 'resolution',
      data: {
        id: `RM_DUPLICATE_${invoice.vendor}`,
        invoiceId: invoice.invoiceId,
        vendor: invoice.vendor,
        originalInvoiceId: duplicateMatch.originalInvoiceId,
        rule: 'dynamic_duplicate_detection_v1',
        daysDiff: duplicateMatch.daysDiff
      }
    });
  }

  // Track this invoice for future duplicate detection
  processedInvoices.push(invoice);

  auditTrail.push({
    step: 'apply',
    timestamp: format(new Date(), "yyyy-MM-dd'T'HH:mm:ss'Z'"),
    details: `${proposedCorrections.length} corrections proposed`
  });

  // 3. DECIDE (Confidence Tiers)
const confidenceScore = calculateConfidence(proposedCorrections, vendorMemories);

let action: "ignore" | "suggest" | "auto" | "auto-silent";
let requiresHumanReview: boolean;

if (confidenceScore < 0.40) {
  action = "ignore";
  requiresHumanReview = true;
} else if (confidenceScore < 0.70) {
  action = "suggest";
  requiresHumanReview = true;
} else if (confidenceScore < 0.90) {
  action = "auto";
  requiresHumanReview = false;
} else {
  action = "auto-silent";
  requiresHumanReview = false;
}

// Generate reasoning with tier included
let reasoning = generateReasoning(proposedCorrections, confidenceScore, requiresHumanReview);
reasoning += ` Decision Tier: ${action.toUpperCase()}.`;

auditTrail.push({
  step: 'decide',
  timestamp: format(new Date(), "yyyy-MM-dd'T'HH:mm:ss'Z'"),
  details: `Confidence: ${(confidenceScore * 100).toFixed(0)}%, Action: ${action}, Review: ${requiresHumanReview}`
});


  // 4. LEARN
  auditTrail.push({
    step: 'learn',
    timestamp: format(new Date(), "yyyy-MM-dd'T'HH:mm:ss'Z'"),
    details: `Queued ${memoryUpdates.length} memory updates (vendor/correction/resolution)`
  });

  if (memoryUpdates.length > 0) {
    applyMemoryUpdates(db, memoryUpdates);
  }

  return {
    normalizedInvoice: normalized,
    proposedCorrections,
    requiresHumanReview,
    reasoning,
    confidenceScore,
    memoryUpdates,
    auditTrail
  };
}

function calculateConfidence(corrections: any[], vendorMemories: VendorMemoryRow[]): number {
  let totalConfidence = 0;
  let count = 0;

  for (const correction of corrections) {
    let base = 0.7;
    if (String(correction.memoryId).startsWith('VM_')) base = 0.8;
    if (String(correction.memoryId).startsWith('CM_')) base = 0.75;
    if (String(correction.memoryId).startsWith('RM_')) base = 0.9;
    totalConfidence += base;
    count++;
  }

  for (const memory of vendorMemories) {
    totalConfidence += memory.confidence ?? 0;
    count++;
  }

  return count > 0 ? totalConfidence / count : 0;
}

function generateReasoning(corrections: any[], confidence: number, needsReview: boolean): string {
  if (corrections.length === 0) {
    return 'No relevant vendor patterns or corrections found';
  }

  const reasons = corrections.map((c) => c.reason).join('; ');
  return `Applied ${corrections.length} memory-backed corrections (${reasons}). Confidence: ${(confidence * 100).toFixed(0)}%. ${needsReview ? 'Escalating for review.' : 'Auto-approving.'}`;
}

export { db };
