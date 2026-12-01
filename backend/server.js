const express = require('express');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const {
    getMultiHariRecords,
    getScalpingRecords,
    getStockDailyHistory,
    interpolateForecast,
    SEKTOR_SAHAM,
    TICKER_TO_SECTOR
} = require('./dataService');
const {
    fetchLiveStock,
    fetchLiveEnrichedStock,
    fetchLiveScalpingRadar,
    getCachedLiveSnapshot
} = require('./yahooService');
const { runDailyUpdate } = require('./cronUpdater');
const { buildIhsgData, fetchLiveIhsg, getIhsgSummary } = require('./ihsgService');
const { getMarketNews, getTickerAnalysisNews } = require('./newsService');

const app = express();
const PORT = process.env.PORT || 3000;

// Middleware
app.disable('x-powered-by');
app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('X-XSS-Protection', '1; mode=block');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
});
app.use(cors());
app.use(express.json({ limit: '1mb' }));

// Static Frontend & Data Directories
const ROOT_DIR = path.resolve(__dirname, '..');
const FRONTEND_DIR = path.join(ROOT_DIR, 'frontend');
const DATA_DIR = path.join(ROOT_DIR, 'data');

// Serve static assets & clean data
app.use(express.static(FRONTEND_DIR));
app.use('/static', express.static(FRONTEND_DIR));
app.use('/data', express.static(DATA_DIR));

// Dedicated Favicon Handler
app.get('/favicon.ico', (req, res) => {
    res.sendFile(path.join(FRONTEND_DIR, 'logo.jpg'));
});

// ==============================================================================
// API ROUTES
// ==============================================================================

// 1. Health check
app.get('/api/health', (req, res) => {
    res.json({
        status: 'healthy',
        runtime: 'Node.js ' + process.version,
        server_time: new Date().toISOString(),
        total_sectors: Object.keys(SEKTOR_SAHAM).length,
        total_emiten: Object.values(SEKTOR_SAHAM).reduce((sum, list) => sum + list.length, 0)
    });
});

// 2. High-level Overview & KPI
app.get('/api/overview', (req, res) => {
    const multiRecords = getMultiHariRecords();
    const scalpRecords = getScalpingRecords();

    // Top Swing Pick
    let topSwing = {};
    if (multiRecords.length > 0) {
        const sorted = [...multiRecords].sort((a, b) => (Number(b['Potensi_H+31(%)']) || 0) - (Number(a['Potensi_H+31(%)']) || 0));
        const pick = sorted[0];
        topSwing = {
            kode: pick.Kode,
            sektor: pick.Sektor,
            potensi: Number(pick['Potensi_H+31(%)']),
            sinyal: pick.Sinyal_Swing,
            harga: Number(pick.Close_Terakhir),
            target: Number(pick.Target_Price)
        };
    }

    // Top Scalp Pick
    let topScalp = {};
    if (scalpRecords.length > 0) {
        const sorted = [...scalpRecords].sort((a, b) => (Number(b['Net_Gain_60m(%)']) || 0) - (Number(a['Net_Gain_60m(%)']) || 0));
        const pick = sorted[0];
        topScalp = {
            kode: pick.Kode,
            sektor: pick.Sektor,
            net_gain: Number(pick['Net_Gain_60m(%)']),
            sinyal: pick.Sinyal_Scalp,
            harga: Number(pick.Last_Close),
            tp: Number(pick.TP_Scalp)
        };
    }

    // Sector breakdown
    const sectorStats = {};
    for (const sec of Object.keys(SEKTOR_SAHAM)) {
        sectorStats[sec] = {
            sektor: sec,
            total_emiten: 0,
            sum_return_h31: 0,
            sum_return_h7: 0,
            sum_mape: 0,
            strong_buys: 0,
            buys: 0
        };
    }

    for (const row of multiRecords) {
        const sec = row.Sektor;
        if (sectorStats[sec]) {
            sectorStats[sec].total_emiten++;
            sectorStats[sec].sum_return_h31 += Number(row['Potensi_H+31(%)']) || 0;
            sectorStats[sec].sum_return_h7 += Number(row['Potensi_H+7(%)']) || 0;
            sectorStats[sec].sum_mape += Number(row['MAPE_H+31(%)']) || 0;
            if (row.Sinyal_Swing === 'STRONG BUY') sectorStats[sec].strong_buys++;
            if (row.Sinyal_Swing === 'BUY') sectorStats[sec].buys++;
        }
    }

    const sectorSummary = Object.values(sectorStats).map(s => ({
        sektor: s.sektor,
        total_emiten: s.total_emiten || SEKTOR_SAHAM[s.sektor]?.length || 0,
        avg_return_h31: s.total_emiten > 0 ? Number((s.sum_return_h31 / s.total_emiten).toFixed(2)) : 0,
        avg_return_h7: s.total_emiten > 0 ? Number((s.sum_return_h7 / s.total_emiten).toFixed(2)) : 0,
        avg_mape: s.total_emiten > 0 ? Number((s.sum_mape / s.total_emiten).toFixed(2)) : 0,
        strong_buys: s.strong_buys,
        buys: s.buys
    }));

    res.json({
        total_emiten: multiRecords.length || 167,
        sectors: Object.keys(SEKTOR_SAHAM),
        top_swing: topSwing,
        top_scalp: topScalp,
        sector_summary: sectorSummary
    });
});

// 3. List all 167 stocks
app.get('/api/stocks', (req, res) => {
    const { sektor } = req.query;
    const stocks = [];
    for (const [sec, tickers] of Object.entries(SEKTOR_SAHAM)) {
        if (sektor && sektor.toLowerCase() !== 'all' && sec.toLowerCase() !== sektor.toLowerCase()) {
            continue;
        }
        for (const t of tickers) {
            stocks.push({ kode: t, sektor: sec });
        }
    }
    res.json({ count: stocks.length, stocks });
});

// 4. Multi-Hari Predictions (1-31 Days) with filters + live cache overlay
app.get('/api/predictions/multihari', (req, res) => {
    let records = getMultiHariRecords().map(r => {
        const live = getCachedLiveSnapshot(r.Kode);
        return live && live.multi_data ? { ...r, ...live.multi_data, is_live: live.is_live } : r;
    });
    const { sektor, sinyal, search, sort_by, order } = req.query;

    if (sektor && sektor.toUpperCase() !== 'ALL') {
        records = records.filter(r => String(r.Sektor).toUpperCase() === sektor.toUpperCase());
    }

    if (sinyal && sinyal.toUpperCase() !== 'ALL') {
        records = records.filter(r => String(r.Sinyal_Swing).toUpperCase() === sinyal.toUpperCase());
    }

    if (search) {
        const q = search.trim().toUpperCase();
        records = records.filter(r => 
            String(r.Kode || '').toUpperCase().includes(q) || 
            String(r.Sektor || '').toUpperCase().includes(q)
        );
    }

    if (sort_by) {
        const isAsc = order && order.toLowerCase() === 'asc';
        records.sort((a, b) => {
            const valA = Number(a[sort_by]) || 0;
            const valB = Number(b[sort_by]) || 0;
            return isAsc ? valA - valB : valB - valA;
        });
    }

    res.json({
        count: records.length,
        total: records.length,
        data: records
    });
});

// 5. Scalping Predictions (+5m to +60m) + live cache overlay
app.get('/api/predictions/scalping', (req, res) => {
    let records = getScalpingRecords().map(r => {
        const live = getCachedLiveSnapshot(r.Kode);
        return live && live.scalp_data ? { ...r, ...live.scalp_data, is_live: live.is_live } : r;
    });
    const { sektor, sinyal, search, sort_by, order } = req.query;

    if (sektor && sektor.toUpperCase() !== 'ALL') {
        records = records.filter(r => String(r.Sektor).toUpperCase() === sektor.toUpperCase());
    }

    if (sinyal && sinyal.toUpperCase() !== 'ALL') {
        records = records.filter(r => String(r.Sinyal_Scalp).toUpperCase() === sinyal.toUpperCase());
    }

    if (search) {
        const q = search.trim().toUpperCase();
        records = records.filter(r => 
            String(r.Kode || '').toUpperCase().includes(q) || 
            String(r.Sektor || '').toUpperCase().includes(q)
        );
    }

    if (sort_by) {
        const isAsc = order && order.toLowerCase() === 'asc';
        records.sort((a, b) => {
            const valA = Number(a[sort_by]) || 0;
            const valB = Number(b[sort_by]) || 0;
            return isAsc ? valA - valB : valB - valA;
        });
    }

    res.json({
        count: records.length,
        total: records.length,
        data: records
    });
});

// 6. Deep Single Stock Details & Interactive Trajectory (Real-time Yahoo Finance + Worth-Buying Evaluator)
app.get('/api/stock/:ticker', async (req, res) => {
    const rawTicker = (req.params.ticker || '').toUpperCase();

    // Dedicated IHSG Composite Index Handler
    if (rawTicker === 'IHSG' || rawTicker === '^JKSE' || rawTicker === '%5EJKSE') {
        try {
            const forceRefresh = req.query.refresh === 'true';
            const ihsgData = await buildIhsgData(forceRefresh);
            return res.json(ihsgData);
        } catch (err) {
            return res.status(500).json({ error: 'Failed to retrieve IHSG data: ' + err.message });
        }
    }

    const ticker = rawTicker;
    const sektor = TICKER_TO_SECTOR[ticker];

    if (!sektor) {
        return res.status(404).json({ error: `Ticker ${ticker} not found in 167 IDX universe` });
    }

    try {
        const forceRefresh = req.query.refresh === 'true';
        const livePayload = await fetchLiveEnrichedStock(ticker, forceRefresh);
        return res.json(livePayload);
    } catch (err) {
        console.warn(`[WARN] Live stock detail fallback for ${ticker}:`, err.message);

        const multiRecords = getMultiHariRecords();
        let multiData = multiRecords.find(r => r.Kode === ticker);
        const scalpRecords = getScalpingRecords();
        let scalpData = scalpRecords.find(r => r.Kode === ticker);
        const history = getStockDailyHistory(sektor, ticker);
        const recentHistory = history.slice(-60);
        const latestBar = history.length ? history[history.length - 1] : { close: 1000 };
        const closeLast = Number((multiData && multiData.Close_Terakhir) || latestBar.close || 1000);

        if (!multiData) {
            const tp = Math.round(closeLast * 1.08);
            const sl = Math.round(closeLast * 0.95);
            multiData = {
                Kode: ticker, Sektor: sektor, Close_Terakhir: closeLast,
                'H+1': Math.round(closeLast * 1.01), 'H+7': Math.round(closeLast * 1.03),
                'H+14': Math.round(closeLast * 1.05), 'H+21': Math.round(closeLast * 1.06),
                'H+30': Math.round(closeLast * 1.07), 'H+31': tp,
                'Potensi_H+31(%)': 8.0, Sinyal_Swing: 'BUY',
                Target_Price: tp, Stop_Loss: sl, RRR: 1.60
            };
        }
        if (!scalpData) {
            scalpData = {
                Kode: ticker, Sektor: sektor, Last_Close: closeLast,
                '+5m': Math.round(closeLast * 1.002), '+15m': Math.round(closeLast * 1.006),
                '+30m': Math.round(closeLast * 1.01), '+60m': Math.round(closeLast * 1.015),
                'Net_Gain_60m(%)': 1.1, Volume_Status: 'NORMAL', Sinyal_Scalp: 'BUY',
                TP_Scalp: Math.round(closeLast * 1.015), SL_Scalp: Math.round(closeLast * 0.99), 'MAPE_60m(%)': 1.5
            };
        }

        const lastDate = recentHistory.length ? recentHistory[recentHistory.length - 1].date : null;
        const forecastTrajectory = interpolateForecast(closeLast, multiData, lastDate);

        res.json({
            kode: ticker,
            sektor: sektor,
            multi_data: multiData,
            scalp_data: scalpData,
            confluence_score: 55,
            indicators: {
                rsi_14: latestBar.rsi_14 || 50,
                rsi_5m: latestBar.rsi_14 || 50,
                rsi_status: 'Netral / Konsolidasi',
                macd_status: 'Neutral',
                trend_ema: 'Consolidating',
                volume_surge: false,
                vol_ratio: latestBar.vol_ratio || 1.0
            },
            history: recentHistory,
            forecast_trajectory: forecastTrajectory,
            fallback_mode: true
        });
    }
});

// 6b. Real-Time Scalping & Worth-Buying Radar (Top 20 Liquid IDX Stocks)
app.get('/api/radar/scalping', async (req, res) => {
    try {
        const forceRefresh = req.query.refresh === 'true';
        const radar = await fetchLiveScalpingRadar(forceRefresh);
        res.json(radar);
    } catch (err) {
        res.status(500).json({ error: 'Failed to scan live scalping radar: ' + err.message });
    }
});

// 7. Real-time Live On-Demand Forecast (Pure JavaScript Yahoo Finance)
app.post('/api/stock/:ticker/live-forecast', async (req, res) => {
    const rawTicker = (req.params.ticker || '').toUpperCase();

    // Dedicated IHSG Live Forecast Handler
    if (rawTicker === 'IHSG' || rawTicker === '^JKSE' || rawTicker === '%5EJKSE') {
        try {
            const liveResult = await fetchLiveIhsg();
            return res.json(liveResult);
        } catch (err) {
            return res.status(500).json({ error: 'Failed to fetch live IHSG: ' + err.message });
        }
    }

    const ticker = rawTicker;
    const sektor = TICKER_TO_SECTOR[ticker];

    if (!sektor) {
        return res.status(404).json({ error: `Ticker ${ticker} is not in the 167 IDX universe` });
    }

    try {
        const liveResult = await fetchLiveStock(ticker);
        res.json({
            ...liveResult,
            sektor: sektor
        });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// 7b. Dedicated IHSG Real-time Market Status Endpoint
app.get('/api/ihsg', async (req, res) => {
    try {
        const summary = await getIhsgSummary();
        res.json(summary);
    } catch (err) {
        res.status(500).json({ error: 'Failed to retrieve IHSG summary: ' + err.message });
    }
});

// 7c. Real-Time Market & Macroeconomic News (IDX & Ekonomi Indonesia)
app.get('/api/news', async (req, res) => {
    try {
        const { category, ticker, limit, refresh } = req.query;
        const items = await getMarketNews({
            category: category || 'all',
            ticker: ticker || null,
            limit: limit ? parseInt(limit, 10) : 12,
            refresh: refresh === 'true'
        });
        res.json({
            status: 'success',
            count: items.length,
            category: category || 'all',
            auto_updated_at: new Date().toISOString(),
            data: items
        });
    } catch (err) {
        res.status(500).json({ error: 'Failed to retrieve market news: ' + err.message });
    }
});

// 7d. Real-Time News to Support Specific Stock / Chart Analysis
app.get('/api/news/ticker/:ticker', async (req, res) => {
    try {
        const ticker = (req.params.ticker || 'BBCA').toUpperCase();
        const refresh = req.query.refresh === 'true';
        const items = await getTickerAnalysisNews(ticker, refresh);
        res.json({
            status: 'success',
            ticker: ticker,
            count: items.length,
            auto_updated_at: new Date().toISOString(),
            data: items
        });
    } catch (err) {
        res.status(500).json({ error: 'Failed to retrieve ticker news: ' + err.message });
    }
});

// 8. Screener Top 10 Picks
app.get('/api/screener', (req, res) => {
    const multi = getMultiHariRecords();
    const scalp = getScalpingRecords();

    const topSwing = multi
        .filter(r => (Number(r['MAPE_H+31(%)']) || 99) <= 18.0)
        .sort((a, b) => (Number(b['Potensi_H+31(%)']) || 0) - (Number(a['Potensi_H+31(%)']) || 0))
        .slice(0, 10);

    const topScalp = scalp
        .filter(r => (Number(r['Net_Gain_60m(%)']) || 0) > 0.3)
        .sort((a, b) => (Number(b['Net_Gain_60m(%)']) || 0) - (Number(a['Net_Gain_60m(%)']) || 0))
        .slice(0, 10);

    res.json({
        top_swing_10: topSwing,
        top_scalp_10: topScalp
    });
});

// 9. Automated Daily Cron Endpoint (Secured with optional CRON_SECRET for production)
let isUpdating = false;
app.all('/api/cron/update', async (req, res) => {
    // Security check: If CRON_SECRET is defined in environment, require matching token
    const cronSecret = process.env.CRON_SECRET;
    if (cronSecret) {
        const authHeader = req.headers.authorization || '';
        const queryKey = req.query.key || req.query.secret || '';
        const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : authHeader;

        if (token !== cronSecret && queryKey !== cronSecret) {
            return res.status(401).json({
                error: 'Unauthorized: Invalid or missing cron secret authorization'
            });
        }
    }

    if (isUpdating) {
        return res.status(429).json({ status: 'in_progress', message: 'Pembaruan data sedang berjalan...' });
    }

    try {
        isUpdating = true;
        console.log('[CRON] Menerima pemicu pembaruan data harian...');
        const meta = await runDailyUpdate();
        isUpdating = false;
        res.json({
            status: 'success',
            message: 'Data 167 emiten berhasil diperbarui secara otomatis',
            meta: meta
        });
    } catch (err) {
        isUpdating = false;
        console.error('[CRON ERROR]:', err);
        res.status(500).json({ error: err.message });
    }
});

// Helper to compute live IDX market session status (WIB time)
function getMarketStatusInfo() {
    const now = new Date();
    const formatter = new Intl.DateTimeFormat('en-US', {
        timeZone: 'Asia/Jakarta',
        hour12: false,
        weekday: 'short',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit'
    });
    const parts = formatter.formatToParts(now);
    const getPart = (type) => parts.find(p => p.type === type)?.value || '';

    const weekday = getPart('weekday'); // Mon, Tue, Wed, Thu, Fri, Sat, Sun
    const hour = parseInt(getPart('hour'), 10);
    const minute = parseInt(getPart('minute'), 10);
    const timeMinutes = hour * 60 + minute;
    const isWeekend = weekday === 'Sat' || weekday === 'Sun';

    let state = 'CLOSED';
    let statusText = 'Pasar Tutup';
    let detailText = '';

    if (isWeekend) {
        state = 'WEEKEND';
        statusText = 'Libur Akhir Pekan';
        detailText = 'Bursa BEI libur di akhir pekan. Perdagangan buka kembali Senin pukul 09:00 WIB.';
    } else if (timeMinutes >= (8 * 60 + 45) && timeMinutes < (9 * 60)) {
        state = 'PRE_OPEN';
        statusText = 'Pra-Pembukaan BEI';
        detailText = 'Sesi pra-pembukaan bursa aktif. Perdagangan reguler dimulai pukul 09:00 WIB.';
    } else if (timeMinutes >= (9 * 60) && timeMinutes < (16 * 60)) {
        state = 'OPEN';
        statusText = 'Pasar BEI Buka (Live)';
        detailText = 'Jam perdagangan reguler bursa aktif (09:00 - 16:00 WIB). Pembaruan otomatis harian berjalan pukul 16:30 WIB.';
    } else {
        state = 'CLOSED';
        statusText = 'Pasar Tutup';
        detailText = hour >= 16 
            ? 'Bursa BEI telah tutup hari ini. Buka kembali esok pukul 09:00 WIB.' 
            : 'Bursa BEI belum buka. Perdagangan hari ini dimulai pukul 09:00 WIB.';
    }

    return {
        state,
        statusText,
        detailText,
        currentTimeWib: `${getPart('day')}/${getPart('month')}/${getPart('year')} ${getPart('hour')}:${getPart('minute')} WIB`
    };
}

// 10. Update Status Endpoint
app.get('/api/status', (req, res) => {
    const market = getMarketStatusInfo();
    const statusFile = path.join(DATA_DIR, 'update_status.json');
    let meta = {};
    if (fs.existsSync(statusFile)) {
        try {
            meta = JSON.parse(fs.readFileSync(statusFile, 'utf8'));
        } catch (e) {}
    }
    res.json({
        ...meta,
        market: market,
        trading_hours: 'Senin - Jumat: Sesi 1 (09:00-12:00 WIB), Sesi 2 (13:30-15:49 WIB), Tutup 16:00 WIB',
        update_schedule: 'Setiap hari bursa pukul 16:30 WIB (Pasca penutupan pasar)'
    });
});

// Default catch-all fallback route to index.html
app.use((req, res) => {
    res.sendFile(path.join(FRONTEND_DIR, 'index.html'));
});

// Start Server
if (require.main === module) {
    app.listen(PORT, () => {
        console.log(`=======================================================`);
        console.log(`🚀 IDX AI Stock Terminal (Node.js) is RUNNING`);
        console.log(`📡 URL: http://localhost:${PORT}`);
        console.log(`📊 Universe: 167 Emiten BEI (Perbankan, Makanan, Perkebunan, Mineral)`);
        console.log(`✨ Powered by: Express, Lenis Smooth Scroll, GSAP, Chart.js`);
        console.log(`=======================================================`);
    });
}

module.exports = app;
