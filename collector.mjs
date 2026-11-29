#!/usr/bin/env node
// Archivador de velas del mercado XBT — captura las velas que exponen las APIs
// de los exchanges y las acumula en CSVs mensuales deduplicados.
//  - neoxa: ventana rodante de 1000 velas, sin paginación.
//  - nonkyc: rangos from/to paginables → la primera pasada rellena todo el
//    histórico desde el génesis del mercado y luego solo pide lo nuevo.
// Ejecutado por systemd timer; commit+push si hay cambios (incluye los trades
// crudos que va dejando trades.mjs).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const SEC = { '1m': 60, '5m': 300, '15m': 900, '30m': 1800, '1h': 3600, '4h': 14400, '1d': 86400 };
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function getJson(url, retries = 2) {
  const r = await fetch(url, { signal: AbortSignal.timeout(20000) });
  const d = await r.json();
  if (!r.ok || d.success === false || d.error) {
    const err = d.error?.message || d.error || d.message || `HTTP ${r.status}`;
    // nonkyc: 60 peticiones/min → esperar y reintentar
    if ((r.status === 429 || d.error?.code === 1029) && retries > 0) {
      await sleep(61000);
      return getJson(url, retries - 1);
    }
    throw new Error(typeof err === 'string' ? err : JSON.stringify(err));
  }
  return d;
}

const CONFIG = {
  exchanges: {
    neoxa: {
      pairs: ['BTCB2_BTC', 'BTCB2_USDC'],
      intervals: ['1m', '5m', '15m', '1h', '4h', '1d'],
      // ventana fija de 1000 velas; `since` no aplica
      async fetch(pair, interval) {
        const d = await getJson(`https://neoxa.exchange/api/exchange/candles/${pair}?interval=${interval}&limit=1000`);
        return d.candles || [];
      },
    },
    nonkyc: {
      pairs: ['BTCB2_BTC', 'BTCB2_USDT'],
      // la API no ofrece 1m
      intervals: ['5m', '15m', '1h', '4h', '1d'],
      genesis: 1788480000, // 2026-09-04 UTC, un día antes de la primera vela diaria
      res: { '5m': '5', '15m': '15', '1h': '60', '4h': '240', '1d': '1440' },
      // pagina desde `since` hasta ahora en tramos de 1000 velas
      async fetch(pair, interval, since) {
        const step = SEC[interval] * 1000;
        const now = Math.floor(Date.now() / 1000);
        const out = [];
        for (let from = since ?? this.genesis; from < now; from += step) {
          const to = Math.min(from + step, now);
          const d = await getJson(`https://api.nonkyc.io/api/v2/market/candles?symbol=${pair}` +
            `&resolution=${this.res[interval]}&from=${from}&to=${to}&countBack=1000`);
          for (const b of d.bars || []) {
            const t = Math.floor(b.time / 1000);
            // solo períodos con trades, igual que neoxa; respetar el rango pedido
            if (b.volume > 0 && t >= from && t < to) out.push({ ...b, time: t });
          }
          await sleep(1100); // < 60 peticiones/min
        }
        return out.sort((a, b) => a.time - b.time);
      },
    },
  },
  push: process.env.XBT_DATA_NO_PUSH !== '1',
};

const monthOf = ts => {
  const d = new Date(ts * 1000);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
};

function loadCsv(file) {
  const map = new Map();
  if (fs.existsSync(file)) {
    for (const line of fs.readFileSync(file, 'utf8').split('\n').slice(1)) {
      if (!line.trim()) continue;
      const t = Number(line.slice(0, line.indexOf(',')));
      if (t) map.set(t, line.trim());
    }
  }
  return map;
}

function saveCsv(file, map) {
  const rows = [...map.entries()].sort((a, b) => a[0] - b[0]).map(e => e[1]);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, 'time,open,high,low,close,volume\n' + rows.join('\n') + '\n');
}

const row = c => `${c.time},${c.open},${c.high},${c.low},${c.close},${c.volume}`;

const metaFile = path.join(ROOT, 'meta.json');
const meta = fs.existsSync(metaFile) ? JSON.parse(fs.readFileSync(metaFile, 'utf8')) : { series: {} };

let totalNew = 0;
for (const [exName, ex] of Object.entries(CONFIG.exchanges)) {
  for (const pair of ex.pairs) {
    for (const interval of ex.intervals) {
      const key = `${exName}/${pair}/${interval}`;
      try {
        // re-pedir las últimas velas (la vela abierta se sigue actualizando)
        const newest = meta.series[key]?.newest;
        const since = newest ? newest - 3 * SEC[interval] : undefined;
        const candles = await ex.fetch(pair, interval, since);
        if (!candles.length) { console.log(`${key}: 0 velas`); continue; }
        // agrupar por fichero mensual y mergear (dedupe por timestamp;
        // la última versión de una vela pisa a la anterior)
        const byMonth = new Map();
        for (const c of candles) {
          const m = monthOf(c.time);
          if (!byMonth.has(m)) byMonth.set(m, []);
          byMonth.get(m).push(c);
        }
        let added = 0;
        for (const [month, list] of byMonth) {
          const file = path.join(ROOT, 'data', exName, pair, interval, `${month}.csv`);
          const map = loadCsv(file);
          const before = map.size;
          for (const c of list) map.set(c.time, row(c));
          saveCsv(file, map);
          added += map.size - before;
        }
        const s = meta.series[key] || {};
        s.oldest = Math.min(s.oldest ?? Infinity, candles[0].time);
        s.newest = Math.max(s.newest ?? 0, candles[candles.length - 1].time);
        meta.series[key] = s;
        totalNew += added;
        console.log(`${key}: ${candles.length} velas de la API, +${added} nuevas`);
      } catch (e) {
        console.log(`${key}: ERROR ${e.message}`);
      }
    }
  }
}

meta.lastRun = new Date().toISOString();
fs.writeFileSync(metaFile, JSON.stringify(meta, null, 1));

// commit + push si hay cambios
const git = args => execFileSync('git', args, { cwd: ROOT }).toString();
try {
  git(['add', '-A']);
  if (git(['status', '--porcelain']).trim()) {
    git(['commit', '-q', '-m', `velas: +${totalNew} nuevas (${new Date().toISOString().slice(0, 16)}Z)`]);
    if (CONFIG.push) {
      try { git(['push', '-q']); console.log('push OK'); }
      catch (e) { console.log(`push falló (se reintenta en la próxima pasada): ${e.message}`); }
    }
    console.log(`commit: +${totalNew} velas nuevas`);
  } else {
    console.log('sin cambios');
  }
} catch (e) {
  console.log(`git: ${e.message}`);
}
