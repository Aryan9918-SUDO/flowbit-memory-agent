import Database from 'better-sqlite3';
import fs from "node:fs";
import path from "node:path";

const STORAGE_DIR = path.join(process.cwd(), "storage");

// Ensure storage folder exists
if (!fs.existsSync(STORAGE_DIR)) {
  fs.mkdirSync(STORAGE_DIR, { recursive: true });
}

// Initialize DB and create tables
export function initDB(): Database.Database {
  const db = new Database(path.join(STORAGE_DIR, "memory.db"));

  // Vendor Memory Table
  db.exec(`
    CREATE TABLE IF NOT EXISTS vendor_memory (
      id TEXT PRIMARY KEY,
      vendor TEXT NOT NULL,
      pattern TEXT NOT NULL, -- e.g. "Leistungsdatum -> serviceDate"
      confidence REAL DEFAULT 0.0,
      approvals INTEGER DEFAULT 0,
      rejections INTEGER DEFAULT 0,
      lastUsed TEXT,
      lastSeenInvoiceId TEXT,
      createdAt TEXT DEFAULT CURRENT_TIMESTAMP
    )
  `);

  // Correction Memory Table
  db.exec(`
    CREATE TABLE IF NOT EXISTS correction_memory (
      id TEXT PRIMARY KEY,
      vendor TEXT NOT NULL,
      field TEXT NOT NULL,
      fromValue TEXT,
      toValue TEXT,
      reason TEXT,
      confidence REAL DEFAULT 0.0,
      approvals INTEGER DEFAULT 0,
      rejections INTEGER DEFAULT 0,
      lastUsed TEXT,
      createdAt TEXT DEFAULT CURRENT_TIMESTAMP
    )
  `);

  // Resolution Memory Table (Audit Trail)
  db.exec(`
    CREATE TABLE IF NOT EXISTS resolution_memory (
      id TEXT PRIMARY KEY,
      invoiceId TEXT,
      memoryId TEXT,
      decision TEXT,
      confidence REAL,
      timestamp TEXT DEFAULT CURRENT_TIMESTAMP
    )
  `);
  try {
    db.exec(`ALTER TABLE vendor_memory ADD COLUMN lastSeenInvoiceId TEXT;`);
  } catch {
    // ignore - means column already exists
  }

  return db;
}


/* ======================================================
   APPLY MEMORY UPDATES
====================================================== */
export function applyMemoryUpdates(db: Database.Database, updates: any[]): void {
  const now = new Date().toISOString();

  const insertVendor = db.prepare(`
    INSERT INTO vendor_memory (id, vendor, pattern, confidence, approvals, rejections, lastUsed, lastSeenInvoiceId)
    VALUES (@id, @vendor, @pattern, @confidence, @approvals, @rejections, @lastUsed, @lastSeenInvoiceId)
    ON CONFLICT(id) DO UPDATE SET
      approvals = approvals + 1,
      confidence = MIN(1.0, confidence + 0.15),
      lastUsed = excluded.lastUsed,
      lastSeenInvoiceId = excluded.lastSeenInvoiceId;
  `);

  const insertCorrection = db.prepare(`
    INSERT INTO correction_memory (id, vendor, field, fromValue, toValue, reason, confidence, approvals, rejections, lastUsed)
    VALUES (@id, @vendor, @field, @fromValue, @toValue, @reason, @confidence, @approvals, @rejections, @lastUsed)
    ON CONFLICT(id) DO UPDATE SET
      approvals = approvals + 1,
      confidence = MIN(1.0, confidence + 0.1),
      lastUsed = excluded.lastUsed;
  `);

  const insertResolution = db.prepare(`
    INSERT INTO resolution_memory (id, invoiceId, memoryId, decision, confidence, timestamp)
    VALUES (@id, @invoiceId, @memoryId, @decision, @confidence, @timestamp)
    ON CONFLICT(id) DO NOTHING;
  `);

  const tx = db.transaction((items: any[]) => {
    for (const u of items) {
      if (u.type === 'vendor') {
        insertVendor.run({
          id: u.data.id,
          vendor: u.data.vendor,
          pattern: u.data.pattern,
          confidence: 0.6,
          approvals: 1,
          rejections: 0,
          lastUsed: now,
          lastSeenInvoiceId: u.data.lastSeenInvoiceId
        });
      }

      if (u.type === 'correction') {
        insertCorrection.run({
          id: u.data.id,
          vendor: u.data.vendor,
          field: u.data.field,
          fromValue: u.data.fromValue ?? null,
          toValue: u.data.toValue ?? null,
          reason: u.data.pattern,
          confidence: 0.6,
          approvals: 1,
          rejections: 0,
          lastUsed: now
        });
      }

      if (u.type === 'resolution') {
        insertResolution.run({
          id: `${u.data.invoiceId}_${u.data.rule}`,
          invoiceId: u.data.invoiceId,
          memoryId: u.data.rule,
          decision: 'approved',
          confidence: 0.7,
          timestamp: now
        });
      }
    }
  });

  tx(updates);
}
