import { useCallback, useEffect, useState } from 'react';
import { Download } from 'lucide-react';
import { CollectionControls } from './components/CollectionControls';
import { PreconTable } from './components/PreconTable';
import type {
  AnalysisResponse,
  Currency,
  ParsedCsvData,
  SyncStatus,
} from './types';
import {
  analyzeStaticCollection,
  type StaticPreconsDataset,
  type StaticPriceMap,
} from './utils/analyzer';
import {
  SAMPLE_COLLECTION_CSV,
  detectColumns,
  downloadPreconMatchesCsv,
  extractCollectionItems,
  parseCsvText,
} from './utils/csv';

const INITIAL_SYNC_STATUS: SyncStatus = {
  phase: 'idle',
  message: 'Loading MTGJSON precon decks and Scryfall prices...',
  decksTotal: 0,
  decksCompleted: 0,
  pricedCardsCount: 0,
  lastSyncedAt: null,
  error: null,
};

export default function App() {
  const [syncStatus, setSyncStatus] = useState<SyncStatus>(INITIAL_SYNC_STATUS);
  const [staticDataset, setStaticDataset] = useState<StaticPreconsDataset | null>(null);
  const [staticPriceMap, setStaticPriceMap] = useState<StaticPriceMap | null>(null);
  const [hasApiServer, setHasApiServer] = useState(false);
  const [parsedCsv, setParsedCsv] = useState<ParsedCsvData | null>(null);
  const [nameColumn, setNameColumn] = useState('Name');
  const [qtyColumn, setQtyColumn] = useState('Quantity');
  const [currency, setCurrency] = useState<Currency>('usd');
  const [analysis, setAnalysis] = useState<AnalysisResponse | null>(null);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const pollSyncStatus = useCallback(async () => {
    try {
      const resp = await fetch('/api/sync/status');
      const contentType = resp.headers.get('content-type') ?? '';
      if (!resp.ok || !contentType.includes('application/json')) return false;
      const data = (await resp.json()) as SyncStatus;
      setHasApiServer(true);
      setSyncStatus(data);
      return true;
    } catch {
      return false;
    }
  }, []);

  useEffect(() => {
    let cancelled = false;

    const initData = async () => {
      try {
        const baseUrl = import.meta.env.BASE_URL || './';
        const [preconsResp, pricesResp] = await Promise.all([
          fetch(`${baseUrl}data/precons.json`),
          fetch(`${baseUrl}data/price_map.json`),
        ]);

        const preconsCt = preconsResp.headers.get('content-type') ?? '';
        const pricesCt = pricesResp.headers.get('content-type') ?? '';

        if (
          preconsResp.ok &&
          pricesResp.ok &&
          preconsCt.includes('application/json') &&
          pricesCt.includes('application/json')
        ) {
          const [dataset, priceMap] = (await Promise.all([
            preconsResp.json(),
            pricesResp.json(),
          ])) as [StaticPreconsDataset, StaticPriceMap];

          if (cancelled) return;
          setStaticDataset(dataset);
          setStaticPriceMap(priceMap);
          setSyncStatus({
            phase: 'ready',
            message: `${dataset.precons.length} Commander precons · ${dataset.pricedCardsCount.toLocaleString()} priced cards`,
            decksTotal: dataset.precons.length,
            decksCompleted: dataset.precons.length,
            pricedCardsCount: dataset.pricedCardsCount,
            lastSyncedAt: dataset.generatedAt,
            error: null,
          });

          // Check quietly if an optional Express backend is also attached
          void fetch('/api/sync/status')
            .then((r) => {
              const ct = r.headers.get('content-type') ?? '';
              if (!cancelled && r.ok && ct.includes('application/json')) {
                setHasApiServer(true);
              }
            })
            .catch(() => {});
          return;
        }
      } catch {
        // Fall through to Express backend sync if static files are absent
      }

      if (!cancelled) {
        await pollSyncStatus();
      }
    };

    void initData();
    return () => {
      cancelled = true;
    };
  }, [pollSyncStatus]);

  useEffect(() => {
    if (staticDataset && staticPriceMap) return;
    const isActive =
      syncStatus.phase === 'idle' ||
      syncStatus.phase === 'syncing_prices' ||
      syncStatus.phase === 'parsing_prices' ||
      syncStatus.phase === 'syncing_decks';

    if (!isActive) return;

    const timer = window.setInterval(() => {
      void pollSyncStatus();
    }, 1000);
    return () => window.clearInterval(timer);
  }, [staticDataset, staticPriceMap, syncStatus.phase, pollSyncStatus]);

  const runAnalysis = useCallback(
    async (
      csvData: ParsedCsvData,
      selectedNameCol: string,
      selectedQtyCol: string,
      selectedCurrency: Currency
    ) => {
      setErrorMessage(null);
      const items = extractCollectionItems(
        csvData.rows,
        selectedNameCol,
        selectedQtyCol
      );

      if (items.length === 0) {
        setErrorMessage(
          `No valid card rows found using columns "${selectedNameCol}" and "${selectedQtyCol}". Adjust the column mapping and try again.`
        );
        setAnalysis(null);
        return;
      }

      if (staticDataset && staticPriceMap) {
        const result = analyzeStaticCollection(
          items,
          selectedCurrency,
          staticDataset,
          staticPriceMap
        );
        setAnalysis(result);
        return;
      }

      setIsAnalyzing(true);
      try {
        const resp = await fetch('/api/analyze', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ items, currency: selectedCurrency }),
        });

        const payload = await resp.json();
        if (!resp.ok) {
          throw new Error(payload?.error || 'Failed to evaluate Commander precons.');
        }

        setAnalysis(payload as AnalysisResponse);
      } catch (err) {
        setErrorMessage(
          err instanceof Error ? err.message : 'Unable to analyze collection.'
        );
      } finally {
        setIsAnalyzing(false);
      }
    },
    [staticDataset, staticPriceMap]
  );

  // Automatically re-run analysis when cache finishes syncing if a CSV is already loaded
  useEffect(() => {
    if (syncStatus.phase === 'ready' && parsedCsv && !analysis && !isAnalyzing) {
      void runAnalysis(parsedCsv, nameColumn, qtyColumn, currency);
    }
  }, [syncStatus.phase, parsedCsv, analysis, isAnalyzing, nameColumn, qtyColumn, currency, runAnalysis]);

  const handleLoadRawCsv = useCallback(
    (rawText: string, fileName: string) => {
      setErrorMessage(null);
      try {
        const parsed = parseCsvText(rawText, fileName);
        const detected = detectColumns(parsed.headers);
        setParsedCsv(parsed);
        setNameColumn(detected.nameCol);
        setQtyColumn(detected.qtyCol);

        if (syncStatus.phase === 'ready') {
          void runAnalysis(parsed, detected.nameCol, detected.qtyCol, currency);
        }
      } catch (err) {
        setErrorMessage(
          err instanceof Error ? err.message : 'Could not parse CSV file.'
        );
      }
    },
    [syncStatus.phase, currency, runAnalysis]
  );

  const handleFileSelected = (file: File) => {
    const reader = new FileReader();
    reader.onload = () => {
      const text = typeof reader.result === 'string' ? reader.result : '';
      handleLoadRawCsv(text, file.name);
    };
    reader.onerror = () => {
      setErrorMessage('Failed to read the selected file.');
    };
    reader.readAsText(file);
  };

  const handleLoadSample = () => {
    handleLoadRawCsv(SAMPLE_COLLECTION_CSV, 'sample_collection.csv');
  };

  const handleCurrencyChange = (nextCurrency: Currency) => {
    setCurrency(nextCurrency);
    if (parsedCsv && syncStatus.phase === 'ready') {
      void runAnalysis(parsedCsv, nameColumn, qtyColumn, nextCurrency);
    }
  };

  const handleRefreshCache = async () => {
    setErrorMessage(null);
    try {
      const resp = await fetch('/api/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ forceRefresh: true }),
      });
      if (resp.ok) {
        setStaticDataset(null);
        setStaticPriceMap(null);
        setAnalysis(null);
        const nextStatus = (await resp.json()) as SyncStatus;
        setSyncStatus(nextStatus);
      }
    } catch {
      setErrorMessage('Could not start API cache refresh.');
    }
  };

  const currencySymbol = currency === 'eur' ? '€' : '$';

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 text-slate-900">
      {/* Three-Zone Top Bar */}
      <header className="bg-white border-b border-slate-200">
        <div className="max-w-[1200px] mx-auto px-6 h-16 flex items-center justify-between gap-8">
          <a
            href="#top"
            className="text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
          >
            Precon Matcher
          </a>

          <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600">
            <a
              href="#upload-section"
              className="hover:text-slate-900 hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
            >
              Upload CSV
            </a>
            <a
              href="#rankings-section"
              className="hover:text-slate-900 hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
            >
              Rankings
            </a>
            <a
              href="#methodology-section"
              className="hover:text-slate-900 hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
            >
              Matching Rules
            </a>
          </nav>

          <div className="shrink-0">
            <button
              type="button"
              disabled={!analysis || analysis.results.length === 0}
              onClick={() => {
                if (analysis) {
                  downloadPreconMatchesCsv(analysis.results, currency);
                }
              }}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 disabled:bg-slate-200 disabled:text-slate-500 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Download className="h-3.5 w-3.5" />
              <span>Export precon_matches.csv</span>
            </button>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main id="top" className="flex-1 w-full max-w-[1200px] mx-auto px-6 py-8 space-y-6">
        <div className="max-w-2xl">
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 text-balance">
            Commander Precon Completion & Cost Ranker
          </h1>
          <p className="text-sm text-slate-600 mt-1.5">
            Compare your collection CSV against every official MTGJSON Commander
            preconstructed deck and rank them from lowest to highest Scryfall
            missing-card cost.
          </p>
        </div>

        {(errorMessage || syncStatus.phase === 'error') && (
          <div
            role="alert"
            className="rounded-md border border-red-200 bg-red-50 px-4 py-3 text-xs font-medium text-red-800"
          >
            {errorMessage || syncStatus.error}
          </div>
        )}

        <CollectionControls
          syncStatus={syncStatus}
          canRefreshServer={hasApiServer}
          parsedCsv={parsedCsv}
          nameColumn={nameColumn}
          qtyColumn={qtyColumn}
          currency={currency}
          isAnalyzing={isAnalyzing}
          onFileSelected={handleFileSelected}
          onLoadSample={handleLoadSample}
          onPasteCsv={(text) => handleLoadRawCsv(text, 'pasted_collection.csv')}
          onNameColumnChange={(col) => {
            setNameColumn(col);
            if (parsedCsv && syncStatus.phase === 'ready') {
              void runAnalysis(parsedCsv, col, qtyColumn, currency);
            }
          }}
          onQtyColumnChange={(col) => {
            setQtyColumn(col);
            if (parsedCsv && syncStatus.phase === 'ready') {
              void runAnalysis(parsedCsv, nameColumn, col, currency);
            }
          }}
          onCurrencyChange={handleCurrencyChange}
          onRefreshCache={handleRefreshCache}
          onRunAnalysis={() => {
            if (parsedCsv) {
              void runAnalysis(parsedCsv, nameColumn, qtyColumn, currency);
            }
          }}
        />

        {/* Summary Metrics Strip */}
        {analysis && (
          <section className="bg-white border border-slate-200 rounded-lg grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-slate-200">
            <div className="px-6 py-4">
              <div className="text-xs font-medium text-slate-500">
                Collection Cards
              </div>
              <div className="mt-1 text-xl font-semibold text-slate-900 font-mono tabular-nums">
                {analysis.summary.totalCollectionCards.toLocaleString()}
              </div>
              <div className="text-xs text-slate-500 mt-0.5 tabular-nums">
                {analysis.summary.uniqueNormalizedCards.toLocaleString()} unique names
              </div>
            </div>

            <div className="px-6 py-4">
              <div className="text-xs font-medium text-slate-500">
                Commander Precons
              </div>
              <div className="mt-1 text-xl font-semibold text-slate-900 font-mono tabular-nums">
                {analysis.summary.preconsEvaluated}
              </div>
              <div className="text-xs text-slate-500 mt-0.5">
                Official MTGJSON decklists
              </div>
            </div>

            <div className="px-6 py-4">
              <div className="text-xs font-medium text-slate-500">
                Lowest Cost to Complete
              </div>
              <div className="mt-1 text-xl font-semibold text-slate-900 font-mono tabular-nums">
                {currencySymbol}
                {analysis.summary.lowestMissingCost.toFixed(2)}
              </div>
              <div className="text-xs text-slate-500 mt-0.5 truncate">
                {analysis.results[0]?.name ?? '—'}
              </div>
            </div>

            <div className="px-6 py-4">
              <div className="text-xs font-medium text-slate-500">
                Highest Completion
              </div>
              <div className="mt-1 text-xl font-semibold text-slate-900 font-mono tabular-nums">
                {analysis.summary.highestCompletionPct.toFixed(1)}%
              </div>
              <div className="text-xs text-slate-500 mt-0.5">
                Basic lands excluded
              </div>
            </div>
          </section>
        )}

        <PreconTable
          results={analysis?.results ?? []}
          currency={currency}
          isLoading={isAnalyzing}
          hasCollection={Boolean(parsedCsv)}
          onLoadSample={handleLoadSample}
        />

        {/* Matching Rules Footnote */}
        <section
          id="methodology-section"
          className="border-t border-slate-200 pt-6 grid grid-cols-1 md:grid-cols-3 gap-6 text-xs text-slate-600"
        >
          <div>
            <h3 className="font-semibold text-slate-900 mb-1">
              Name Normalization
            </h3>
            <p className="leading-relaxed">
              Matches strictly by card name, ignoring set codes, collector
              numbers, and foil status. Double-faced and split names strip
              everything from <span className="font-mono text-slate-800">//</span>{' '}
              onward.
            </p>
          </div>
          <div>
            <h3 className="font-semibold text-slate-900 mb-1">
              Basic Lands Excluded
            </h3>
            <p className="leading-relaxed">
              Plains, Island, Swamp, Mountain, Forest, and Wastes are omitted
              from missing-card totals and completion percentages so results
              focus on non-basic cards.
            </p>
          </div>
          <div>
            <h3 className="font-semibold text-slate-900 mb-1">
              Local API Caching
            </h3>
            <p className="leading-relaxed">
              MTGJSON Commander decklists and Scryfall Default Cards lowest
              non-foil prices are cached locally on the server for fast repeat
              runs.
            </p>
          </div>
        </section>
      </main>
    </div>
  );
}
