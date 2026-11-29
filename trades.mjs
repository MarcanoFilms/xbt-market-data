#!/usr/bin/env node
// Archivador de trades crudos de neoxa. La API solo devuelve los últimos 100
// trades por par (sin paginación), así que corre cada minuto y acumula todo en
// CSVs diarios deduplicados por trade_id. Sirve para rehacer velas de cualquier
// intervalo (incluido 1m) aunque el exchange desaparezca. No hace commit: lo
// sube collector.mjs en su pasada de cada 15 min.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PAIRS = ['BTCB2_BTC', 'BTCB2_USDC'];
const HEADER = 'executed_at,trade_id,side,price,quantity,total';

for (const pair of PAIRS) {
  try {
    const r = await fetch(`https://neoxa.exchange/api/exchange/trades/${pair}?limit=100`,
      { signal: AbortSignal.timeout(20000) });
    const d = await r.json();
    if (!r.ok || d.success === false) throw new Error(d.error || d.message || `HTTP ${r.status}`);
    const byDay = new Map();
    for (const t of d.trades || []) {
      const day = t.executed_at.slice(0, 10);
      if (!byDay.has(day)) byDay.set(day, []);
      byDay.get(day).push(t);
    }
    let added = 0;
    for (const [day, list] of byDay) {
      const file = path.join(ROOT, 'data', 'neoxa', pair, 'trades', day.slice(0, 7), `${day}.csv`);
      const rows = new Map();
      if (fs.existsSync(file)) {
        for (const line of fs.readFileSync(file, 'utf8').split('\n').slice(1)) {
          if (line.trim()) rows.set(line.split(',')[1], line.trim());
        }
      }
      const before = rows.size;
      for (const t of list) {
        rows.set(t.trade_id, [t.executed_at, t.trade_id, t.side, t.price, t.quantity, t.total].join(','));
      }
      if (rows.size === before) continue;
      added += rows.size - before;
      const sorted = [...rows.values()].sort();
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, HEADER + '\n' + sorted.join('\n') + '\n');
    }
    console.log(`neoxa/${pair}/trades: ${d.trades?.length ?? 0} de la API, +${added} nuevos`);
  } catch (e) {
    console.log(`neoxa/${pair}/trades: ERROR ${e.message}`);
  }
}
