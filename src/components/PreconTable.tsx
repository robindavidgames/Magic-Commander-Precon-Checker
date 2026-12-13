import React, { useMemo, useState } from 'react';
import { Check, ChevronDown, ChevronRight, Copy, ExternalLink, Search } from 'lucide-react';
import type { Currency, PreconCardDetail, PreconEvaluation } from '../types';

interface PreconTableProps {
  results: PreconEvaluation[];
  currency: Currency;
  isLoading: boolean;
  hasCollection: boolean;
  onLoadSample: () => void;
}

type SortKey = 'cost' | 'completion' | 'release';
type CardFilter = 'all' | 'missing' | 'owned';

function getSafeScryfallUrl(url: string, cardName: string): string {
  if (url.startsWith('https://scryfall.com/')) {
    return url;
  }
  return `https://scryfall.com/search?q=${encodeURIComponent(`!"${cardName}"`)}`;
}

function getSafeMoxfieldUrl(url: string, deckName: string): string {
  if (url.startsWith('https://moxfield.com/')) {
    return url;
  }
  return `https://moxfield.com/decks/public?q=${encodeURIComponent(deckName)}&authorUserNames=WizardsOfTheCoast`;
}

export const PreconTable: React.FC<PreconTableProps> = ({
  results,
  currency,
  isLoading,
  hasCollection,
  onLoadSample,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [viewMode, setViewMode] = useState<'top15' | 'all'>('top15');
  const [sortBy, setSortBy] = useState<SortKey>('cost');
  const [expandedRank, setExpandedRank] = useState<number | null>(null);
  const [cardFilter, setCardFilter] = useState<CardFilter>('all');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const currencySymbol = currency === 'eur' ? '€' : '$';

  const filteredAndSorted = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    const filtered = query
      ? results.filter(
          (item) =>
            item.name.toLowerCase().includes(query) ||
            item.code.toLowerCase().includes(query) ||
            item.commanders.some((c) => c.toLowerCase().includes(query))
        )
      : [...results];

    filtered.sort((a, b) => {
      if (sortBy === 'completion') {
        if (b.completionPct !== a.completionPct) return b.completionPct - a.completionPct;
        return a.missingCost - b.missingCost;
      }
      if (sortBy === 'release') {
        if (b.releaseDate !== a.releaseDate) {
          return b.releaseDate.localeCompare(a.releaseDate);
        }
        return a.missingCost - b.missingCost;
      }
      if (a.missingCost !== b.missingCost) return a.missingCost - b.missingCost;
      return b.completionPct - a.completionPct;
    });

    return viewMode === 'top15' && !query ? filtered.slice(0, 15) : filtered;
  }, [results, searchQuery, sortBy, viewMode]);

  const handleCopyMissing = async (precon: PreconEvaluation) => {
    const text = precon.missingCards
      .map((card) => `${card.qty} ${card.name}`)
      .join('\n');
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(`${precon.code}-${precon.name}`);
      setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      // Clipboard API may be unavailable in restricted contexts
    }
  };

  if (isLoading) {
    return (
      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
          <div className="h-5 w-48 bg-slate-100 rounded animate-pulse" />
          <div className="h-8 w-56 bg-slate-100 rounded animate-pulse" />
        </div>
        <div className="divide-y divide-slate-100">
          {Array.from({ length: 8 }).map((_, idx) => (
            <div key={idx} className="px-6 py-3.5 flex items-center justify-between gap-4">
              <div className="h-4 w-8 bg-slate-100 rounded animate-pulse" />
              <div className="h-4 flex-1 max-w-sm bg-slate-100 rounded animate-pulse" />
              <div className="h-4 w-24 bg-slate-100 rounded animate-pulse" />
              <div className="h-4 w-36 bg-slate-100 rounded animate-pulse" />
              <div className="h-4 w-20 bg-slate-100 rounded animate-pulse" />
            </div>
          ))}
        </div>
      </section>
    );
  }

  if (!hasCollection || results.length === 0) {
    return (
      <section className="bg-white border border-slate-200 rounded-lg px-6 py-16 text-center">
        <h3 className="text-base font-semibold text-slate-900">
          No collection ranked yet
        </h3>
        <p className="text-sm text-slate-600 max-w-md mx-auto mt-1.5">
          Upload your <span className="font-mono text-xs text-slate-800">collection.csv</span> above
          to compare every official Commander precon against the cards you already own
          (basics automatically excluded).
        </p>
        <div className="mt-5">
          <button
            type="button"
            onClick={onLoadSample}
            className="px-4 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            Load Sample Collection
          </button>
        </div>
      </section>
    );
  }

  return (
    <section
      id="rankings-section"
      className="bg-white border border-slate-200 rounded-lg overflow-hidden"
    >
      {/* Table Toolbar */}
      <div className="px-6 py-4 border-b border-slate-200 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <h2 className="text-base font-semibold text-slate-900">
            Ranked Commander Precons
          </h2>
          <span className="text-xs text-slate-500 tabular-nums">
            Showing {filteredAndSorted.length} of {results.length}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="relative">
            <Search className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter precon, set, or commander..."
              className="w-56 sm:w-64 rounded-md border border-slate-300 bg-white pl-8 pr-3 py-1.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-700 focus:outline-none"
            />
          </div>

          <select
            aria-label="Sort precons"
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as SortKey)}
            className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 focus:border-blue-700 focus:outline-none"
          >
            <option value="cost">Sort: Lowest Missing Cost</option>
            <option value="completion">Sort: Highest Completion %</option>
            <option value="release">Sort: Newest Release Date</option>
          </select>

          <div className="inline-flex items-center rounded-md bg-slate-100 p-0.5">
            <button
              type="button"
              onClick={() => setViewMode('top15')}
              className={`px-3 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                viewMode === 'top15'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Top 15
            </button>
            <button
              type="button"
              onClick={() => setViewMode('all')}
              className={`px-3 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                viewMode === 'all'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              All ({results.length})
            </button>
          </div>
        </div>
      </div>

      {/* High-Density Rankings Table */}
      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50/80 text-[11px] font-semibold text-slate-500">
              <th className="py-2.5 pl-6 pr-3 w-16">Rank</th>
              <th className="py-2.5 px-3">Precon Deck</th>
              <th className="py-2.5 px-3 w-20">Set</th>
              <th className="py-2.5 px-3 w-28">Released</th>
              <th className="py-2.5 px-3 w-56">Completion</th>
              <th className="py-2.5 px-3 w-32 text-right">Missing Cost</th>
              <th className="py-2.5 pl-3 pr-6 w-28 text-right">Missing Cards</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 text-sm">
            {filteredAndSorted.map((precon) => {
              const isExpanded = expandedRank === precon.rank;
              const isComplete = precon.missingCount === 0;
              const copyId = `${precon.code}-${precon.name}`;

              return (
                <React.Fragment key={`${precon.code}-${precon.name}-${precon.rank}`}>
                  <tr
                    onClick={() => setExpandedRank(isExpanded ? null : precon.rank)}
                    className={`transition-colors cursor-pointer ${
                      isExpanded ? 'bg-blue-50/40' : 'hover:bg-slate-50'
                    }`}
                  >
                    <td className="py-3 pl-6 pr-3 font-mono text-xs font-medium text-slate-500 tabular-nums">
                      #{precon.rank}
                    </td>
                    <td className="py-3 px-3 min-w-[220px]">
                      <div className="font-medium text-slate-900 leading-snug">
                        {precon.name}
                      </div>
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500 mt-0.5">
                        {precon.commanders.length > 0 && (
                          <span className="truncate max-w-xs">
                            {precon.commanders.join(' / ')}
                          </span>
                        )}
                        {precon.commanders.length > 0 && (
                          <span aria-hidden="true" className="text-slate-300">
                            ·
                          </span>
                        )}
                        <a
                          href={getSafeMoxfieldUrl(precon.moxfieldUrl, precon.name)}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={(e) => e.stopPropagation()}
                          className="inline-flex items-center gap-1 text-blue-700 hover:text-blue-800 hover:underline underline-offset-2 whitespace-nowrap shrink-0"
                        >
                          <span>{precon.moxfieldIsDirect ? 'Moxfield' : 'Search Moxfield'}</span>
                          <ExternalLink className="h-3 w-3" />
                        </a>
                      </div>
                    </td>
                    <td className="py-3 px-3 font-mono text-xs text-slate-600">
                      {precon.code || '—'}
                    </td>
                    <td className="py-3 px-3 font-mono text-xs text-slate-600 tabular-nums whitespace-nowrap">
                      {precon.releaseDate}
                    </td>
                    <td className="py-3 px-3">
                      <div className="flex items-center justify-between gap-2 text-xs tabular-nums">
                        <span className="text-slate-700 font-medium">
                          {precon.ownedCount}/{precon.requiredCount} cards
                        </span>
                        <span
                          className={`font-mono font-medium ${
                            isComplete ? 'text-emerald-700' : 'text-slate-600'
                          }`}
                        >
                          {precon.completionPct.toFixed(1)}%
                        </span>
                      </div>
                      <div className="mt-1.5 h-1.5 w-full rounded-full bg-slate-100 overflow-hidden">
                        <div
                          className={`h-full transition-all ${
                            isComplete ? 'bg-emerald-600' : 'bg-blue-700'
                          }`}
                          style={{ width: `${Math.min(100, precon.completionPct)}%` }}
                        />
                      </div>
                    </td>
                    <td className="py-3 px-3 text-right font-mono text-sm font-semibold tabular-nums whitespace-nowrap">
                      <span className={isComplete ? 'text-emerald-700' : 'text-slate-900'}>
                        {currencySymbol}
                        {precon.missingCost.toFixed(2)}
                      </span>
                    </td>
                    <td className="py-3 pl-3 pr-6 text-right">
                      <span className="inline-flex items-center justify-end gap-1.5 text-xs font-medium text-slate-600 tabular-nums whitespace-nowrap">
                        <span>{precon.missingCount}</span>
                        {isExpanded ? (
                          <ChevronDown className="h-4 w-4 text-slate-400" />
                        ) : (
                          <ChevronRight className="h-4 w-4 text-slate-400" />
                        )}
                      </span>
                    </td>
                  </tr>

                  {isExpanded && (() => {
                    const totalDeckCards = precon.cards.reduce((sum, c) => sum + c.qty, 0);
                    const visibleCards: PreconCardDetail[] = precon.cards.filter((card) => {
                      if (cardFilter === 'missing') return card.missingQty > 0;
                      if (cardFilter === 'owned') return card.ownedQty > 0;
                      return true;
                    });

                    return (
                      <tr className="bg-slate-50/70">
                        <td colSpan={7} className="px-6 py-5 border-t border-slate-200/70">
                          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 mb-4">
                            <div>
                              <h4 className="text-xs font-semibold text-slate-900">
                                Full Decklist for {precon.name} ({totalDeckCards} cards)
                              </h4>
                              <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
                                <span className="text-blue-700 font-medium">Blue = owned</span>
                                {' · '}
                                <span>Slate = missing</span>
                                {' · '}
                                <span>
                                  {precon.missingCount} missing ({currencySymbol}
                                  {precon.missingCost.toFixed(2)} {currency.toUpperCase()})
                                </span>
                              </p>
                            </div>

                            <div className="flex flex-wrap items-center gap-2.5">
                              <div
                                className="inline-flex items-center rounded-md bg-slate-200/70 p-0.5"
                                onClick={(e) => e.stopPropagation()}
                              >
                                <button
                                  type="button"
                                  onClick={() => setCardFilter('all')}
                                  className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                                    cardFilter === 'all'
                                      ? 'bg-white text-slate-900 shadow-xs'
                                      : 'text-slate-600 hover:text-slate-900'
                                  }`}
                                >
                                  All ({precon.cards.length})
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setCardFilter('missing')}
                                  className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                                    cardFilter === 'missing'
                                      ? 'bg-white text-slate-900 shadow-xs'
                                      : 'text-slate-600 hover:text-slate-900'
                                  }`}
                                >
                                  Missing ({precon.missingCards.length})
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setCardFilter('owned')}
                                  className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                                    cardFilter === 'owned'
                                      ? 'bg-white text-slate-900 shadow-xs'
                                      : 'text-slate-600 hover:text-slate-900'
                                  }`}
                                >
                                  Owned ({precon.cards.filter((c) => c.ownedQty > 0).length})
                                </button>
                              </div>

                              {precon.missingCards.length > 0 && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    void handleCopyMissing(precon);
                                  }}
                                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                                >
                                  {copiedKey === copyId ? (
                                    <>
                                      <Check className="h-3.5 w-3.5 text-emerald-700" />
                                      <span>Copied missing</span>
                                    </>
                                  ) : (
                                    <>
                                      <Copy className="h-3.5 w-3.5 text-slate-500" />
                                      <span>Copy missing list</span>
                                    </>
                                  )}
                                </button>
                              )}

                              <a
                                href={getSafeMoxfieldUrl(precon.moxfieldUrl, precon.name)}
                                target="_blank"
                                rel="noopener noreferrer"
                                onClick={(e) => e.stopPropagation()}
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-blue-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
                              >
                                <span>{precon.moxfieldIsDirect ? 'View on Moxfield' : 'Search Moxfield'}</span>
                                <ExternalLink className="h-3.5 w-3.5" />
                              </a>
                            </div>
                          </div>

                          {visibleCards.length === 0 ? (
                            <p className="text-xs text-slate-500">
                              No cards match this filter.
                            </p>
                          ) : (
                            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-8 gap-y-1.5 max-h-96 overflow-y-auto pr-2">
                              {visibleCards.map((card) => {
                                const isOwned = card.ownedQty > 0;
                                const isPartial = card.ownedQty > 0 && card.missingQty > 0;
                                const priceStr =
                                  card.unitPrice !== null
                                    ? `${currencySymbol}${card.unitPrice.toFixed(2)}`
                                    : 'N/A';
                                const href = getSafeScryfallUrl(card.scryfallUrl, card.name);

                                return (
                                  <div
                                    key={card.name}
                                    className="flex items-center justify-between gap-2.5 py-1 border-b border-slate-200/60 text-xs"
                                  >
                                    <div className="min-w-0 flex items-center gap-1.5">
                                      <span
                                        className={`font-mono tabular-nums shrink-0 ${
                                          isOwned ? 'text-blue-700 font-medium' : 'text-slate-500'
                                        }`}
                                      >
                                        {card.qty}x
                                      </span>
                                      <a
                                        href={href}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        onClick={(e) => e.stopPropagation()}
                                        title={`Open ${card.name} on Scryfall`}
                                        className={`group inline-flex items-center gap-1 min-w-0 truncate hover:underline underline-offset-2 ${
                                          isOwned
                                            ? 'text-blue-700 hover:text-blue-800 font-medium'
                                            : 'text-slate-800 hover:text-slate-950'
                                        }`}
                                      >
                                        <span className="truncate">{card.name}</span>
                                        <ExternalLink className="h-3 w-3 shrink-0 opacity-0 group-hover:opacity-70 transition-opacity" />
                                      </a>
                                      {card.isCommander && (
                                        <span
                                          className={`text-[10px] shrink-0 ${
                                            isOwned ? 'text-blue-600/80' : 'text-slate-400'
                                          }`}
                                        >
                                          · Cmdr
                                        </span>
                                      )}
                                    </div>

                                    <span className="font-mono tabular-nums shrink-0 text-[11px]">
                                      {card.missingQty === 0 ? (
                                        <span className="text-blue-700">
                                          {card.isBasic ? 'Basic' : 'Owned'}
                                        </span>
                                      ) : isPartial ? (
                                        <span className="text-slate-600">
                                          <span className="text-blue-700">
                                            {card.ownedQty}/{card.qty}
                                          </span>
                                          {' · '}
                                          {priceStr}
                                        </span>
                                      ) : (
                                        <span className="text-slate-600">{priceStr}</span>
                                      )}
                                    </span>
                                  </div>
                                );
                              })}
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })()}
                </React.Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
};
