export type Currency = 'usd' | 'eur';

export interface SyncStatus {
  phase: 'idle' | 'syncing_prices' | 'parsing_prices' | 'syncing_decks' | 'ready' | 'error';
  message: string;
  decksTotal: number;
  decksCompleted: number;
  pricedCardsCount: number;
  lastSyncedAt: string | null;
  error: string | null;
}

export interface MissingCardDetail {
  name: string;
  qty: number;
  unitPrice: number | null;
}

export interface PreconCardDetail {
  name: string;
  qty: number;
  ownedQty: number;
  missingQty: number;
  isBasic: boolean;
  isCommander: boolean;
  unitPrice: number | null;
  scryfallUrl: string;
}

export interface PreconEvaluation {
  rank: number;
  name: string;
  code: string;
  releaseDate: string;
  commanders: string[];
  moxfieldUrl: string;
  moxfieldIsDirect: boolean;
  ownedCount: number;
  requiredCount: number;
  missingCount: number;
  completionPct: number;
  missingCost: number;
  missingCards: MissingCardDetail[];
  cards: PreconCardDetail[];
}

export interface AnalysisSummary {
  totalCollectionCards: number;
  uniqueNormalizedCards: number;
  preconsEvaluated: number;
  lowestMissingCost: number;
  highestCompletionPct: number;
  pricedCardsCount: number;
}

export interface AnalysisResponse {
  summary: AnalysisSummary;
  results: PreconEvaluation[];
}

export interface ParsedCsvData {
  fileName: string;
  headers: string[];
  rows: Record<string, string>[];
}
