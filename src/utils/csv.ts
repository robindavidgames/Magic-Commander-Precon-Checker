import type { Currency, MissingCardDetail, ParsedCsvData, PreconEvaluation } from '../types';

export const SAMPLE_COLLECTION_CSV = `Name,Quantity,Set Code,Foil
Sol Ring,4,CMM,normal
Arcane Signet,4,CLB,normal
Command Tower,5,C21,normal
Swords to Plowshares,2,STA,normal
Path to Exile,2,2X2,normal
Counterspell,3,MH2,normal
Cultivate,3,M21,normal
Kodama's Reach,2,CMM,normal
Rampant Growth,3,2X2,normal
Farseek,2,BLC,normal
Beast Within,2,C21,normal
Chaos Warp,2,2X2,normal
Blasphemous Act,2,LCC,normal
Lightning Greaves,2,2XM,normal
Swiftfoot Boots,2,BRO,normal
Mind Stone,3,DMR,normal
Fellwar Stone,2,CMM,normal
Thought Vessel,2,CMR,normal
Exotic Orchard,3,DMC,normal
Reliquary Tower,3,M19,normal
Bojuka Bog,2,DMC,normal
Evolving Wilds,4,MID,normal
Terramorphic Expanse,4,ONE,normal
Path of Ancestry,3,CMM,normal
Myriad Landscape,3,CMM,normal
Rhystic Study,1,WOT,normal
Smothering Tithe,1,WOT,normal
Cyclonic Rift,1,RVR,normal
Heroic Intervention,1,CMM,normal
Delver of Secrets // Insectile Aberration,1,MID,normal
Island,40,FDN,normal
Plains,40,FDN,normal
Swamp,40,FDN,normal
Mountain,40,FDN,normal
Forest,40,FDN,normal`;

export function parseCsvText(rawText: string, fileName: string): ParsedCsvData {
  const cleaned = rawText.replace(/^\uFEFF/, '');
  const matrix: string[][] = [];
  let currentRow: string[] = [];
  let currentField = '';
  let inQuotes = false;

  for (let i = 0; i < cleaned.length; i += 1) {
    const char = cleaned[i];
    const nextChar = cleaned[i + 1];

    if (inQuotes) {
      if (char === '"' && nextChar === '"') {
        currentField += '"';
        i += 1;
      } else if (char === '"') {
        inQuotes = false;
      } else {
        currentField += char;
      }
      continue;
    }

    if (char === '"') {
      inQuotes = true;
    } else if (char === ',') {
      currentRow.push(currentField);
      currentField = '';
    } else if (char === '\r' && nextChar === '\n') {
      currentRow.push(currentField);
      matrix.push(currentRow);
      currentRow = [];
      currentField = '';
      i += 1;
    } else if (char === '\n' || char === '\r') {
      currentRow.push(currentField);
      matrix.push(currentRow);
      currentRow = [];
      currentField = '';
    } else {
      currentField += char;
    }
  }

  if (currentField.length > 0 || currentRow.length > 0) {
    currentRow.push(currentField);
    matrix.push(currentRow);
  }

  const nonEmptyRows = matrix.filter((row) => row.some((cell) => cell.trim().length > 0));
  if (nonEmptyRows.length === 0) {
    throw new Error('The CSV file appears to be empty.');
  }

  const headers = nonEmptyRows[0].map((header, idx) => header.trim() || `Column ${idx + 1}`);
  const rows: Record<string, string>[] = [];

  for (let r = 1; r < nonEmptyRows.length; r += 1) {
    const rawRow = nonEmptyRows[r];
    const record: Record<string, string> = {};
    for (let c = 0; c < headers.length; c += 1) {
      record[headers[c]] = (rawRow[c] ?? '').trim();
    }
    rows.push(record);
  }

  return { fileName, headers, rows };
}

export function detectColumns(headers: string[]): { nameCol: string; qtyCol: string } {
  const lowerMap = headers.map((h) => ({ original: h, lower: h.toLowerCase().trim() }));

  const namePriority = ['name', 'card name', 'cardname', 'card', 'title'];
  const qtyPriority = ['quantity', 'count', 'qty', 'amount', 'owned'];

  let nameCol = headers[0] ?? '';
  for (const candidate of namePriority) {
    const match = lowerMap.find((h) => h.lower === candidate);
    if (match) {
      nameCol = match.original;
      break;
    }
  }

  let qtyCol = headers.find((h) => h !== nameCol) ?? headers[0] ?? '';
  for (const candidate of qtyPriority) {
    const match = lowerMap.find((h) => h.lower === candidate);
    if (match) {
      qtyCol = match.original;
      break;
    }
  }

  return { nameCol, qtyCol };
}

export function extractCollectionItems(
  rows: Record<string, string>[],
  nameCol: string,
  qtyCol: string
): Array<{ name: string; quantity: number }> {
  const items: Array<{ name: string; quantity: number }> = [];
  for (const row of rows) {
    const name = (row[nameCol] ?? '').trim();
    const rawQty = (row[qtyCol] ?? '').trim();
    if (!name) continue;
    const parsed = Number.parseInt(rawQty, 10);
    if (!Number.isFinite(parsed) || parsed <= 0) continue;
    items.push({ name, quantity: parsed });
  }
  return items;
}

function escapeCsvCell(value: string | number): string {
  const str = String(value);
  if (str.includes(',') || str.includes('"') || str.includes('\n')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function formatMissingCardsText(
  missingCards: MissingCardDetail[],
  currencySymbol: string
): string {
  if (missingCards.length === 0) {
    return 'None (100% Complete)';
  }
  return missingCards
    .map((card) => {
      const priceStr = card.unitPrice !== null ? `${currencySymbol}${card.unitPrice.toFixed(2)}` : 'N/A';
      return card.qty > 1
        ? `${card.qty}x ${card.name} (${priceStr} each)`
        : `${card.name} (${priceStr})`;
    })
    .join('; ');
}

export function downloadPreconMatchesCsv(results: PreconEvaluation[], currency: Currency): void {
  const symbol = currency === 'eur' ? '€' : '$';
  const headers = [
    'Rank',
    'Precon Name',
    'Set Code',
    'Release Date',
    'Moxfield URL',
    'Non-Basic Cards Owned',
    'Non-Basic Cards Required',
    'Completion Percentage',
    'Missing Cards Count',
    `Total Cost of Missing Cards (${currency.toUpperCase()})`,
    'Missing Cards and Individual Prices',
  ];

  const lines = [headers.map(escapeCsvCell).join(',')];

  for (const entry of results) {
    lines.push(
      [
        entry.rank,
        entry.name,
        entry.code,
        entry.releaseDate,
        entry.moxfieldUrl,
        entry.ownedCount,
        entry.requiredCount,
        `${entry.ownedCount}/${entry.requiredCount} (${entry.completionPct.toFixed(1)}%)`,
        entry.missingCount,
        entry.missingCost.toFixed(2),
        formatMissingCardsText(entry.missingCards, symbol),
      ]
        .map(escapeCsvCell)
        .join(',')
    );
  }

  const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'precon_matches.csv';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
