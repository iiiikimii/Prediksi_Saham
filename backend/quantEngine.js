/**
 * Quantitative Technical Analysis, BEI Tick Fractioning, & Buy-Worthiness Engine
 * Pure JavaScript — zero external binary dependencies.
 */

const FEE_BUY_RATE = 0.0015;  // 0.15% standard Indonesian retail broker buy fee
const FEE_SELL_RATE = 0.0025; // 0.25% standard sell fee (incl. 0.1% PPh Final)
const TOTAL_ROUND_TRIP_FEE_PCT = 0.40; // 0.40%

/**
 * Round price cleanly to Bursa Efek Indonesia (BEI) Fraksi Harga
 */
function roundToIdxTick(price, isIndex = false) {
    if (price === null || price === undefined || isNaN(price) || price <= 0) return 0;
    if (isIndex) return Number(Number(price).toFixed(2));

    const p = Number(price);
    let tick = 1;
    if (p < 200) tick = 1;
    else if (p < 500) tick = 2;
    else if (p < 2000) tick = 5;
    else if (p < 5000) tick = 10;
    else tick = 25;

    const rounded = Math.round(p / tick) * tick;
    return Math.max(tick === 1 ? 50 : tick, rounded);
}

/**
 * Exponential Moving Average (EMA) with SMA seed
 */
function calcEMA(values, period) {
    const n = values ? values.length : 0;
    const ema = new Array(n).fill(null);
    if (n < period || period <= 0) return ema;

    let sum = 0;
    for (let i = 0; i < period; i++) sum += values[i];
    ema[period - 1] = sum / period;

    const k = 2 / (period + 1);
    for (let i = period; i < n; i++) {
        ema[i] = values[i] * k + ema[i - 1] * (1 - k);
    }
    return ema;
}

/**
 * Wilder's Smoothed Relative Strength Index (RSI)
 */
function calcWilderRSI(closes, period = 14) {
    const n = closes ? closes.length : 0;
    const rsi = new Array(n).fill(null);
    if (n <= period) return rsi;

    let gains = 0;
    let losses = 0;
    for (let i = 1; i <= period; i++) {
        const diff = closes[i] - closes[i - 1];
        if (diff >= 0) gains += diff;
        else losses -= diff;
    }

    let avgGain = gains / period;
    let avgLoss = losses / period;
    rsi[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / (avgLoss + 1e-9));

    for (let i = period + 1; i < n; i++) {
        const diff = closes[i] - closes[i - 1];
        const gain = diff > 0 ? diff : 0;
        const loss = diff < 0 ? -diff : 0;
        avgGain = (avgGain * (period - 1) + gain) / period;
        avgLoss = (avgLoss * (period - 1) + loss) / period;
        rsi[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / (avgLoss + 1e-9));
    }

    return rsi;
}

/**
 * Wilder's Average True Range (ATR)
 */
function calcATR(bars, period = 14) {
    const n = bars ? bars.length : 0;
    const atr = new Array(n).fill(null);
    if (n <= period) return atr;

    const trs = [bars[0].high - bars[0].low];
    for (let i = 1; i < n; i++) {
        const h = bars[i].high;
        const l = bars[i].low;
        const pc = bars[i - 1].close;
        trs.push(Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc)));
    }

    let sum = 0;
    for (let i = 1; i <= period; i++) sum += trs[i];
    atr[period] = sum / period;

    for (let i = period + 1; i < n; i++) {
        atr[i] = (atr[i - 1] * (period - 1) + trs[i]) / period;
    }

    return atr;
}

/**
 * Enrich OHLCV bars with EMA(9,20,50), Wilder RSI(14), MACD(12,26,9), ATR(14), Vol Ratio
 */
function enrichIndicators(bars) {
    if (!bars || bars.length === 0) return [];
    const closes = bars.map(b => Number(b.close));
    const vols = bars.map(b => Number(b.volume || 0));

    const ema9 = calcEMA(closes, 9);
    const ema20 = calcEMA(closes, 20);
    const ema50 = calcEMA(closes, 50);
    const rsi14 = calcWilderRSI(closes, 14);
    const atr14 = calcATR(bars, 14);

    // MACD (12, 26, 9)
    const ema12 = calcEMA(closes, 12);
    const ema26 = calcEMA(closes, 26);
    const macdLine = closes.map((_, i) =>
        ema12[i] !== null && ema26[i] !== null ? ema12[i] - ema26[i] : null
    );
    const validMacd = macdLine.filter(v => v !== null);
    const macdSigValid = calcEMA(validMacd, 9);
    const macdOffset = bars.length - validMacd.length;
    const macdSignal = new Array(macdOffset).fill(null).concat(macdSigValid);

    return bars.map((b, i) => {
        let volRatio = 1.0;
        if (i >= 10) {
            const lookback = Math.min(20, i);
            let sumV = 0;
            for (let j = i - lookback; j < i; j++) sumV += vols[j];
            const avgV = sumV / lookback;
            if (avgV > 0 && vols[i] > 0) {
                volRatio = Number((vols[i] / avgV).toFixed(2));
            }
        }
        return {
            ...b,
            ema_9: ema9[i] !== null ? Number(ema9[i].toFixed(2)) : null,
            ema_20: ema20[i] !== null ? Number(ema20[i].toFixed(2)) : null,
            ema_50: ema50[i] !== null ? Number(ema50[i].toFixed(2)) : null,
            rsi_14: rsi14[i] !== null ? Number(rsi14[i].toFixed(2)) : 50.0,
            atr_14: atr14[i] !== null ? Number(atr14[i].toFixed(2)) : null,
            macd: macdLine[i] !== null ? Number(macdLine[i].toFixed(2)) : 0,
            macd_signal: macdSignal[i] !== null ? Number(macdSignal[i].toFixed(2)) : 0,
            vol_ratio: volRatio
        };
    });
}

/**
 * Compute Session VWAP on 5m bars (grouped by latest active trading date)
 */
function computeSessionVWAP(intradayBars) {
    if (!intradayBars || intradayBars.length === 0) return null;
    const lastBar = intradayBars[intradayBars.length - 1];
    const lastDay = String(lastBar.date || '').substring(0, 10);
    const sessionBars = intradayBars.filter(b => String(b.date || '').substring(0, 10) === lastDay);
    const targetBars = sessionBars.length >= 3 ? sessionBars : intradayBars.slice(-24);

    let pvSum = 0;
    let vSum = 0;
    const annotated = intradayBars.map(b => {
        const barDay = String(b.date || '').substring(0, 10);
        if (barDay === lastDay || targetBars.includes(b)) {
            const tp = (b.high + b.low + b.close) / 3;
            const vol = b.volume > 0 ? b.volume : 1;
            pvSum += tp * vol;
            vSum += vol;
            return { ...b, vwap: Number((pvSum / vSum).toFixed(2)) };
        }
        return { ...b, vwap: null };
    });

    const latestVwap = vSum > 0 ? Number((pvSum / vSum).toFixed(2)) : lastBar.close;
    return { vwap: latestVwap, bars: annotated };
}

/**
 * Calculate Net Profit % after standard IDX buy + sell broker fees (0.40%)
 */
function calcNetGainPct(entryPrice, targetPrice) {
    if (!entryPrice || entryPrice <= 0 || !targetPrice || targetPrice <= 0) return 0;
    const grossBuy = entryPrice * (1 + FEE_BUY_RATE);
    const netSell = targetPrice * (1 - FEE_SELL_RATE);
    return Number((((netSell - grossBuy) / grossBuy) * 100).toFixed(2));
}

/**
 * Beginner-friendly RSI interpretation
 */
function interpretRSI(rsi) {
    const val = Number(rsi || 50);
    if (val < 30) {
        return {
            value: Number(val.toFixed(1)),
            zone: 'oversold',
            label: 'Oversold (Area Murah / Diskon)',
            action_hint: 'Harga turun terlalu dalam. Peluang pantulan naik (rebound) tinggi — pantau konfirmasi candle hijau sebelum beli.'
        };
    }
    if (val <= 58) {
        return {
            value: Number(val.toFixed(1)),
            zone: 'healthy',
            label: 'Zona Akumulasi Sehat',
            action_hint: 'Momentum seimbang dan belum mahal. Ruang kenaikan ke target profit masih lebar — ideal untuk entry bertahap.'
        };
    }
    if (val <= 70) {
        return {
            value: Number(val.toFixed(1)),
            zone: 'strong',
            label: 'Momentum Kuat (Mendekati Puncak)',
            action_hint: 'Tren sedang naik kencang. Cocok untuk scalping cepat dengan Stop Loss ketat, hindari kejar harga terlalu atas.'
        };
    }
    return {
        value: Number(val.toFixed(1)),
        zone: 'overbought',
        label: 'Overbought (Jenuh Beli / Mahal)',
        action_hint: 'Harga sudah naik terlalu tinggi. Rawan aksi ambil untung (profit taking) — utamakan JUAL / tunggu koreksi sehat.'
    };
}

/**
 * Build calibrated 3-horizon predictions (Daily Scalp, Weekly Swing, Monthly Position)
 * + Transparent Worth-Buying Verdict
 */
function buildRealTimeAnalysis({
    ticker,
    sektor,
    isIndex = false,
    liveClose,
    prevClose,
    dayHigh,
    dayLow,
    dailyBars = [],
    intradayBars = [],
    baselineMulti = null,
    baselineScalp = null
}) {
    const latestDaily = dailyBars.length ? dailyBars[dailyBars.length - 1] : {};
    const vwapPack = computeSessionVWAP(intradayBars);
    const enrichedIntraday = vwapPack ? enrichIndicators(vwapPack.bars) : [];
    const latestIntra = enrichedIntraday.length ? enrichedIntraday[enrichedIntraday.length - 1] : {};

    const rsiDaily = Number(latestDaily.rsi_14 || 50);
    const rsiIntra = Number(latestIntra.rsi_14 || rsiDaily);
    const ema9 = Number(latestDaily.ema_9 || liveClose);
    const ema20 = Number(latestDaily.ema_20 || liveClose);
    const ema50 = Number(latestDaily.ema_50 || ema20);
    const macd = Number(latestDaily.macd || 0);
    const macdSig = Number(latestDaily.macd_signal || 0);
    const volRatioDaily = Number(latestDaily.vol_ratio || 1.0);
    const volRatioIntra = Number(latestIntra.vol_ratio || volRatioDaily);
    const vwap = Number(vwapPack?.vwap || liveClose);

    // Support & Resistance from last 20 daily bars
    const recent20 = dailyBars.slice(-20);
    const support20 = recent20.length
        ? Math.min(...recent20.map(b => Number(b.low || b.close)))
        : liveClose * 0.94;
    const resistance20 = recent20.length
        ? Math.max(...recent20.map(b => Number(b.high || b.close)))
        : liveClose * 1.08;

    const atrDaily = Number(latestDaily.atr_14 || liveClose * 0.024);
    const atrIntra = Number(latestIntra.atr_14 || liveClose * 0.007);
    const dailyVolPct = liveClose > 0 ? (atrDaily / liveClose) * 100 : 2.4;
    const intraVolPct = liveClose > 0 ? (atrIntra / liveClose) * 100 : 0.7;

    // Estimated daily rupiah liquidity
    const lastVol = Number(latestDaily.volume || 0);
    const turnoverRp = liveClose * lastVol;

    // -------------------------------------------------------------------------
    // 1. HORIZON HARIAN / SCALPING (5m, 15m, 30m, 60m)
    // -------------------------------------------------------------------------
    const baseScalpPct = baselineScalp && baselineScalp['Delta_+60m(%)'] !== undefined
        ? Number(baselineScalp['Delta_+60m(%)'])
        : 1.4;

    let scalpMomentumBias = 0;
    if (liveClose >= vwap) scalpMomentumBias += 0.45;
    else scalpMomentumBias -= 0.25;
    if (rsiIntra < 35) scalpMomentumBias += 0.65;
    else if (rsiIntra > 72) scalpMomentumBias -= 0.95;
    if (volRatioIntra >= 1.3 || volRatioDaily >= 1.3) scalpMomentumBias += 0.45;

    const rawScalp60Pct = Math.max(-2.5, Math.min(4.8, (baseScalpPct * 0.45) + (intraVolPct * 1.45) + scalpMomentumBias));
    const scalp60Pct = isIndex ? Math.max(-1.2, Math.min(1.5, rawScalp60Pct * 0.4)) : rawScalp60Pct;

    const scalp5m = roundToIdxTick(liveClose * (1 + (scalp60Pct * 0.18) / 100), isIndex);
    const scalp15m = roundToIdxTick(liveClose * (1 + (scalp60Pct * 0.42) / 100), isIndex);
    const scalp30m = roundToIdxTick(liveClose * (1 + (scalp60Pct * 0.72) / 100), isIndex);
    const scalp60m = roundToIdxTick(liveClose * (1 + scalp60Pct / 100), isIndex);

    const tpScalpRaw = Math.max(liveClose * (isIndex ? 1.005 : 1.012), liveClose + atrIntra * 2.2, scalp60m);
    const tpScalp = roundToIdxTick(tpScalpRaw, isIndex);
    const slScalpRaw = Math.min(liveClose * (isIndex ? 0.996 : 0.988), liveClose - Math.max(atrIntra * 1.3, liveClose * 0.008));
    const slScalp = roundToIdxTick(slScalpRaw, isIndex);

    const netScalp60Pct = calcNetGainPct(liveClose, scalp60m);
    const netScalpTpPct = calcNetGainPct(liveClose, tpScalp);
    const rrrScalp = Number(((tpScalp - liveClose) / Math.max(1, liveClose - slScalp)).toFixed(2));

    // -------------------------------------------------------------------------
    // 2. HORIZON MINGGUAN (H+1 s/d H+7) & BULANAN (H+14 s/d H+31)
    // -------------------------------------------------------------------------
    const baseMulti31 = baselineMulti && baselineMulti['Potensi_H+31(%)'] !== undefined
        ? Number(baselineMulti['Potensi_H+31(%)'])
        : 7.5;

    let dailyTrendAdj = 0;
    if (liveClose >= ema20 && ema20 >= ema50) dailyTrendAdj += 2.2;
    else if (liveClose >= ema20) dailyTrendAdj += 1.0;
    else dailyTrendAdj -= 1.8;

    if (macd > macdSig) dailyTrendAdj += 1.5;
    else dailyTrendAdj -= 1.0;

    if (rsiDaily < 35) dailyTrendAdj += 3.0;
    else if (rsiDaily > 72) dailyTrendAdj -= 4.5;

    if (volRatioDaily >= 1.3) dailyTrendAdj += 1.2;

    const calibrated31Pct = isIndex
        ? Math.max(-3.5, Math.min(8.0, (baseMulti31 * 0.45) + (dailyTrendAdj * 0.45)))
        : Math.max(-8.0, Math.min(26.0, (baseMulti31 * 0.65) + dailyTrendAdj));

    const calibrated7Pct = Number((calibrated31Pct * 0.36).toFixed(2));
    const calibrated1Pct = Number((calibrated31Pct * 0.11).toFixed(2));

    const h1 = roundToIdxTick(liveClose * (1 + calibrated1Pct / 100), isIndex);
    const h7 = roundToIdxTick(liveClose * (1 + calibrated7Pct / 100), isIndex);
    const h14 = roundToIdxTick(liveClose * (1 + (calibrated31Pct * 0.56) / 100), isIndex);
    const h21 = roundToIdxTick(liveClose * (1 + (calibrated31Pct * 0.76) / 100), isIndex);
    const h30 = roundToIdxTick(liveClose * (1 + (calibrated31Pct * 0.96) / 100), isIndex);
    const h31 = roundToIdxTick(liveClose * (1 + calibrated31Pct / 100), isIndex);

    // Weekly TP / SL
    const tpWeekly = roundToIdxTick(Math.max(h7, liveClose + atrDaily * 2.2, liveClose * (isIndex ? 1.015 : 1.03)), isIndex);
    const slWeekly = roundToIdxTick(Math.max(support20 * 0.99, liveClose - Math.max(atrDaily * 1.2, liveClose * (isIndex ? 0.012 : 0.025))), isIndex);
    const safeSlWeekly = slWeekly >= liveClose ? roundToIdxTick(liveClose * 0.97, isIndex) : slWeekly;
    const netWeeklyPct = calcNetGainPct(liveClose, tpWeekly);
    const rrrWeekly = Number(((tpWeekly - liveClose) / Math.max(1, liveClose - safeSlWeekly)).toFixed(2));

    // Monthly TP / SL
    const tpMonthly = roundToIdxTick(Math.max(h31, liveClose * (isIndex ? 1.03 : 1.06)), isIndex);
    const slMonthly = roundToIdxTick(Math.max(support20 * 0.975, liveClose - Math.max(atrDaily * 1.8, liveClose * (isIndex ? 0.025 : 0.045))), isIndex);
    const safeSlMonthly = slMonthly >= liveClose ? roundToIdxTick(liveClose * 0.95, isIndex) : slMonthly;
    const netMonthlyPct = calcNetGainPct(liveClose, tpMonthly);
    const rrrMonthly = Number(((tpMonthly - liveClose) / Math.max(1, liveClose - safeSlMonthly)).toFixed(2));

    // -------------------------------------------------------------------------
    // 3. CONFLUENCE SCORE & BUY-WORTHINESS EVALUATION (TRANSPARENT CHECKLIST)
    // -------------------------------------------------------------------------
    let score = 48;
    const checks = [];

    // Check 1: Trend & VWAP/EMA Alignment
    const aboveVwap = liveClose >= vwap;
    const aboveEma20 = liveClose >= ema20;
    if (aboveVwap && aboveEma20) {
        score += 14;
        checks.push({
            id: 'trend',
            status: 'pass',
            label: 'Tren & Posisi VWAP/EMA',
            detail: `Harga (${liveClose.toLocaleString('id-ID')}) di atas VWAP (${Math.round(vwap).toLocaleString('id-ID')}) & EMA20 — buyer mendominasi.`
        });
    } else if (aboveVwap || aboveEma20) {
        score += 5;
        checks.push({
            id: 'trend',
            status: 'warn',
            label: 'Tren & Posisi VWAP/EMA',
            detail: aboveVwap
                ? 'Harga intraday kuat di atas VWAP, namun tren harian masih di bawah EMA20 (cocok scalp cepat).'
                : 'Tren harian di atas EMA20, namun harga intraday sedikit di bawah VWAP (tunggu pantulan).'
        });
    } else {
        score -= 10;
        checks.push({
            id: 'trend',
            status: 'fail',
            label: 'Tren & Posisi VWAP/EMA',
            detail: 'Harga masih bergerak di bawah VWAP & EMA20. Tekanan jual masih dominan.'
        });
    }

    // Check 2: RSI (14) Zone
    const activeRsi = rsiDaily;
    if (activeRsi >= 30 && activeRsi <= 58) {
        score += 14;
        checks.push({
            id: 'rsi',
            status: 'pass',
            label: `RSI (14): ${activeRsi.toFixed(1)}`,
            detail: 'Berada di zona akumulasi aman (30–58). Harga belum mahal dan ruang naik masih luas.'
        });
    } else if (activeRsi < 30) {
        score += 12;
        checks.push({
            id: 'rsi',
            status: 'pass',
            label: `RSI (14): ${activeRsi.toFixed(1)}`,
            detail: 'Area Oversold (<30 / diskon). Potensi technical rebound tinggi dengan SL ketat.'
        });
    } else if (activeRsi <= 70) {
        score += 3;
        checks.push({
            id: 'rsi',
            status: 'warn',
            label: `RSI (14): ${activeRsi.toFixed(1)}`,
            detail: 'Momentum kuat namun mulai mendekati area jenuh beli (70). Batasi posisi.'
        });
    } else {
        score -= 18;
        checks.push({
            id: 'rsi',
            status: 'fail',
            label: `RSI (14): ${activeRsi.toFixed(1)}`,
            detail: 'Overbought (>70). Harga sudah terlalu mahal dan rawan aksi ambil untung mendadak.'
        });
    }

    // Check 3: Volume & Liquidity
    const bestVolRatio = Math.max(volRatioDaily, volRatioIntra);
    const isLiquid = isIndex || turnoverRp === 0 || turnoverRp >= 500_000_000; // >= Rp 500 Juta or unknown
    if (bestVolRatio >= 1.25 && isLiquid) {
        score += 12;
        checks.push({
            id: 'volume',
            status: 'pass',
            label: `Volume ${bestVolRatio.toFixed(2)}x Rata-rata`,
            detail: 'Lonjakan transaksi mengonfirmasi minat beli nyata & orderbook likuid untuk scalping.'
        });
    } else if (isLiquid) {
        score += 2;
        checks.push({
            id: 'volume',
            status: 'warn',
            label: `Volume ${bestVolRatio.toFixed(2)}x Rata-rata`,
            detail: 'Volume masih normal. Tunggu dorongan volume >1.25x untuk breakout lebih meyakinkan.'
        });
    } else {
        score -= 12;
        checks.push({
            id: 'volume',
            status: 'fail',
            label: `Likuiditas Tipis (${bestVolRatio.toFixed(2)}x)`,
            detail: 'Nilai transaksi harian kecil (<Rp 500 Juta). Berisiko sulit menjual cepat saat scalping.'
        });
    }

    // Check 4: Net Profit vs Fee Sekuritas (0.40%)
    if (netScalpTpPct >= 1.0) {
        score += 8;
        checks.push({
            id: 'netprofit',
            status: 'pass',
            label: `Est. Net Profit Scalp: +${netScalpTpPct.toFixed(2)}%`,
            detail: 'Potensi profit jauh menutup biaya beli+jual sekuritas 0.40%.'
        });
    } else if (netScalpTpPct > 0.2) {
        score += 2;
        checks.push({
            id: 'netprofit',
            status: 'warn',
            label: `Est. Net Profit Scalp: +${netScalpTpPct.toFixed(2)}%`,
            detail: 'Margin bersih tipis setelah dikurangi fee 0.40%. Hanya untuk eksekusi disiplin.'
        });
    } else {
        score -= 12;
        checks.push({
            id: 'netprofit',
            status: 'fail',
            label: `Est. Net Profit: ${netScalpTpPct.toFixed(2)}%`,
            detail: 'Potensi cuan tidak cukup menutup biaya fee transaksi bursa 0.40%.'
        });
    }

    // Check 5: Risk-Reward Ratio (Weekly/Monthly)
    if (rrrMonthly >= 1.8) {
        score += 8;
        checks.push({
            id: 'rrr',
            status: 'pass',
            label: `Risk/Reward 1 : ${rrrMonthly.toFixed(2)}`,
            detail: 'Potensi imbal hasil hampir 2x lebih besar dari batas Stop Loss.'
        });
    } else if (rrrMonthly >= 1.3) {
        score += 2;
        checks.push({
            id: 'rrr',
            status: 'warn',
            label: `Risk/Reward 1 : ${rrrMonthly.toFixed(2)}`,
            detail: 'Rasio risiko cukup berimbang, pertimbangkan cari entry lebih dekat support.'
        });
    } else {
        score -= 8;
        checks.push({
            id: 'rrr',
            status: 'fail',
            label: `Risk/Reward 1 : ${rrrMonthly.toFixed(2)}`,
            detail: 'Jarak risiko Stop Loss terlalu lebar dibanding potensi profit (<1.3x).'
        });
    }

    score = Math.max(8, Math.min(96, Math.round(score)));

    // Overall Verdict
    let verdict = 'PANTAU / TUNGGU';
    let verdictCode = 'WATCH';
    let summary = 'Kondisi netral. Pantau konfirmasi volume atau tunggu harga masuk area entry yang lebih aman.';

    if (score >= 70 && rsiDaily <= 68 && netScalpTpPct >= 0.8) {
        verdict = 'LAYAK BELI';
        verdictCode = 'BUY_WORTHY';
        summary = 'Tren, momentum RSI, likuiditas volume, dan potensi net profit bersih pasca-fee 0.40% mendukung entry terukur.';
    } else if (score < 48 || rsiDaily > 72 || netMonthlyPct < 0) {
        verdict = 'HINDARI DULU';
        verdictCode = 'AVOID';
        summary = rsiDaily > 72
            ? 'RSI sudah overbought (>70). Jangan FOMO beli di pucuk — tunggu koreksi wajar atau amankan profit.'
            : 'Struktur harga atau rasio risiko-keuntungan belum mendukung pembelian saat ini.';
    }

    // Determine Swing Signal & Scalp Signal cleanly
    let swingSignal = 'HOLD / WAIT';
    if (verdictCode === 'BUY_WORTHY' && calibrated31Pct >= 10.0) swingSignal = 'STRONG BUY';
    else if (verdictCode === 'BUY_WORTHY' || calibrated31Pct >= 5.0) swingSignal = 'BUY';
    else if (rsiDaily > 72 || calibrated31Pct < -1.5) swingSignal = 'TAKE PROFIT / SELL';

    let scalpSignal = 'PANTAU SCALP';
    if (netScalpTpPct >= 1.2 && aboveVwap && rsiIntra < 68 && bestVolRatio >= 1.2) scalpSignal = 'STRONG SCALP BUY';
    else if (netScalpTpPct >= 0.7 && rsiIntra < 68) scalpSignal = 'SPECULATIVE BUY';
    else if (rsiIntra > 72 || netScalpTpPct <= 0) scalpSignal = 'HINDARI / OVERBOUGHT';

    const entryZoneLow = roundToIdxTick(Math.min(liveClose, Math.max(support20, liveClose * 0.992)), isIndex);
    const entryZoneHigh = roundToIdxTick(liveClose, isIndex);

    const horizonFit = {
        daily: {
            horizon: 'Harian (Scalping 5m–60m)',
            suitable: scalpSignal.includes('BUY') && isLiquid,
            label: scalpSignal.includes('BUY') && isLiquid ? 'Layak Scalp' : (rsiIntra > 70 ? 'Jenuh Beli' : 'Tunggu Momen'),
            entry_zone: [entryZoneLow, entryZoneHigh],
            tp: tpScalp,
            sl: slScalp,
            net_gain_pct: netScalpTpPct,
            rrr: rrrScalp,
            reason: aboveVwap
                ? `Harga di atas VWAP dengan RSI 5m ${rsiIntra.toFixed(1)} & Net TP +${netScalpTpPct.toFixed(2)}%`
                : `Harga di bawah VWAP; tunggu tembus Rp ${Math.round(vwap).toLocaleString('id-ID')}`
        },
        weekly: {
            horizon: 'Mingguan (Swing H+7)',
            suitable: rrrWeekly >= 1.5 && rsiDaily < 65 && (aboveEma20 || rsiDaily < 35),
            label: rrrWeekly >= 1.5 && rsiDaily < 65 ? 'Layak Swing' : 'Tunggu Pullback',
            entry_zone: [entryZoneLow, entryZoneHigh],
            tp: tpWeekly,
            sl: safeSlWeekly,
            net_gain_pct: netWeeklyPct,
            rrr: rrrWeekly,
            reason: `Target H+7 ${formatPlainPct(calibrated7Pct)} dengan RRR 1:${rrrWeekly.toFixed(2)}`
        },
        monthly: {
            horizon: 'Bulanan (Position H+31)',
            suitable: rrrMonthly >= 1.6 && calibrated31Pct >= 4.0 && rsiDaily < 70,
            label: rrrMonthly >= 1.6 && calibrated31Pct >= 4.0 ? 'Layak Hold' : 'Waspada / Netral',
            entry_zone: [entryZoneLow, entryZoneHigh],
            tp: tpMonthly,
            sl: safeSlMonthly,
            net_gain_pct: netMonthlyPct,
            rrr: rrrMonthly,
            reason: `Proyeksi H+31 ${formatPlainPct(calibrated31Pct)} menuju area resisten`
        }
    };

    const pctChange = prevClose > 0 ? Number((((liveClose - prevClose) / prevClose) * 100).toFixed(2)) : 0;

    return {
        kode: ticker,
        sektor,
        live_close: liveClose,
        prev_close: prevClose,
        pct_change_today: pctChange,
        day_high: dayHigh || liveClose,
        day_low: dayLow || liveClose,
        vwap: roundToIdxTick(vwap, isIndex),
        support_20: roundToIdxTick(support20, isIndex),
        resistance_20: roundToIdxTick(resistance20, isIndex),
        atr_14: Number(atrDaily.toFixed(2)),
        daily_vol_pct: Number(dailyVolPct.toFixed(2)),
        intra_vol_pct: Number(intraVolPct.toFixed(2)),
        turnover_rp: Math.round(turnoverRp),
        confluence_score: score,
        indicators: {
            rsi_14: Number(rsiDaily.toFixed(2)),
            rsi_5m: Number(rsiIntra.toFixed(2)),
            rsi_status: interpretRSI(rsiDaily).label,
            macd_status: macd > macdSig ? 'Bullish Crossover' : 'Bearish / Melambat',
            trend_ema: liveClose >= ema20
                ? (ema20 >= ema50 ? 'Strong Uptrend (EMA20 > EMA50)' : 'Uptrend di atas EMA20')
                : 'Di bawah EMA20 (Konsolidasi)',
            vwap_status: aboveVwap ? 'Di atas VWAP (Buyer Kontrol)' : 'Di bawah VWAP (Hati-hati)',
            volume_surge: bestVolRatio >= 1.25,
            vol_ratio: Number(bestVolRatio.toFixed(2)),
            ema_9: Number(ema9.toFixed(2)),
            ema_20: Number(ema20.toFixed(2)),
            ema_50: Number(ema50.toFixed(2))
        },
        worth_buying: {
            verdict,
            verdict_code: verdictCode,
            score,
            summary,
            rsi_guide: interpretRSI(rsiDaily),
            rsi_5m_guide: interpretRSI(rsiIntra),
            checks,
            horizons: horizonFit
        },
        multi_data: {
            Kode: ticker,
            Sektor: sektor,
            Close_Terakhir: liveClose,
            'H+1': h1,
            'H+7': h7,
            'H+14': h14,
            'H+21': h21,
            'H+30': h30,
            'H+31': h31,
            'Potensi_H+1(%)': calibrated1Pct,
            'Potensi_H+7(%)': calibrated7Pct,
            'Potensi_H+31(%)': Number(calibrated31Pct.toFixed(2)),
            Sinyal_Swing: swingSignal,
            Target_Price: tpMonthly,
            Stop_Loss: safeSlMonthly,
            RRR: rrrMonthly,
            'MAPE_H+31(%)': Number(baselineMulti?.['MAPE_H+31(%)'] || 10.5)
        },
        scalp_data: {
            Kode: ticker,
            Sektor: sektor,
            Last_Close: liveClose,
            '+5m': scalp5m,
            '+15m': scalp15m,
            '+30m': scalp30m,
            '+60m': scalp60m,
            'Delta_+60m(%)': Number(scalp60Pct.toFixed(2)),
            'Net_Gain_60m(%)': netScalp60Pct,
            'Net_Gain_TP(%)': netScalpTpPct,
            Volume_Status: bestVolRatio >= 1.25 ? `SURGE (${bestVolRatio.toFixed(1)}x)` : `NORMAL (${bestVolRatio.toFixed(1)}x)`,
            Sinyal_Scalp: scalpSignal,
            Entry_Zone: `${entryZoneLow} - ${entryZoneHigh}`,
            TP_Scalp: tpScalp,
            SL_Scalp: slScalp,
            RRR_Scalp: rrrScalp,
            'MAPE_60m(%)': Number(baselineScalp?.['MAPE_60m(%)'] || 1.15)
        },
        history_intraday: enrichedIntraday.slice(-60),
        forecast_scalp: [
            { label: '+5m', price: scalp5m },
            { label: '+15m', price: scalp15m },
            { label: '+30m', price: scalp30m },
            { label: '+60m', price: scalp60m }
        ]
    };
}

function formatPlainPct(v) {
    const num = Number(v || 0);
    return `${num >= 0 ? '+' : ''}${num.toFixed(2)}%`;
}

module.exports = {
    FEE_BUY_RATE,
    FEE_SELL_RATE,
    TOTAL_ROUND_TRIP_FEE_PCT,
    roundToIdxTick,
    calcEMA,
    calcWilderRSI,
    calcATR,
    enrichIndicators,
    computeSessionVWAP,
    calcNetGainPct,
    interpretRSI,
    buildRealTimeAnalysis
};
