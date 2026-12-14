import 'dotenv/config';
import express from 'express';
import path from 'node:path';
import { createServer as createViteServer } from 'vite';
import {
  analyzeCollection,
  getSyncStatus,
  syncData,
  type CollectionItemInput,
} from './src/server/preconService.ts';

const PORT = Number(process.env.PORT) || 3000;
const MAX_COLLECTION_ROWS = 100_000;

async function startServer() {
  const app = express();

  app.use(express.json({ limit: '15mb' }));

  app.get('/api/sync/status', (_req, res) => {
    res.json(getSyncStatus());
  });

  app.post('/api/sync', (req, res) => {
    const forceRefresh = Boolean(req.body?.forceRefresh);
    const current = getSyncStatus();

    if (current.phase === 'ready' && !forceRefresh) {
      res.json(current);
      return;
    }

    // Kick off sync asynchronously so the client can poll live progress without timeouts
    void syncData(forceRefresh).catch((err) => {
      console.error('Data sync failed:', err);
    });

    res.status(202).json(getSyncStatus());
  });

  app.post('/api/analyze', async (req, res) => {
    try {
      const rawItems = req.body?.items;
      const rawCurrency = req.body?.currency;

      if (!Array.isArray(rawItems)) {
        res.status(400).json({ error: 'Request body must include an items array.' });
        return;
      }
      if (rawItems.length > MAX_COLLECTION_ROWS) {
        res.status(400).json({ error: `Collection exceeds ${MAX_COLLECTION_ROWS} rows.` });
        return;
      }

      const currency: 'usd' | 'eur' = rawCurrency === 'eur' ? 'eur' : 'usd';

      const items: CollectionItemInput[] = [];
      for (const entry of rawItems) {
        if (!entry || typeof entry !== 'object') continue;
        const name = typeof entry.name === 'string' ? entry.name.trim() : '';
        const quantity = Number(entry.quantity);
        if (!name || !Number.isFinite(quantity) || quantity <= 0) continue;
        items.push({ name, quantity: Math.floor(quantity) });
      }

      const status = getSyncStatus();
      if (status.phase !== 'ready') {
        await syncData(false);
      }

      const analysis = analyzeCollection(items, currency);
      res.json(analysis);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to analyze collection.';
      res.status(500).json({ error: message });
    }
  });

  if (process.env.NODE_ENV === 'production') {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server listening on http://localhost:${PORT}`);
    // Warm up local MTGJSON + Scryfall cache in the background on boot
    void syncData(false).catch((err) => {
      console.error('Background cache warm-up failed:', err);
    });
  });
}

void startServer();
