import React, { useRef, useState } from 'react';
import { FileSpreadsheet, RefreshCw, Upload } from 'lucide-react';
import type { Currency, ParsedCsvData, SyncStatus } from '../types';

interface CollectionControlsProps {
  syncStatus: SyncStatus;
  canRefreshServer: boolean;
  parsedCsv: ParsedCsvData | null;
  nameColumn: string;
  qtyColumn: string;
  currency: Currency;
  isAnalyzing: boolean;
  onFileSelected: (file: File) => void;
  onLoadSample: () => void;
  onPasteCsv: (rawText: string) => void;
  onNameColumnChange: (col: string) => void;
  onQtyColumnChange: (col: string) => void;
  onCurrencyChange: (currency: Currency) => void;
  onRefreshCache: () => void;
  onRunAnalysis: () => void;
}

export const CollectionControls: React.FC<CollectionControlsProps> = ({
  syncStatus,
  canRefreshServer,
  parsedCsv,
  nameColumn,
  qtyColumn,
  currency,
  isAnalyzing,
  onFileSelected,
  onLoadSample,
  onPasteCsv,
  onNameColumnChange,
  onQtyColumnChange,
  onCurrencyChange,
  onRefreshCache,
  onRunAnalysis,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [showPasteBox, setShowPasteBox] = useState(false);
  const [pastedText, setPastedText] = useState('');

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) onFileSelected(file);
  };

  const handlePasteSubmit = () => {
    if (!pastedText.trim()) return;
    onPasteCsv(pastedText);
    setShowPasteBox(false);
    setPastedText('');
  };

  const isSyncing =
    syncStatus.phase === 'syncing_prices' ||
    syncStatus.phase === 'parsing_prices' ||
    syncStatus.phase === 'syncing_decks';

  const syncPercent =
    syncStatus.phase === 'syncing_decks' && syncStatus.decksTotal > 0
      ? Math.round((syncStatus.decksCompleted / syncStatus.decksTotal) * 100)
      : syncStatus.phase === 'parsing_prices'
      ? 35
      : syncStatus.phase === 'syncing_prices'
      ? 15
      : syncStatus.phase === 'ready'
      ? 100
      : 0;

  return (
    <section
      id="upload-section"
      className="bg-white border border-slate-200 rounded-lg p-6"
    >
      <div className="flex flex-col lg:flex-row lg:items-start gap-6">
        {/* Left: CSV Dropzone */}
        <div className="flex-1 min-w-0">
          <div className="flex items-baseline justify-between gap-4 mb-3">
            <h2 className="text-base font-semibold text-slate-900">
              1. Collection CSV
            </h2>
            <div className="flex items-center gap-4 text-xs font-medium">
              <button
                type="button"
                onClick={() => setShowPasteBox((v) => !v)}
                className="text-slate-600 hover:text-slate-900 underline underline-offset-4 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                {showPasteBox ? 'Close paste input' : 'Paste CSV text'}
              </button>
              <button
                type="button"
                onClick={onLoadSample}
                className="text-blue-700 hover:text-blue-800 underline underline-offset-4 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                Try sample collection
              </button>
            </div>
          </div>

          {showPasteBox ? (
            <div className="space-y-3">
              <textarea
                value={pastedText}
                onChange={(e) => setPastedText(e.target.value)}
                rows={5}
                placeholder={'Name,Quantity\nSol Ring,3\nRhystic Study,1\nDelver of Secrets // Insectile Aberration,1'}
                className="w-full rounded-md border border-slate-300 bg-slate-50 px-3 py-2 text-xs font-mono text-slate-900 focus:border-blue-700 focus:bg-white focus:outline-none"
              />
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowPasteBox(false)}
                  className="px-3 py-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 transition-colors cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handlePasteSubmit}
                  className="px-4 py-1.5 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Load Pasted CSV
                </button>
              </div>
            </div>
          ) : (
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragging(true);
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={handleDrop}
              onClick={() => fileInputRef.current?.click()}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  fileInputRef.current?.click();
                }
              }}
              className={`flex flex-col sm:flex-row sm:items-center justify-between gap-4 rounded-md border border-dashed px-5 py-5 transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 ${
                isDragging
                  ? 'border-blue-700 bg-blue-50/60'
                  : 'border-slate-300 bg-slate-50/60 hover:border-slate-400 hover:bg-slate-50'
              }`}
            >
              <input
                ref={fileInputRef}
                type="file"
                accept=".csv,text/csv"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) onFileSelected(file);
                  e.target.value = '';
                }}
              />
              <div className="flex items-center gap-3.5 min-w-0">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md border border-slate-200 bg-white text-slate-700">
                  {parsedCsv ? (
                    <FileSpreadsheet className="h-5 w-5 text-blue-700" />
                  ) : (
                    <Upload className="h-5 w-5 text-slate-500" />
                  )}
                </div>
                <div className="min-w-0">
                  {parsedCsv ? (
                    <>
                      <p className="text-sm font-medium text-slate-900 truncate">
                        {parsedCsv.fileName}
                      </p>
                      <p className="text-xs text-slate-500 tabular-nums mt-0.5">
                        {parsedCsv.rows.length.toLocaleString()} rows ·{' '}
                        {parsedCsv.headers.length} columns detected
                      </p>
                    </>
                  ) : (
                    <>
                      <p className="text-sm font-medium text-slate-900">
                        Drop your collection.csv here, or click to browse
                      </p>
                      <p className="text-xs text-slate-500 mt-0.5">
                        Supports ManaBox, Moxfield, Dragon Shield, Archidekt, and standard CSV exports
                      </p>
                    </>
                  )}
                </div>
              </div>
              <span className="inline-flex items-center justify-center px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0">
                {parsedCsv ? 'Replace File' : 'Select CSV'}
              </span>
            </div>
          )}

          {/* MTGJSON & Scryfall Sync Status Row (unboxed quiet metadata + live progress bar when syncing) */}
          <div className="mt-4 pt-4 border-t border-slate-100">
            <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
              <div className="text-slate-600">
                <span className="font-medium text-slate-800">Dataset:</span>{' '}
                <span>{syncStatus.message}</span>
                {syncStatus.phase === 'ready' && syncStatus.lastSyncedAt && (
                  <span className="text-slate-400 tabular-nums">
                    {' · '}
                    Updated{' '}
                    {new Date(syncStatus.lastSyncedAt).toLocaleDateString(undefined, {
                      year: 'numeric',
                      month: 'short',
                      day: 'numeric',
                    })}
                  </span>
                )}
              </div>
              {canRefreshServer && (
                <button
                  type="button"
                  disabled={isSyncing}
                  onClick={onRefreshCache}
                  className="inline-flex items-center gap-1.5 text-slate-600 hover:text-slate-900 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${isSyncing ? 'animate-spin' : ''}`} />
                  <span>{isSyncing ? 'Syncing...' : 'Refresh API Cache'}</span>
                </button>
              )}
            </div>
            {isSyncing && (
              <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
                <div
                  className="h-full bg-blue-700 transition-all duration-200"
                  style={{ width: `${Math.max(8, syncPercent)}%` }}
                />
              </div>
            )}
          </div>
        </div>

        {/* Right: Column Mapping & Currency Controls */}
        <div className="w-full lg:w-[340px] shrink-0 lg:border-l lg:border-slate-200 lg:pl-6 space-y-4">
          <h2 className="text-base font-semibold text-slate-900">
            2. Match Options
          </h2>

          <div className="grid grid-cols-2 lg:grid-cols-1 gap-3">
            <div>
              <label
                htmlFor="card-name-col"
                className="block text-xs font-medium text-slate-600 mb-1"
              >
                Card Name Column
              </label>
              <select
                id="card-name-col"
                value={nameColumn}
                disabled={!parsedCsv}
                onChange={(e) => onNameColumnChange(e.target.value)}
                className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-900 disabled:bg-slate-50 disabled:text-slate-400 focus:border-blue-700 focus:outline-none"
              >
                {parsedCsv ? (
                  parsedCsv.headers.map((header) => (
                    <option key={header} value={header}>
                      {header}
                    </option>
                  ))
                ) : (
                  <option value={nameColumn}>{nameColumn}</option>
                )}
              </select>
            </div>

            <div>
              <label
                htmlFor="quantity-col"
                className="block text-xs font-medium text-slate-600 mb-1"
              >
                Quantity Column
              </label>
              <select
                id="quantity-col"
                value={qtyColumn}
                disabled={!parsedCsv}
                onChange={(e) => onQtyColumnChange(e.target.value)}
                className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-900 disabled:bg-slate-50 disabled:text-slate-400 focus:border-blue-700 focus:outline-none"
              >
                {parsedCsv ? (
                  parsedCsv.headers.map((header) => (
                    <option key={header} value={header}>
                      {header}
                    </option>
                  ))
                ) : (
                  <option value={qtyColumn}>{qtyColumn}</option>
                )}
              </select>
            </div>
          </div>

          <div className="flex items-center justify-between gap-3 pt-1">
            <div>
              <span className="block text-xs font-medium text-slate-600">
                Scryfall Currency
              </span>
              <span className="text-[11px] text-slate-500">
                Lowest non-foil price
              </span>
            </div>
            <div className="inline-flex items-center rounded-md bg-slate-100 p-1">
              <button
                type="button"
                onClick={() => onCurrencyChange('usd')}
                className={`px-3 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  currency === 'usd'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                USD ($)
              </button>
              <button
                type="button"
                onClick={() => onCurrencyChange('eur')}
                className={`px-3 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  currency === 'eur'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                EUR (€)
              </button>
            </div>
          </div>

          <button
            type="button"
            disabled={!parsedCsv || isSyncing || isAnalyzing}
            onClick={onRunAnalysis}
            className="w-full py-2.5 px-4 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:bg-slate-300 disabled:text-slate-500 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            {isAnalyzing
              ? 'Calculating Rankings...'
              : isSyncing
              ? 'Waiting for API Cache...'
              : 'Rank Commander Precons'}
          </button>
        </div>
      </div>
    </section>
  );
};
