import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import readline from 'node:readline';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import zlib from 'node:zlib';

export interface CollectionItemInput {
  name: string;
  quantity: number;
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

export interface SyncStatus {
  phase: 'idle' | 'syncing_prices' | 'parsing_prices' | 'syncing_decks' | 'ready' | 'error';
  message: string;
  decksTotal: number;
  decksCompleted: number;
  pricedCardsCount: number;
  lastSyncedAt: string | null;
  error: string | null;
}

interface DeckListEntry {
  code?: string;
  fileName?: string;
  name?: string;
  releaseDate?: string;
  type?: string;
}

interface DeckCardEntry {
  name?: string;
  count?: number;
  setCode?: string;
  number?: string;
}

interface CompiledCardEntry {
  normName: string;
  displayName: string;
  count: number;
  isBasic: boolean;
  isCommander: boolean;
  scryfallUrl: string;
}

interface CompiledPrecon {
  name: string;
  code: string;
  releaseDate: string;
  commanders: string[];
  moxfieldUrl: string;
  moxfieldIsDirect: boolean;
  requiredCards: CompiledCardEntry[];
  allCards: CompiledCardEntry[];
  totalRequired: number;
}

interface MoxfieldPreconEntry {
  moxName: string;
  url: string;
}

interface PriceMaps {
  usd: Record<string, number>;
  eur: Record<string, number>;
}

const CACHE_DIR = path.resolve(process.cwd(), 'cache');
const DECK_CACHE_DIR = path.join(CACHE_DIR, 'decks');
const DECK_LIST_CACHE_PATH = path.join(CACHE_DIR, 'DeckList.json');
const PRICE_MAP_CACHE_PATH = path.join(CACHE_DIR, 'price_map.json');
const MOXFIELD_PRECONS_CACHE_PATH = path.join(CACHE_DIR, 'moxfield_precons.json');
const SCRYFALL_BULK_GZ_PATH = path.join(CACHE_DIR, 'scryfall_default_cards.jsonl.gz');
const SCRYFALL_BULK_JSON_PATH = path.join(CACHE_DIR, 'scryfall_default_cards.json');

const MTGJSON_DECK_LIST_URL = 'https://mtgjson.com/api/v5/DeckList.json';
const MTGJSON_DECK_BASE_URL = 'https://mtgjson.com/api/v5/decks';
const SCRYFALL_BULK_META_URL = 'https://api.scryfall.com/bulk-data';
const MOXFIELD_PRECONS_INDEX_API =
  'https://api.github.com/repos/Westly/CommanderPrecons/contents/precon_json';

const TARGET_DECK_TYPE = 'Commander Deck';
const CACHE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const REQUEST_DELAY_MS = 110;
const USER_AGENT = 'PreconMatcherWeb/1.0 (https://mtgjson.com; https://scryfall.com)';

const BASIC_LANDS = new Set([
  'plains',
  'island',
  'swamp',
  'mountain',
  'forest',
  'wastes',
]);

const IGNORED_LAYOUTS = new Set([
  'token',
  'double_faced_token',
  'emblem',
  'art_series',
]);

let lastRequestAt = 0;
let compiledPrecons: CompiledPrecon[] = [];
let priceMaps: PriceMaps = { usd: {}, eur: {} };
let activeSyncPromise: Promise<void> | null = null;

const status: SyncStatus = {
  phase: 'idle',
  message: 'Waiting to load MTGJSON and Scryfall data.',
  decksTotal: 0,
  decksCompleted: 0,
  pricedCardsCount: 0,
  lastSyncedAt: null,
  error: null,
};

export function normalizeCardName(name: string): string {
  if (!name) return '';
  const frontFace = name.split('//', 1)[0];
  return frontFace.trim().toLowerCase();
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function rateLimitedFetch(url: string): Promise<Response> {
  const now = Date.now();
  const elapsed = now - lastRequestAt;
  if (elapsed < REQUEST_DELAY_MS) {
    await sleep(REQUEST_DELAY_MS - elapsed);
  }
  const response = await fetch(url, {
    headers: {
      'User-Agent': USER_AGENT,
      Accept: 'application/json',
    },
  });
  lastRequestAt = Date.now();
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} fetching ${url}`);
  }
  return response;
}

async function isCacheFresh(filePath: string): Promise<boolean> {
  try {
    const stat = await fsp.stat(filePath);
    if (stat.size === 0) return false;
    return Date.now() - stat.mtimeMs < CACHE_MAX_AGE_MS;
  } catch {
    return false;
  }
}

function resolveDeckCachePath(fileName: string): string {
  const safeBase = path.basename(fileName);
  const resolved = path.resolve(DECK_CACHE_DIR, `${safeBase}.json`);
  if (!resolved.startsWith(DECK_CACHE_DIR + path.sep)) {
    throw new Error(`Invalid deck filename: ${fileName}`);
  }
  return resolved;
}

async function ensurePriceMaps(forceRefresh: boolean): Promise<PriceMaps> {
  if (!forceRefresh && (await isCacheFresh(PRICE_MAP_CACHE_PATH))) {
    status.phase = 'parsing_prices';
    status.message = 'Loading cached Scryfall price map...';
    const raw = await fsp.readFile(PRICE_MAP_CACHE_PATH, 'utf-8');
    const parsed = JSON.parse(raw) as PriceMaps;
    if (parsed.usd && Object.keys(parsed.usd).length > 0) {
      return parsed;
    }
  }

  let bulkFilePath: string | null = null;
  if (!forceRefresh) {
    if (await isCacheFresh(SCRYFALL_BULK_GZ_PATH)) {
      bulkFilePath = SCRYFALL_BULK_GZ_PATH;
    } else if (await isCacheFresh(SCRYFALL_BULK_JSON_PATH)) {
      bulkFilePath = SCRYFALL_BULK_JSON_PATH;
    }
  }

  if (!bulkFilePath) {
    status.phase = 'syncing_prices';
    status.message = 'Fetching Scryfall Default Cards metadata...';
    const metaResp = await rateLimitedFetch(SCRYFALL_BULK_META_URL);
    const metaJson = (await metaResp.json()) as {
      data?: Array<{
        type?: string;
        jsonl_download_uri?: string;
        download_uri?: string;
      }>;
    };
    const defaultCards = (metaJson.data ?? []).find((d) => d.type === 'default_cards');
    const downloadUri = defaultCards?.jsonl_download_uri || defaultCards?.download_uri;
    if (!downloadUri) {
      throw new Error('Scryfall bulk-data response did not include a default_cards download URL.');
    }

    const isGzippedJsonl = downloadUri.includes('.jsonl.gz');
    const targetPath = isGzippedJsonl ? SCRYFALL_BULK_GZ_PATH : SCRYFALL_BULK_JSON_PATH;
    const tempPath = `${targetPath}.tmp`;

    status.message = 'Downloading Scryfall Default Cards bulk pricing (~85 MB)...';
    const bulkResp = await rateLimitedFetch(downloadUri);
    if (!bulkResp.body) {
      throw new Error('Empty response body from Scryfall bulk download.');
    }

    const nodeStream = Readable.fromWeb(bulkResp.body as Parameters<typeof Readable.fromWeb>[0]);
    await pipeline(nodeStream, fs.createWriteStream(tempPath));
    await fsp.rename(tempPath, targetPath);
    bulkFilePath = targetPath;
  }

  status.phase = 'parsing_prices';
  status.message = 'Indexing lowest non-foil USD and EUR prices...';

  const usdMap: Record<string, number> = {};
  const eurMap: Record<string, number> = {};

  const processCard = (card: {
    name?: string;
    digital?: boolean;
    layout?: string;
    finishes?: string[];
    prices?: { usd?: string | null; eur?: string | null };
  }) => {
    if (card.digital) return;
    if (card.layout && IGNORED_LAYOUTS.has(card.layout)) return;
    if (Array.isArray(card.finishes) && !card.finishes.includes('nonfoil')) return;

    const normName = normalizeCardName(card.name ?? '');
    if (!normName) return;

    const rawUsd = card.prices?.usd;
    if (rawUsd) {
      const val = Number.parseFloat(rawUsd);
      if (Number.isFinite(val) && (usdMap[normName] === undefined || val < usdMap[normName])) {
        usdMap[normName] = val;
      }
    }

    const rawEur = card.prices?.eur;
    if (rawEur) {
      const val = Number.parseFloat(rawEur);
      if (Number.isFinite(val) && (eurMap[normName] === undefined || val < eurMap[normName])) {
        eurMap[normName] = val;
      }
    }
  };

  if (bulkFilePath.endsWith('.jsonl.gz')) {
    const gunzip = zlib.createGunzip();
    const input = fs.createReadStream(bulkFilePath).pipe(gunzip);
    const rl = readline.createInterface({ input, crlfDelay: Infinity });
    for await (const line of rl) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      processCard(JSON.parse(trimmed));
    }
  } else {
    const raw = await fsp.readFile(bulkFilePath, 'utf-8');
    const cards = JSON.parse(raw) as Array<Record<string, unknown>>;
    for (const card of cards) {
      processCard(card as Parameters<typeof processCard>[0]);
    }
  }

  const maps: PriceMaps = { usd: usdMap, eur: eurMap };
  await fsp.writeFile(PRICE_MAP_CACHE_PATH, JSON.stringify(maps), 'utf-8');
  return maps;
}

async function fetchDeckList(forceRefresh: boolean): Promise<DeckListEntry[]> {
  let payload: { data?: DeckListEntry[] };

  if (!forceRefresh && (await isCacheFresh(DECK_LIST_CACHE_PATH))) {
    const raw = await fsp.readFile(DECK_LIST_CACHE_PATH, 'utf-8');
    payload = JSON.parse(raw) as { data?: DeckListEntry[] };
  } else {
    status.phase = 'syncing_decks';
    status.message = 'Fetching official deck index from MTGJSON...';
    const resp = await rateLimitedFetch(MTGJSON_DECK_LIST_URL);
    payload = (await resp.json()) as { data?: DeckListEntry[] };
    await fsp.writeFile(DECK_LIST_CACHE_PATH, JSON.stringify(payload), 'utf-8');
  }

  return (payload.data ?? []).filter(
    (deck) => deck.type === TARGET_DECK_TYPE && typeof deck.fileName === 'string' && deck.fileName.length > 0
  );
}

async function loadOrDownloadDeck(fileName: string): Promise<{
  name?: string;
  code?: string;
  releaseDate?: string;
  commander?: DeckCardEntry[];
  mainBoard?: DeckCardEntry[];
}> {
  const localPath = resolveDeckCachePath(fileName);
  try {
    const stat = await fsp.stat(localPath);
    if (stat.size > 0) {
      const raw = await fsp.readFile(localPath, 'utf-8');
      const parsed = JSON.parse(raw) as { data?: Record<string, unknown> } & Record<string, unknown>;
      return (parsed.data ?? parsed) as ReturnType<typeof loadOrDownloadDeck> extends Promise<infer T> ? T : never;
    }
  } catch {
    // Not cached yet
  }

  const url = `${MTGJSON_DECK_BASE_URL}/${encodeURIComponent(fileName)}.json`;
  const resp = await rateLimitedFetch(url);
  const payload = (await resp.json()) as { data?: Record<string, unknown> } & Record<string, unknown>;
  await fsp.writeFile(localPath, JSON.stringify(payload), 'utf-8');
  return (payload.data ?? payload) as ReturnType<typeof loadOrDownloadDeck> extends Promise<infer T> ? T : never;
}

function normalizePreconTitle(name: string, stripCollectors = false): string {
  let cleaned = name
    .replace(/\s*\([^)]*\)\s*$/g, '')
    .replace(/&/g, ' and ');
  if (stripCollectors) {
    cleaned = cleaned.replace(/collector['’]?s edition/gi, '');
  }
  return cleaned
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

async function ensureMoxfieldPrecons(forceRefresh: boolean): Promise<MoxfieldPreconEntry[]> {
  if (!forceRefresh && (await isCacheFresh(MOXFIELD_PRECONS_CACHE_PATH))) {
    try {
      const raw = await fsp.readFile(MOXFIELD_PRECONS_CACHE_PATH, 'utf-8');
      const parsed = JSON.parse(raw) as MoxfieldPreconEntry[];
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed;
      }
    } catch {
      // Rebuild cache if corrupted
    }
  }

  try {
    status.message = 'Fetching official Moxfield precon decklist links...';
    const listResp = await fetch(MOXFIELD_PRECONS_INDEX_API, {
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'application/vnd.github+json',
      },
    });
    if (!listResp.ok) {
      throw new Error(`GitHub API HTTP ${listResp.status}`);
    }
    const files = (await listResp.json()) as Array<{ download_url?: string }>;
    const downloadUrls = files
      .map((f) => f.download_url)
      .filter((u): u is string => typeof u === 'string' && u.startsWith('https://'));

    const entries: MoxfieldPreconEntry[] = [];
    const batchSize = 16;
    for (let i = 0; i < downloadUrls.length; i += batchSize) {
      const batch = downloadUrls.slice(i, i + batchSize);
      const batchResults = await Promise.all(
        batch.map(async (url) => {
          try {
            const resp = await fetch(url, {
              headers: {
                'User-Agent': USER_AGENT,
                Range: 'bytes=0-1536',
              },
            });
            if (!resp.ok) return null;
            const snippet = await resp.text();
            const nameMatch = snippet.match(/"name"\s*:\s*"([^"]+)"/);
            const urlMatch = snippet.match(
              /"publicUrl"\s*:\s*"(https:\/\/(?:www\.)?moxfield\.com\/decks\/[^"]+)"/
            );
            if (!nameMatch || !urlMatch) return null;
            return {
              moxName: nameMatch[1],
              url: urlMatch[1].replace('https://www.moxfield.com/', 'https://moxfield.com/'),
            };
          } catch {
            return null;
          }
        })
      );
      for (const item of batchResults) {
        if (item) entries.push(item);
      }
    }

    if (entries.length > 0) {
      await fsp.writeFile(MOXFIELD_PRECONS_CACHE_PATH, JSON.stringify(entries), 'utf-8');
    }
    return entries;
  } catch (err) {
    console.warn('Could not refresh Moxfield precon links (using fallback):', err);
    try {
      const raw = await fsp.readFile(MOXFIELD_PRECONS_CACHE_PATH, 'utf-8');
      const parsed = JSON.parse(raw) as MoxfieldPreconEntry[];
      if (Array.isArray(parsed)) return parsed;
    } catch {
      // No prior cache
    }
    return [];
  }
}

function resolveMoxfieldUrl(
  deckName: string,
  setCode: string,
  releaseDate: string,
  moxfieldIndex: Map<string, MoxfieldPreconEntry[]>,
  moxfieldFallbackIndex: Map<string, MoxfieldPreconEntry[]>
): { moxfieldUrl: string; moxfieldIsDirect: boolean } {
  const exactKey = normalizePreconTitle(deckName, false);
  const baseKey = normalizePreconTitle(deckName, true);
  const candidates = moxfieldIndex.get(exactKey) ?? moxfieldFallbackIndex.get(baseKey);

  if (candidates && candidates.length > 0) {
    if (candidates.length === 1) {
      return { moxfieldUrl: candidates[0].url, moxfieldIsDirect: true };
    }

    const releaseYear = releaseDate.slice(0, 4);
    const isAnthology = setCode === 'CMA' || setCode === 'CM2';

    const bestMatch =
      candidates.find((c) => {
        const lower = c.moxName.toLowerCase();
        if (isAnthology) return lower.includes('anthology');
        return releaseYear.length === 4 && lower.includes(releaseYear);
      }) ??
      candidates.find((c) => !c.moxName.toLowerCase().includes('anthology')) ??
      candidates[0];

    return { moxfieldUrl: bestMatch.url, moxfieldIsDirect: true };
  }

  const searchQuery = deckName.replace(/\s*\([^)]*\)\s*$/g, '').trim();
  return {
    moxfieldUrl: `https://moxfield.com/decks/public?q=${encodeURIComponent(searchQuery)}&authorUserNames=WizardsOfTheCoast`,
    moxfieldIsDirect: false,
  };
}

function buildScryfallUrl(card: DeckCardEntry, displayName: string): string {
  if (card.setCode && card.number) {
    return `https://scryfall.com/card/${encodeURIComponent(card.setCode.toLowerCase())}/${encodeURIComponent(card.number)}`;
  }
  return `https://scryfall.com/search?q=${encodeURIComponent(`!"${displayName}"`)}`;
}

function compileDeck(
  meta: DeckListEntry,
  data: Awaited<ReturnType<typeof loadOrDownloadDeck>>,
  moxfieldIndex: Map<string, MoxfieldPreconEntry[]>,
  moxfieldFallbackIndex: Map<string, MoxfieldPreconEntry[]>
): CompiledPrecon {
  const commanderList = data.commander ?? [];
  const mainBoardList = data.mainBoard ?? [];

  const cardMap = new Map<string, CompiledCardEntry>();

  const addCards = (entries: DeckCardEntry[], isCommander: boolean) => {
    for (const card of entries) {
      const rawName = card.name ?? '';
      const normName = normalizeCardName(rawName);
      if (!normName) continue;

      const count = Math.max(1, Number(card.count ?? 1) || 1);
      const existing = cardMap.get(normName);
      if (existing) {
        existing.count += count;
        if (isCommander) existing.isCommander = true;
      } else {
        cardMap.set(normName, {
          normName,
          displayName: rawName,
          count,
          isBasic: BASIC_LANDS.has(normName),
          isCommander,
          scryfallUrl: buildScryfallUrl(card, rawName),
        });
      }
    }
  };

  addCards(commanderList, true);
  addCards(mainBoardList, false);

  const allCards = Array.from(cardMap.values());
  const requiredCards = allCards.filter((item) => !item.isBasic);
  const totalRequired = requiredCards.reduce((sum, item) => sum + item.count, 0);

  const deckName = meta.name || data.name || 'Unknown Precon';
  const deckCode = meta.code || data.code || '';
  const deckReleaseDate = meta.releaseDate || data.releaseDate || 'Unknown';
  const { moxfieldUrl, moxfieldIsDirect } = resolveMoxfieldUrl(
    deckName,
    deckCode,
    deckReleaseDate,
    moxfieldIndex,
    moxfieldFallbackIndex
  );

  return {
    name: deckName,
    code: deckCode,
    releaseDate: deckReleaseDate,
    commanders: commanderList.map((c) => c.name || '').filter(Boolean),
    moxfieldUrl,
    moxfieldIsDirect,
    requiredCards,
    allCards,
    totalRequired,
  };
}

export async function syncData(forceRefresh = false): Promise<void> {
  if (activeSyncPromise) {
    return activeSyncPromise;
  }

  activeSyncPromise = (async () => {
    try {
      await fsp.mkdir(DECK_CACHE_DIR, { recursive: true });
      status.error = null;

      priceMaps = await ensurePriceMaps(forceRefresh);
      status.pricedCardsCount = Object.keys(priceMaps.usd).length;

      const moxfieldEntries = await ensureMoxfieldPrecons(forceRefresh);
      const moxfieldIndex = new Map<string, MoxfieldPreconEntry[]>();
      const moxfieldFallbackIndex = new Map<string, MoxfieldPreconEntry[]>();

      for (const entry of moxfieldEntries) {
        const exactKey = normalizePreconTitle(entry.moxName, false);
        const exactList = moxfieldIndex.get(exactKey) ?? [];
        exactList.push(entry);
        moxfieldIndex.set(exactKey, exactList);

        const baseKey = normalizePreconTitle(entry.moxName, true);
        const baseList = moxfieldFallbackIndex.get(baseKey) ?? [];
        baseList.push(entry);
        moxfieldFallbackIndex.set(baseKey, baseList);
      }

      const commanderDecks = await fetchDeckList(forceRefresh);
      status.phase = 'syncing_decks';
      status.decksTotal = commanderDecks.length;
      status.decksCompleted = 0;
      status.message = `Loading ${commanderDecks.length} Commander precons from MTGJSON...`;

      const nextCompiled: CompiledPrecon[] = [];

      for (let i = 0; i < commanderDecks.length; i += 1) {
        const meta = commanderDecks[i];
        const fileName = meta.fileName!;
        try {
          const deckData = await loadOrDownloadDeck(fileName);
          nextCompiled.push(compileDeck(meta, deckData, moxfieldIndex, moxfieldFallbackIndex));
        } catch (err) {
          console.warn(`Skipping precon "${fileName}":`, err);
        }
        status.decksCompleted = i + 1;
        if (i % 10 === 0 || i === commanderDecks.length - 1) {
          status.message = `Cached ${i + 1} of ${commanderDecks.length} Commander precons...`;
        }
      }

      compiledPrecons = nextCompiled;
      status.phase = 'ready';
      status.lastSyncedAt = new Date().toISOString();
      status.message = `Ready with ${compiledPrecons.length} Commander precons and ${status.pricedCardsCount.toLocaleString()} priced cards.`;
    } catch (err) {
      status.phase = 'error';
      status.error = err instanceof Error ? err.message : 'Failed to sync MTGJSON/Scryfall data.';
      status.message = status.error;
      throw err;
    } finally {
      activeSyncPromise = null;
    }
  })();

  return activeSyncPromise;
}

export function getSyncStatus(): SyncStatus {
  return { ...status };
}

export function analyzeCollection(
  items: CollectionItemInput[],
  currency: 'usd' | 'eur'
): {
  summary: {
    totalCollectionCards: number;
    uniqueNormalizedCards: number;
    preconsEvaluated: number;
    lowestMissingCost: number;
    highestCompletionPct: number;
    pricedCardsCount: number;
  };
  results: PreconEvaluation[];
} {
  if (compiledPrecons.length === 0) {
    throw new Error('Precon dataset is not loaded yet. Please wait for data sync to finish.');
  }

  const inventory = new Map<string, number>();
  let totalCollectionCards = 0;

  for (const item of items) {
    const normName = normalizeCardName(item.name);
    const qty = Math.floor(item.quantity);
    if (!normName || !Number.isFinite(qty) || qty <= 0) continue;

    totalCollectionCards += qty;
    inventory.set(normName, (inventory.get(normName) ?? 0) + qty);
  }

  const activePrices = currency === 'eur' ? priceMaps.eur : priceMaps.usd;
  const evaluated: PreconEvaluation[] = [];

  for (const precon of compiledPrecons) {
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

    // Sort full decklist: Commanders first, then non-basic cards alphabetically, then basic lands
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

  const lowestMissingCost = evaluated.length > 0 ? evaluated[0].missingCost : 0;
  const highestCompletionPct = evaluated.reduce(
    (max, item) => Math.max(max, item.completionPct),
    0
  );

  return {
    summary: {
      totalCollectionCards,
      uniqueNormalizedCards: inventory.size,
      preconsEvaluated: evaluated.length,
      lowestMissingCost,
      highestCompletionPct,
      pricedCardsCount: Object.keys(activePrices).length,
    },
    results: evaluated,
  };
}
