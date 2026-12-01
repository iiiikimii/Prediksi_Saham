/**
 * Real-time Multi-Timeframe Yahoo Finance Client (Pure JavaScript)
 * Queries Yahoo Finance Chart API v8 (both 1D daily & 5m intraday bars)
 * Includes 30-second cache, rate-limit resilience, and automatic local fallback.
 */

const {
    getMultiHariRecords,
    getScalpingRecords,
    getStockDailyHistory,
    interpolateForecast,
    TICKER_TO_SECTOR
} = require('./dataService');
const {
    enrichIndicators,
    buildRealTimeAnalysis,
    roundToIdxTick
} = require('./quantEngine');

const liveEnrichedCache = new Map();
const CACHE_TTL_MS = 30 * 1000; // 30 seconds for live real-time price updates

const radarCache = { data: null, timestamp: 0 };
const RADAR_CACHE_TTL_MS = 45 * 1000; // 45 seconds for radar scan

// 20 High-Liquidity IDX Watchlist Stocks (5-6 per sector, all verified in sectors.js)
const LIQUID_RADAR_TICKERS = [
    'BBCA', 'BBRI', 'BMRI', 'BBNI', 'BRIS', 'ARTO',
    'AMMN', 'ANTM', 'INCO', 'MDKA', 'BRMS', 'TINS',
    'ICBP', 'INDF', 'CPIN', 'JPFA',
    'AALI', 'LSIP', 'TAPG', 'DSNG'
];

/**
 * Parse Yahoo Finance chart response into clean OHLCV bars
 */
function parseYahooBars(result, isIntraday = false) {
    if (!result) return [];
    const timestamps = result.timestamp || [];
    const quote = result.indicators?.quote?.[0] || {};
    const opens = quote.open || [];
    const highs = quote.high || [];
    const lows = quote.low || [];
    const closes = quote.close || [];
    const volumes = quote.volume || [];

    const bars = [];
    for (let i = 0; i < timestamps.length; i++) {
        const c = closes[i];
        if (c === null || c === undefined || isNaN(c)) continue;
        const dt = new Date(timestamps[i] * 1000);
        // Format date or Jakarta HH:mm for intraday
        let label;
        if (isIntraday) {
            const jktDate = dt.toLocaleDateString('en-CA', { timeZone: 'Asia/Jakarta' });
            const jktTime = dt.toLocaleTimeString('en-GB', {
                timeZone: 'Asia/Jakarta',
                hour: '2-digit',
                minute: '2-digit',
                hour12: false
            });
            label = `${jktDate} ${jktTime}`;
        } else {
            label = dt.toLocaleDateString('en-CA', { timeZone: 'Asia/Jakarta' });
        }

        bars.push({
            date: label,
            open: Number((opens[i] ?? c).toFixed(2)),
            high: Number((highs[i] ?? c).toFixed(2)),
            low: Number((lows[i] ?? c).toFixed(2)),
            close: Number(Number(c).toFixed(2)),
            volume: Number(volumes[i] || 0)
        });
    }
    return bars;
}

/**
 * Fetch Yahoo v8 chart JSON with timeout
 */
async function fetchYahooChart(symbol, range, interval, timeoutMs = 5500) {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=${range}&interval=${interval}`;
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

    try {
        const response = await fetch(url, {
            headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
            },
            signal: controller.signal
        });
        clearTimeout(timeoutId);
        if (!response.ok) return null;
        const json = await response.json();
        return json.chart?.result?.[0] || null;
    } catch (e) {
        clearTimeout(timeoutId);
        return null;
    }
}

/**
 * Fetch full real-time enriched analysis (Daily + Intraday 5m + Worth Buying + 3 Horizons)
 */
async function fetchLiveEnrichedStock(ticker, forceRefresh = false) {
    const cleanTicker = String(ticker || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const sektor = TICKER_TO_SECTOR[cleanTicker] || 'Emiten BEI';
    const now = Date.now();

    if (!forceRefresh && liveEnrichedCache.has(cleanTicker)) {
        const cached = liveEnrichedCache.get(cleanTicker);
        if (now - cached.timestamp < CACHE_TTL_MS) {
            return {
                ...cached.data,
                from_cache: true
            };
        }
    }

    const multiRecords = getMultiHariRecords();
    const scalpRecords = getScalpingRecords();
    const baselineMulti = multiRecords.find(r => r.Kode === cleanTicker) || null;
    const baselineScalp = scalpRecords.find(r => r.Kode === cleanTicker) || null;

    const symbol = `${cleanTicker}.JK`;

    // Query Daily 3mo & Intraday 5m 5d in parallel
    const [dailyResult, intraResult] = await Promise.all([
        fetchYahooChart(symbol, '3mo', '1d', 5500),
        fetchYahooChart(symbol, '5d', '5m', 5500)
    ]);

    let dailyBars = parseYahooBars(dailyResult, false);
    let intradayBars = parseYahooBars(intraResult, true);
    let isLive = Boolean(dailyResult || intraResult);
    let fallbackMode = false;

    // Fallback to local CSV daily history if Yahoo failed
    if (dailyBars.length < 15) {
        dailyBars = getStockDailyHistory(sektor, cleanTicker);
        if (!dailyResult) {
            isLive = false;
            fallbackMode = true;
        }
    }

    const enrichedDaily = enrichIndicators(dailyBars);
    const latestDailyBar = enrichedDaily.length ? enrichedDaily[enrichedDaily.length - 1] : { close: 1000 };
    const prevDailyBar = enrichedDaily.length > 1 ? enrichedDaily[enrichedDaily.length - 2] : latestDailyBar;

    const meta = (intraResult && intraResult.meta) || (dailyResult && dailyResult.meta) || {};
    const liveCloseRaw = meta.regularMarketPrice ||
        (intradayBars.length ? intradayBars[intradayBars.length - 1].close : null) ||
        latestDailyBar.close ||
        Number(baselineMulti?.Close_Terakhir || 1000);

    const liveClose = roundToIdxTick(liveCloseRaw, false);
    const prevClose = Number(meta.chartPreviousClose || prevDailyBar.close || liveClose);
    const dayHigh = Number(meta.regularMarketDayHigh || latestDailyBar.high || liveClose);
    const dayLow = Number(meta.regularMarketDayLow || latestDailyBar.low || liveClose);

    // Ensure last daily bar reflects live price cleanly
    if (enrichedDaily.length > 0 && isLive) {
        enrichedDaily[enrichedDaily.length - 1] = {
            ...enrichedDaily[enrichedDaily.length - 1],
            close: liveClose
        };
    }

    const analysis = buildRealTimeAnalysis({
        ticker: cleanTicker,
        sektor,
        isIndex: false,
        liveClose,
        prevClose,
        dayHigh,
        dayLow,
        dailyBars: enrichedDaily,
        intradayBars,
        baselineMulti,
        baselineScalp
    });

    const recentDaily = enrichedDaily.slice(-60);
    const lastDate = recentDaily.length ? recentDaily[recentDaily.length - 1].date : null;
    const forecastTrajectory = interpolateForecast(liveClose, analysis.multi_data, lastDate);

    // Build Weekly 7D subset + smooth 31D
    const forecastWeekly = forecastTrajectory.slice(0, 7);

    const payload = {
        status: 'success',
        ...analysis,
        history: recentDaily,
        forecast_trajectory: forecastTrajectory,
        forecast_weekly: forecastWeekly,
        is_live: isLive,
        fallback_mode: fallbackMode,
        from_cache: false,
        as_of: new Date().toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' }) + (fallbackMode ? ' WIB (Lokal)' : ' WIB')
    };

    liveEnrichedCache.set(cleanTicker, { data: payload, timestamp: now });
    return payload;
}

/**
 * Legacy-compatible Live Stock Forecast handler (/api/stock/:ticker/live-forecast)
 */
async function fetchLiveStock(ticker, forceRefresh = false) {
    const cleanTicker = String(ticker || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const enriched = await fetchLiveEnrichedStock(cleanTicker, forceRefresh);

    return {
        status: 'success',
        kode: enriched.kode,
        sektor: enriched.sektor,
        live_close: enriched.live_close,
        pct_change_today: enriched.pct_change_today,
        projected_return_h31: enriched.multi_data['Potensi_H+31(%)'],
        signal: enriched.multi_data.Sinyal_Swing,
        target_price: enriched.multi_data.Target_Price,
        stop_loss: enriched.multi_data.Stop_Loss,
        rrr: enriched.multi_data.RRR,
        rsi_14: enriched.indicators.rsi_14,
        rsi_5m: enriched.indicators.rsi_5m,
        vwap: enriched.vwap,
        worth_buying: enriched.worth_buying,
        scalp_data: enriched.scalp_data,
        multi_data: enriched.multi_data,
        as_of: enriched.as_of,
        from_cache: enriched.from_cache,
        fallback_mode: enriched.fallback_mode
    };
}

/**
 * Get any currently cached live price for table/overview overlay without blocking
 */
function getCachedLiveSnapshot(ticker) {
    const cached = liveEnrichedCache.get(String(ticker || '').toUpperCase());
    if (!cached) return null;
    return cached.data;
}

/**
 * Real-time Live Scalping & Swing Radar (Scans 20 high-liquidity BEI stocks in parallel batches)
 */
async function fetchLiveScalpingRadar(forceRefresh = false) {
    const now = Date.now();
    if (!forceRefresh && radarCache.data && (now - radarCache.timestamp < RADAR_CACHE_TTL_MS)) {
        return { ...radarCache.data, from_cache: true };
    }

    const results = [];
    const BATCH_SIZE = 10;

    for (let i = 0; i < LIQUID_RADAR_TICKERS.length; i += BATCH_SIZE) {
        const batch = LIQUID_RADAR_TICKERS.slice(i, i + BATCH_SIZE);
        const batchRes = await Promise.all(
            batch.map(t => fetchLiveEnrichedStock(t, forceRefresh).catch(() => null))
        );
        for (const item of batchRes) {
            if (item && item.kode) results.push(item);
        }
    }

    const mapped = results.map(r => ({
        kode: r.kode,
        sektor: r.sektor,
        live_close: r.live_close,
        pct_change_today: r.pct_change_today,
        vwap: r.vwap,
        rsi_14: r.indicators.rsi_14,
        rsi_5m: r.indicators.rsi_5m,
        vol_ratio: r.indicators.vol_ratio,
        volume_surge: r.indicators.volume_surge,
        confluence_score: r.confluence_score,
        verdict: r.worth_buying.verdict,
        verdict_code: r.worth_buying.verdict_code,
        summary: r.worth_buying.summary,
        // Horizon metrics
        daily: {
            signal: r.scalp_data.Sinyal_Scalp,
            entry: r.live_close,
            tp: r.scalp_data.TP_Scalp,
            sl: r.scalp_data.SL_Scalp,
            net_gain_pct: r.scalp_data['Net_Gain_TP(%)'],
            rrr: r.scalp_data.RRR_Scalp,
            suitable: r.worth_buying.horizons.daily.suitable
        },
        weekly: {
            signal: r.multi_data.Sinyal_Swing,
            entry: r.live_close,
            tp: r.worth_buying.horizons.weekly.tp,
            sl: r.worth_buying.horizons.weekly.sl,
            net_gain_pct: r.worth_buying.horizons.weekly.net_gain_pct,
            rrr: r.worth_buying.horizons.weekly.rrr,
            suitable: r.worth_buying.horizons.weekly.suitable
        },
        monthly: {
            signal: r.multi_data.Sinyal_Swing,
            entry: r.live_close,
            tp: r.worth_buying.horizons.monthly.tp,
            sl: r.worth_buying.horizons.monthly.sl,
            net_gain_pct: r.worth_buying.horizons.monthly.net_gain_pct,
            rrr: r.worth_buying.horizons.monthly.rrr,
            suitable: r.worth_buying.horizons.monthly.suitable
        },
        is_live: r.is_live,
        as_of: r.as_of
    }));

    // Rank primarily by Worth-Buying score + Net Scalp Gain
    mapped.sort((a, b) => (b.confluence_score + b.daily.net_gain_pct * 3) - (a.confluence_score + a.daily.net_gain_pct * 3));

    const payload = {
        status: 'success',
        count: mapped.length,
        buy_worthy_count: mapped.filter(m => m.verdict_code === 'BUY_WORTHY').length,
        updated_at_wib: new Date().toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' }) + ' WIB',
        from_cache: false,
        items: mapped
    };

    radarCache.data = payload;
    radarCache.timestamp = now;
    return payload;
}

module.exports = {
    fetchLiveStock,
    fetchLiveEnrichedStock,
    fetchLiveScalpingRadar,
    getCachedLiveSnapshot,
    LIQUID_RADAR_TICKERS
};
