#!/usr/bin/env node
/**
 * Builds compact static JSON snapshots in `public/data/` for GitHub Pages and
 * static hosting:
 *   - public/data/price_map.json  (lowest non-foil USD & EUR prices from Scryfall)
 *   - public/data/precons.json    (official MTGJSON Commander precons + Moxfield URLs)
 *
 * When local `cache/` files exist (e.g. during local dev), they are reused if
 * fresh; in CI (GitHub Actions), fresh data is fetched directly.
 */

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import readline from 'node:readline';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import zlib from 'node:zlib';

const ROOT_DIR = process.cwd();
const CACHE_DIR = path.join(ROOT_DIR, 'cache');
const DECK_CACHE_DIR = path.join(CACHE_DIR, 'decks');
const PUBLIC_DATA_DIR = path.join(ROOT_DIR, 'public', 'data');

const MTGJSON_DECK_LIST_URL = 'https://mtgjson.com/api/v5/DeckList.json';
const MTGJSON_DECK_BASE_URL = 'https://mtgjson.com/api/v5/decks';
const SCRYFALL_BULK_META_URL = 'https://api.scryfall.com/bulk-data';
const MOXFIELD_PRECONS_INDEX_API =
  'https://api.github.com/repos/Westly/CommanderPrecons/contents/precon_json';

const TARGET_DECK_TYPE = 'Commander Deck';
const REQUEST_DELAY_MS = 110;
const USER_AGENT = 'PreconMatcherBuilder/1.0 (https://mtgjson.com; https://scryfall.com)';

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

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function rateLimitedFetch(url, headers = {}) {
  const now = Date.now();
  const elapsed = now - lastRequestAt;
  if (elapsed < REQUEST_DELAY_MS) {
    await sleep(REQUEST_DELAY_MS - elapsed);
  }
  const response = await fetch(url, {
    headers: {
      'User-Agent': USER_AGENT,
      Accept: 'application/json',
      ...headers,
    },
  });
  lastRequestAt = Date.now();
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} fetching ${url}`);
  }
  return response;
}

function normalizeCardName(name) {
  if (!name) return '';
  return name.split('//', 1)[0].trim().toLowerCase();
}

function normalizePreconTitle(name, stripCollectors = false) {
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

function buildScryfallUrl(card, displayName) {
  if (card.setCode && card.number) {
    return `https://scryfall.com/card/${encodeURIComponent(card.setCode.toLowerCase())}/${encodeURIComponent(card.number)}`;
  }
  return `https://scryfall.com/search?q=${encodeURIComponent(`!"${displayName}"`)}`;
}

async function buildPriceMap() {
  const cachedMapPath = path.join(CACHE_DIR, 'price_map.json');
  const forceRemote = process.env.CI === 'true' || process.argv.includes('--fresh');

  if (!forceRemote && fs.existsSync(cachedMapPath)) {
    const raw = await fsp.readFile(cachedMapPath, 'utf-8');
    const parsed = JSON.parse(raw);
    if (parsed.usd && Object.keys(parsed.usd).length > 0) {
      console.log(`Reusing cached Scryfall price map (${Object.keys(parsed.usd).length} cards).`);
      return parsed;
    }
  }

  console.log('Fetching Scryfall Default Cards bulk metadata...');
  const metaResp = await rateLimitedFetch(SCRYFALL_BULK_META_URL);
  const metaJson = await metaResp.json();
  const defaultCards = (metaJson.data ?? []).find((d) => d.type === 'default_cards');
  const downloadUri = defaultCards?.jsonl_download_uri || defaultCards?.download_uri;
  if (!downloadUri) {
    throw new Error('Scryfall bulk-data response missing default_cards URL.');
  }

  await fsp.mkdir(CACHE_DIR, { recursive: true });
  const isGz = downloadUri.includes('.jsonl.gz');
  const tempBulkPath = path.join(CACHE_DIR, isGz ? 'scryfall_bulk.jsonl.gz' : 'scryfall_bulk.json');

  console.log('Downloading Scryfall Default Cards bulk data...');
  const bulkResp = await rateLimitedFetch(downloadUri);
  await pipeline(Readable.fromWeb(bulkResp.body), fs.createWriteStream(tempBulkPath));

  console.log('Indexing lowest non-foil USD and EUR prices...');
  const usd = {};
  const eur = {};

  const processCard = (card) => {
    if (card.digital) return;
    if (card.layout && IGNORED_LAYOUTS.has(card.layout)) return;
    if (Array.isArray(card.finishes) && !card.finishes.includes('nonfoil')) return;

    const normName = normalizeCardName(card.name ?? '');
    if (!normName) return;

    if (card.prices?.usd) {
      const val = Number.parseFloat(card.prices.usd);
      if (Number.isFinite(val) && (usd[normName] === undefined || val < usd[normName])) {
        usd[normName] = val;
      }
    }
    if (card.prices?.eur) {
      const val = Number.parseFloat(card.prices.eur);
      if (Number.isFinite(val) && (eur[normName] === undefined || val < eur[normName])) {
        eur[normName] = val;
      }
    }
  };

  if (isGz) {
    const input = fs.createReadStream(tempBulkPath).pipe(zlib.createGunzip());
    const rl = readline.createInterface({ input, crlfDelay: Infinity });
    for await (const line of rl) {
      const trimmed = line.trim();
      if (trimmed) processCard(JSON.parse(trimmed));
    }
  } else {
    const cards = JSON.parse(await fsp.readFile(tempBulkPath, 'utf-8'));
    for (const card of cards) processCard(card);
  }

  console.log(`Indexed ${Object.keys(usd).length} USD and ${Object.keys(eur).length} EUR prices.`);
  return { usd, eur };
}

async function fetchMoxfieldLinks() {
  const cachedPath = path.join(CACHE_DIR, 'moxfield_precons.json');
  const forceRemote = process.env.CI === 'true' || process.argv.includes('--fresh');

  if (!forceRemote && fs.existsSync(cachedPath)) {
    const parsed = JSON.parse(await fsp.readFile(cachedPath, 'utf-8'));
    if (Array.isArray(parsed) && parsed.length > 0) {
      console.log(`Reusing cached Moxfield precon links (${parsed.length} decks).`);
      return parsed;
    }
  }

  try {
    console.log('Fetching official Moxfield precon links...');
    const headers = {};
    if (process.env.GITHUB_TOKEN) {
      headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
    }
    const listResp = await fetch(MOXFIELD_PRECONS_INDEX_API, {
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'application/vnd.github+json',
        ...headers,
      },
    });
    if (!listResp.ok) {
      throw new Error(`GitHub API HTTP ${listResp.status}`);
    }
    const files = await listResp.json();
    const urls = files.map((f) => f.download_url).filter((u) => typeof u === 'string');

    const entries = [];
    const batchSize = 16;
    for (let i = 0; i < urls.length; i += batchSize) {
      const batch = urls.slice(i, i + batchSize);
      const res = await Promise.all(
        batch.map(async (url) => {
          try {
            const resp = await fetch(url, {
              headers: { 'User-Agent': USER_AGENT, Range: 'bytes=0-1536' },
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
      for (const item of res) if (item) entries.push(item);
    }

    console.log(`Fetched ${entries.length} Moxfield precon URLs.`);
    return entries;
  } catch (err) {
    console.warn('Warning: Moxfield link fetch failed, falling back to search links:', err.message);
    return [];
  }
}

function resolveMoxfieldUrl(deckName, setCode, releaseDate, exactIndex, fallbackIndex) {
  const exactKey = normalizePreconTitle(deckName, false);
  const baseKey = normalizePreconTitle(deckName, true);
  const candidates = exactIndex.get(exactKey) ?? fallbackIndex.get(baseKey);

  if (candidates && candidates.length > 0) {
    if (candidates.length === 1) {
      return { moxfieldUrl: candidates[0].url, moxfieldIsDirect: true };
    }
    const releaseYear = releaseDate.slice(0, 4);
    const isAnthology = setCode === 'CMA' || setCode === 'CM2';
    const best =
      candidates.find((c) => {
        const lower = c.moxName.toLowerCase();
        if (isAnthology) return lower.includes('anthology');
        return releaseYear.length === 4 && lower.includes(releaseYear);
      }) ??
      candidates.find((c) => !c.moxName.toLowerCase().includes('anthology')) ??
      candidates[0];
    return { moxfieldUrl: best.url, moxfieldIsDirect: true };
  }

  const searchQuery = deckName.replace(/\s*\([^)]*\)\s*$/g, '').trim();
  return {
    moxfieldUrl: `https://moxfield.com/decks/public?q=${encodeURIComponent(searchQuery)}&authorUserNames=WizardsOfTheCoast`,
    moxfieldIsDirect: false,
  };
}

async function main() {
  const forceRemote = process.env.CI === 'true' || process.argv.includes('--fresh');
  await fsp.mkdir(PUBLIC_DATA_DIR, { recursive: true });
  await fsp.mkdir(DECK_CACHE_DIR, { recursive: true });

  const priceMap = await buildPriceMap();

  const moxfieldEntries = await fetchMoxfieldLinks();
  const exactIndex = new Map();
  const fallbackIndex = new Map();
  for (const entry of moxfieldEntries) {
    const exactKey = normalizePreconTitle(entry.moxName, false);
    if (!exactIndex.has(exactKey)) exactIndex.set(exactKey, []);
    exactIndex.get(exactKey).push(entry);

    const baseKey = normalizePreconTitle(entry.moxName, true);
    if (!fallbackIndex.has(baseKey)) fallbackIndex.set(baseKey, []);
    fallbackIndex.get(baseKey).push(entry);
  }

  const cachedDeckListPath = path.join(CACHE_DIR, 'DeckList.json');
  let deckListPayload;
  if (!forceRemote && fs.existsSync(cachedDeckListPath)) {
    deckListPayload = JSON.parse(await fsp.readFile(cachedDeckListPath, 'utf-8'));
  } else {
    console.log('Fetching MTGJSON DeckList.json...');
    const resp = await rateLimitedFetch(MTGJSON_DECK_LIST_URL);
    deckListPayload = await resp.json();
    await fsp.writeFile(cachedDeckListPath, JSON.stringify(deckListPayload), 'utf-8');
  }

  const commanderDecks = (deckListPayload.data ?? []).filter(
    (d) => d.type === TARGET_DECK_TYPE && typeof d.fileName === 'string' && d.fileName.length > 0
  );
  console.log(`Compiling ${commanderDecks.length} Commander precons...`);

  const precons = [];
  for (let i = 0; i < commanderDecks.length; i += 1) {
    const meta = commanderDecks[i];
    const safeFile = path.basename(meta.fileName);
    const localDeckPath = path.join(DECK_CACHE_DIR, `${safeFile}.json`);

    let deckPayload;
    if (!forceRemote && fs.existsSync(localDeckPath)) {
      deckPayload = JSON.parse(await fsp.readFile(localDeckPath, 'utf-8'));
    } else {
      const url = `${MTGJSON_DECK_BASE_URL}/${encodeURIComponent(meta.fileName)}.json`;
      const resp = await rateLimitedFetch(url);
      deckPayload = await resp.json();
      await fsp.writeFile(localDeckPath, JSON.stringify(deckPayload), 'utf-8');
    }

    const data = deckPayload.data ?? deckPayload;
    const commanderList = data.commander ?? [];
    const mainBoardList = data.mainBoard ?? [];
    const cardMap = new Map();

    const addCards = (entries, isCommander) => {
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
    const totalRequired = allCards
      .filter((c) => !c.isBasic)
      .reduce((sum, c) => sum + c.count, 0);

    const name = meta.name || data.name || 'Unknown Precon';
    const code = meta.code || data.code || '';
    const releaseDate = meta.releaseDate || data.releaseDate || 'Unknown';
    const { moxfieldUrl, moxfieldIsDirect } = resolveMoxfieldUrl(
      name,
      code,
      releaseDate,
      exactIndex,
      fallbackIndex
    );

    precons.push({
      name,
      code,
      releaseDate,
      commanders: commanderList.map((c) => c.name || '').filter(Boolean),
      moxfieldUrl,
      moxfieldIsDirect,
      totalRequired,
      allCards,
    });

    if ((i + 1) % 50 === 0 || i === commanderDecks.length - 1) {
      console.log(`  Compiled ${i + 1}/${commanderDecks.length} precons`);
    }
  }

  const generatedAt = new Date().toISOString();
  await fsp.writeFile(
    path.join(PUBLIC_DATA_DIR, 'price_map.json'),
    JSON.stringify(priceMap),
    'utf-8'
  );
  await fsp.writeFile(
    path.join(PUBLIC_DATA_DIR, 'precons.json'),
    JSON.stringify({
      generatedAt,
      pricedCardsCount: Object.keys(priceMap.usd).length,
      precons,
    }),
    'utf-8'
  );

  console.log(`Static data written to ${PUBLIC_DATA_DIR}`);
}

main().catch((err) => {
  console.error('Failed to build static data:', err);
  process.exit(1);
});
