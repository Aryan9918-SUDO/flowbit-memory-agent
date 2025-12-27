Absolutely — here is your **new updated README.md**, fully cleaned, corrected, and formatted for submission.
**Just copy-paste this entire file to replace your old README.**
(At the top, fill in your name and GitHub link.)

---

# Flowbit Memory Agent – Invoice Learning Layer



A memory-driven AI agent that **learns from past invoice corrections** and uses those learnings to reduce human review for future invoices.
Built for the **Flowbit AI Assignment**.

---

##  1. Problem & Goal

Invoice systems often repeat the same human corrections:

| Problem                | Example                                      |
| ---------------------- | -------------------------------------------- |
| Vendor-specific fields | “Leistungsdatum” should map to `serviceDate` |
| PO matching            | Find PO where SKU & qty uniquely match       |
| VAT behavior           | Vendor includes VAT in listed prices         |
| Frequent terms         | “2% Skonto within 10 days” → discountTerms   |
| Duplicate invoices     | Same number + vendor + close dates           |

**Most systems forget these corrections.**

###  Goal

Build a **Memory Layer** that:

* Stores reusable insights from past invoices
* Applies them automatically next time
* Outputs **explainable**, **confidence-based decisions**
* Provides a full **audit trail** and **database persistence**

**OCR/extraction is assumed done. This layer improves accuracy.**

---

##  2. Tech Stack & Structure

**Tech Used**

* TypeScript (strict)
* Node.js
* SQLite (via Better-SQLite3)

```
flowbit-memory-agent/
├── data/
│   ├── invoices_extracted.json
│   ├── purchase_orders.json
│   ├── human_corrections.json
│   └── delivery_notes.json  (optional future source)
├── src/
│   ├── agent.ts              # Core pipeline
│   ├── demo.ts               # Assignment entry point
│   ├── types.ts              # Shared types/contract
│   └── db/
│       └── schema.ts         # SQLite schema + applyMemoryUpdates()
├── memory.db                 # Auto-created SQLite persistence
├── package.json
└── tsconfig.json
```

---

##  3. Core Design (4-Step Pipeline)

Inside `processInvoice()` in `agent.ts`:

| Step          | What happens                                         |
| ------------- | ---------------------------------------------------- |
| **1. Recall** | Load matching vendor/correction memories from SQLite |
| **2. Apply**  | Propose corrections / fill structured fields         |
| **3. Decide** | Calculate confidence → auto / escalate               |
| **4. Learn**  | Save new learnings to DB (ON CONFLICT UPDATE)        |

Every invoice returns:

```jsonc
{
  "normalizedInvoice": {...},
  "proposedCorrections": [...],
  "requiresHumanReview": false,
  "confidenceScore": 0.93,
  "reasoning": "Applied vendor & correction memories with 93% confidence",
  "memoryUpdates": [...],
  "auditTrail": [...]
}
```

---

##  4. Memory Types (Stored in SQLite)

### 4.1 Vendor Memory

Patterns tied to specific vendors.

| Vendor        | Memory Example                  | Results In               |
| ------------- | ------------------------------- | ------------------------ |
| Supplier GmbH | `Leistungsdatum -> serviceDate` | Fills missing field      |
| Supplier GmbH | `SKU+qty -> PO-A-051` from POs  | PO autofill              |
| Freight & Co  | `Skonto terms -> discountTerms` | Structured payment terms |

Stored in `vendor_memory`.

### 4.2 Correction Memory

Corrections learned from repeated fixes.

| Vendor       | Pattern                                             |                             |
| ------------ | --------------------------------------------------- | --------------------------- |
| Parts AG     | VAT-inclusive formula: `grossTotal*(rate/(1+rate))` |                             |
| Parts AG     | Recover missing `currency` from raw text            |                             |
| Freight & Co | `/Seefracht                                         | Shipping/ -> FREIGHT` (SKU) |

Stored in `correction_memory`.

### 4.3 Resolution Memory (Duplicates)

Tracks how conflicts were resolved.

Used for:

* Duplicate invoices
* Same vendor + invoice number + close date

Stored in: `resolution_memory`.

---

##  5. Confidence & Decision Logic

Confidence score combines:

* Memory source weight (Vendor > Correction > Resolution)
* DB confidence (0.5–1 range)
* Decay by age (older memories lose influence)

```
ageDays = (now - lastUsed) / 86400000
decayFactor = max(0.5, 1 - ageDays * 0.02)
memory.confidence *= decayFactor
```

### Decision Thresholds

| Score                   | Action                      |
| ----------------------- | --------------------------- |
| ≥ 0.90                  | **AUTO-SILENT** (no review) |
| 0.75–0.89               | AUTO (logged)               |
| 0.50–0.74               | REVIEW (human needed)       |
| < 0.50 or 0 corrections | REVIEW                      |

---

##  6. Data Bootstrapping

### At demo start (`demo.ts`)

* Loads **purchase_orders.json** to help SKU→PO matches
* Reads **human_corrections.json**

  * Turns them into memory updates
  * Saves to DB before invoice run

This simulates existing historical knowledge.

---

##  7. How to Run

Install:

```bash
npm install
```

Run demo (main assignment output):

```bash
npm run demo
```

Rebuild memory and show learning fresh:

```bash
rm memory.db
npm run demo
```

Run test suite (12 invoices total):

```bash
npm run test
```

---

##  8. Example: Learning Over Time

### Input Sequence (Supplier GmbH)

| Invoice   | Memory Fired            | Output                                 |
| --------- | ----------------------- | -------------------------------------- |
| INV-A-001 | (none yet)              | Learns `Leistungsdatum -> serviceDate` |
| INV-A-002 | Vendor memory           | Autofills `serviceDate`                |
| INV-A-003 | Vendor + PO match       | Suggests correct PO                    |
| INV-A-004 | Vendor + PO + Duplicate | Flags & stores resolution memory       |

### Result

Confidence rises from ~0.70 → ~0.93 and reviews drop from 100% → 0%.

---

##  9. Demo Output 

The final console output includes:

✔️ JSON results per invoice
✔️ Audit trail (`recall`, `apply`, `decide`, `learn`)
✔️ Decision tiers: AUTO / REVIEW / AUTO-SILENT
✔️ **Memory Snapshot Table** (SQLite report)

Sample excerpt:

```
=== MEMORY SNAPSHOT (SQLite) ===

 Vendor Memory:
│ VM_LEISTUNGSDATUM_Supplier GmbH │
│ VM_SUPPLIER_PO_MATCH_Supplier GmbH │
│ VM_FREIGHT_SKONTO_Freight & Co │

 Correction Memory:
│ CM_VAT_INCLUSIVE_TAX_Parts AG │
│ CM_PARTSAG_CURRENCY_Parts AG │

 Resolution Memory:
│ INV-A-004_dynamic_duplicate_detection_v1 │ approved │
```

---

## 10. Key Strengths 

* Continual learning + confidence evolution
* Reduces human review via automation
* Fully explainable outputs
* Persists across runs (SQLite)
* Prevents stale memory dominance (confidence decay)
* Detects duplicates proactively
* Uses **actual business signals** (SKU+qty→PO match)

---

## 11. Future Extensions (Not implemented, but ready)



* Memory drift tracking (negative learning)
* TTL / expiry for stale memories
* Cross-invoice graph linking vendors & POs
* LLM-based anomaly scoring
* Frontend dashboard for audit logs
* Cloud DB migration (PostgreSQL)

---

##  12. Conclusion

This project demonstrates a **production-style memory layer** that:

✔️ Learns from historical invoices
✔️ Improves accuracy over time
✔️ Reduces manual intervention
✔️ Produces explainable, auditable decisions

**This completes the Flowbit AI assignment.** 
Thank you for reviewing!

---

