# xbt-market-data

Archivo histórico de velas del mercado **XBT** (Bitcoin BLAKE2b) desde sus primeros días, el 2026-09-01. Desde el 2027-01-01 la fuente activa es [**TrueCap**](https://truecap.net), que calcula el precio de XBT ponderado por volumen entre todos sus mercados. Se actualiza cada 15 minutos. Los datos de neoxa.exchange y nonkyc.io quedan congelados como registro histórico.

*Live source: [TrueCap](https://truecap.net) (volume-weighted XBT price across all XBT markets), since 2027-01-01. The neoxa.exchange and nonkyc.io series are frozen as a historical record: Neoxa closed its API after the 2026-11-29 hack, and NonKYC's BTCB2 symbols were retired on 2026-12-02.*

*Historical OHLCV archive of the XBT (BTCB2) market — a pioneer record of the XBT/BTC pair since the market's genesis (2026-09-01). The exchange API only exposes a rolling 1000-candle window; this repo preserves what would otherwise be lost. Free to use (MIT).*

Es el archivo que consume el dashboard [**Oracle Trader**](https://github.com/MarcanoFilms/oracle-trader) para mostrar la historia completa del mercado más allá de la ventana de la API.

## Por qué existe

La API del exchange solo expone una **ventana rodante de 1000 velas por intervalo** (sin paginación): el 1m caduca en ~3 días de trading, el 15m en semanas. Nadie más archiva este mercado — sin este repo, la historia fina del par se pierde para siempre. Usos:

- **Backtesting** del bot acumulador con velas reales de todo el histórico (no solo la ventana de la API)
- Registro histórico del mercado XBT/BTC desde su génesis

## Estructura

```
data/<exchange>/<par>/<intervalo>/<YYYY-MM>.csv
data/truecap/XBT_USD/1h/2027-01.csv
data/neoxa/BTCB2_BTC/1m/2026-10.csv
data/nonkyc/BTCB2_USDT/5m/2026-09.csv
data/neoxa/<par>/trades/<YYYY-MM>/<YYYY-MM-DD>.csv   # trades crudos
```

Trades CSV: `executed_at,trade_id,side,price,quantity,total` (ISO UTC), dedupe por `trade_id`.

CSV: `time,open,high,low,close,volume` — `time` en epoch segundos (UTC), una fila por vela. En neoxa y nonkyc, solo períodos con trades. En truecap el volumen (USD) solo existe en 1d; **si falta, la columna va vacía: no significa cero**. `meta.json` lleva el rango capturado por serie y la última pasada.

| Exchange | Pares | Intervalos |
|---|---|---|
| **truecap** (activa) | `XBT_USD` | 1m, 5m, 15m, 1h, 4h, 1d |
| neoxa (congelada) | `BTCB2_BTC`, `BTCB2_USDC` | 1m, 5m, 15m, 1h, 4h, 1d + trades crudos |
| nonkyc (congelada) | `BTCB2_BTC`, `BTCB2_USDT` | 5m, 15m, 1h, 4h, 1d (la API no da 1m) |

## Cobertura

**truecap**

- **1d**: desde 2026-09-01, sin huecos
- **1h y 4h**: desde 2026-09-01; hasta el 2026-10-19 el 1h solo tiene un punto cada 4 horas
- **5m y 15m**: desde 2026-12-24
- **1m**: desde 2026-12-31

**neoxa**

- **4h y 1d**: vida completa del mercado (desde 2026-09-01)
- **1h**: desde 2026-09-08
- **15m**: desde 2026-10-08
- **1m/5m**: desde 2026-10-17 en adelante, hasta 2026-11-30
- **trades crudos**: solo 2026-11-29 y 2026-11-30 (neoxa cerró su API)

**nonkyc**: todos los intervalos desde 2026-09-05 hasta 2026-12-02.

## Cómo corre

`collector.mjs` (Node, sin dependencias) se ejecuta cada 15 min vía systemd user timer en el Asus (`xbt-candles.timer`), mergea las velas nuevas en los CSV (dedupe por timestamp) y hace commit+push si hay cambios. Si alguna serie falla, termina con error para que systemd lo muestre. `trades.mjs` guardaba los trades crudos de neoxa; está parado desde 2027-01-01 porque neoxa cerró su API. Los trades ya guardados se conservan.

```bash
node collector.mjs                    # pasada manual
XBT_DATA_NO_PUSH=1 node collector.mjs # sin push
systemctl --user list-timers xbt-candles.timer
journalctl --user -u xbt-candles -n 30
```

## Cargar en Python (backtest)

```python
import csv, glob

def load_candles(series_dir):
    """series_dir p.ej. 'data/neoxa/BTCB2_BTC/15m' → lista de dicts ordenada."""
    rows = []
    for f in sorted(glob.glob(f"{series_dir}/*.csv")):
        with open(f) as fh:
            for r in csv.DictReader(fh):
                rows.append({k: (int(r[k]) if k == "time" else float(r[k] or 'nan')) for k in r})
    return rows
```

## Licencia

[MIT](LICENSE) © MarcanoFilms — datos y colector libres para cualquier uso;
se agradece la atribución si publicas algo construido sobre el archivo.
Los datos de `data/truecap` vienen de [truecap.net](https://truecap.net): si los muestras, enlázalo.
