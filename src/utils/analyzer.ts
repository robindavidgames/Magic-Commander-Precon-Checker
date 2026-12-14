import type {
  AnalysisResponse,
  Currency,
  MissingCardDetail,
  PreconCardDetail,
  PreconEvaluation,
} from '../types';

export interface StaticCompiledCard {
  normName: string;
  displayName: string;
  count: number;
  isBasic: boolean;
  isCommander: boolean;
  scryfallUrl: string;
}

export interface StaticPrecon {
  name: string;
  code: string;
  releaseDate: string;
  commanders: string[];
  moxfieldUrl: string;
  moxfieldIsDirect: boolean;
  totalRequired: number;
  allCards: StaticCompiledCard[];
}

export interface StaticPreconsDataset {
  generatedAt: string;
  pricedCardsCount: number;
  precons: StaticPrecon[];
}

export interface StaticPriceMap {
  usd: Record<string, number>;
  eur: Record<string, number>;
}

export function normalizeCardName(name: string): string {
  if (!name) return '';
  return name.split('//', 1)[0].trim().toLowerCase();
}

export function analyzeStaticCollection(
  items: Array<{ name: string; quantity: number }>,
  currency: Currency,
  dataset: StaticPreconsDataset,
  priceMap: StaticPriceMap
): AnalysisResponse {
  const inventory = new Map<string, number>();
  let totalCollectionCards = 0;

  for (const item of items) {
    const normName = normalizeCardName(item.name);
    const qty = Math.floor(item.quantity);
    if (!normName || !Number.isFinite(qty) || qty <= 0) continue;
    totalCollectionCards += qty;
    inventory.set(normName, (inventory.get(normName) ?? 0) + qty);
  }

  const activePrices = currency === 'eur' ? priceMap.eur : priceMap.usd;
  const evaluated: PreconEvaluation[] = [];

  for (const precon of dataset.precons) {
    let totalOwned = 0;
    let totalMissingCost = 0;
    const missingCards: MissingCardDetail[] = [];
    const cards: PreconCardDetail[] = [];

    for (const card of precon.allCards) {
      const unitPrice = activePrices[card.normName] ?? null;

      if (card.isBasic) {
        cards.push({
          name: card.displayName,
          qty: card.count,
          ownedQty: card.count,
          missingQty: 0,
          isBasic: true,
          isCommander: card.isCommander,
          unitPrice,
          scryfallUrl: card.scryfallUrl,
        });
        continue;
      }

      const ownedQty = inventory.get(card.normName) ?? 0;
      const matchedQty = Math.min(card.count, ownedQty);
      totalOwned += matchedQty;

      const missingQty = card.count - matchedQty;
      if (missingQty > 0) {
        if (unitPrice !== null) {
          totalMissingCost += unitPrice * missingQty;
        }
        missingCards.push({
          name: card.displayName,
          qty: missingQty,
          unitPrice,
        });
      }

      cards.push({
        name: card.displayName,
        qty: card.count,
        ownedQty: matchedQty,
        missingQty,
        isBasic: false,
        isCommander: card.isCommander,
        unitPrice,
        scryfallUrl: card.scryfallUrl,
      });
    }

    const completionPct =
      precon.totalRequired > 0 ? (totalOwned / precon.totalRequired) * 100 : 100;

    missingCards.sort((a, b) => {
      if (a.unitPrice === null && b.unitPrice === null) return a.name.localeCompare(b.name);
      if (a.unitPrice === null) return 1;
      if (b.unitPrice === null) return -1;
      if (b.unitPrice !== a.unitPrice) return b.unitPrice - a.unitPrice;
      return a.name.localeCompare(b.name);
    });

    cards.sort((a, b) => {
      if (a.isCommander !== b.isCommander) return a.isCommander ? -1 : 1;
      if (a.isBasic !== b.isBasic) return a.isBasic ? 1 : -1;
      return a.name.localeCompare(b.name);
    });

    evaluated.push({
      rank: 0,
      name: precon.name,
      code: precon.code,
      releaseDate: precon.releaseDate,
      commanders: precon.commanders,
      moxfieldUrl: precon.moxfieldUrl,
      moxfieldIsDirect: precon.moxfieldIsDirect,
      ownedCount: totalOwned,
      requiredCount: precon.totalRequired,
      missingCount: precon.totalRequired - totalOwned,
      completionPct,
      missingCost: Math.round(totalMissingCost * 100) / 100,
      missingCards,
      cards,
    });
  }

  evaluated.sort((a, b) => {
    if (a.missingCost !== b.missingCost) return a.missingCost - b.missingCost;
    if (b.completionPct !== a.completionPct) return b.completionPct - a.completionPct;
    return a.name.localeCompare(b.name);
  });

  evaluated.forEach((entry, index) => {
    entry.rank = index + 1;
  });

  return {
    summary: {
      totalCollectionCards,
      uniqueNormalizedCards: inventory.size,
      preconsEvaluated: evaluated.length,
      lowestMissingCost: evaluated.length > 0 ? evaluated[0].missingCost : 0,
      highestCompletionPct: evaluated.reduce(
        (max, item) => Math.max(max, item.completionPct),
        0
      ),
      pricedCardsCount: Object.keys(activePrices).length,
    },
    results: evaluated,
  };
}
