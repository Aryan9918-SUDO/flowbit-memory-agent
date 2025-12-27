export interface ExtractedInvoice {
  invoiceId: string;
  vendor: string;
  fields: {
    invoiceNumber: string;
    invoiceDate: string;
    serviceDate: string | null;
    currency: string | null;
    poNumber: string | null;
    netTotal: number;
    taxRate: number;
    taxTotal: number;
    grossTotal: number;
    lineItems: Array<{
      sku: string | null;
      description?: string;
      qty: number;
      unitPrice: number;
    }>;
    discountTerms?: string | null;
  };
  confidence: number;
  rawText: string;
}

export interface OutputContract {
  normalizedInvoice: any; // fields after normalization
  proposedCorrections: Array<{
    field: string;
    from: any;
    to: any;
    memoryId?: string;
    reason: string;
  }>;
  requiresHumanReview: boolean;
  reasoning: string;
  confidenceScore: number;
  memoryUpdates: Array<{ type: 'vendor' | 'correction' | 'resolution'; data: any }>;
  auditTrail: Array<{
    step: 'recall' | 'apply' | 'decide' | 'learn';
    timestamp: string;
    details: string;
  }>;
}
