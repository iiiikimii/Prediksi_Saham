/**
 * IDX Stock Terminal - Real-Time Frontend Client
 * Powered by Lenis Smooth Scroll, GSAP, Chart.js + Annotation, and Live Yahoo Finance Sync
 */

document.addEventListener('DOMContentLoaded', () => {
    // -------------------------------------------------------------------------
    // 1. SETUP LENIS SMOOTH SCROLL & GSAP SYNC
    // -------------------------------------------------------------------------
    let lenis;
    try {
        lenis = new Lenis({
            duration: 1.05,
            easing: (t) => Math.min(1, 1.001 - Math.pow(2, -10 * t)),
            direction: 'vertical',
            gestureDirection: 'vertical',
            smooth: true,
            mouseMultiplier: 1,
            smoothTouch: false,
            touchMultiplier: 2,
            infinite: false
        });

        function raf(time) {
            lenis.raf(time);
            requestAnimationFrame(raf);
        }
        requestAnimationFrame(raf);

        if (typeof ScrollTrigger !== 'undefined') {
            lenis.on('scroll', ScrollTrigger.update);
            gsap.ticker.add((time) => {
                lenis.raf(time * 1000);
            });
            gsap.ticker.lagSmoothing(0);
        }
    } catch (e) {
        console.warn("Lenis initialization skipped:", e);
    }

    function scrollToElement(el) {
        if (!el) return;
        if (lenis && typeof lenis.scrollTo === 'function') {
            lenis.scrollTo(el, { offset: -64 });
        } else {
            el.scrollIntoView({ behavior: 'smooth' });
        }
    }

    // Crisp Subtle Entrance Animation (No 3D card-tilt gimmick)
    if (typeof gsap !== 'undefined') {
        const heroTitle = document.getElementById('heroTitle');
        if (heroTitle) {
            gsap.from(heroTitle, {
                opacity: 0,
                y: 12,
                duration: 0.45,
                ease: "power2.out",
                clearProps: "opacity,transform"
            });
        }
        gsap.from(".kpi-card", {
            opacity: 0,
            y: 10,
            stagger: 0.05,
            duration: 0.4,
            ease: "power2.out",
            clearProps: "all"
        });
    }

    // Smooth Anchor Navigation
    document.querySelectorAll('a[href^="#"]').forEach(anchor => {
        anchor.addEventListener('click', function (e) {
            const href = this.getAttribute('href');
            if (href && href.startsWith('#') && href.length > 1) {
                const target = document.querySelector(href);
                if (target) {
                    e.preventDefault();
                    document.querySelectorAll('.nav-link').forEach(link => link.classList.remove('active'));
                    this.classList.add('active');
                    scrollToElement(target);
                }
            }
        });
    });

    // -------------------------------------------------------------------------
    // SHARED STATE & HELPERS
    // -------------------------------------------------------------------------
    let stockChart = null;
    const ctx = document.getElementById('stockForecastChart').getContext('2d');
    let currentStockPayload = null;
    let currentChartMode = 'monthly'; // 'daily' | 'weekly' | 'monthly'
    let radarHorizonMode = 'daily';
    let cachedRadarData = [];

    function formatRupiah(val) {
        if (val === null || val === undefined) return "-";
        const num = parseFloat(String(val).replace(/[^\d.-]/g, ''));
        if (isNaN(num)) return "-";
        const absRounded = Math.round(Math.abs(num)).toLocaleString('id-ID');
        return (num < 0 ? "-Rp " : "Rp ") + absRounded;
    }

    function formatSignedRupiah(val) {
        if (val === null || val === undefined || isNaN(val)) return "Rp 0";
        const num = Math.round(Number(val));
        const sign = num > 0 ? "+" : (num < 0 ? "-" : "");
        return `${sign}Rp ${Math.abs(num).toLocaleString('id-ID')}`;
    }

    function formatPercent(val) {
        if (val === null || val === undefined) return "-";
        const num = parseFloat(String(val).replace(/[%+]/g, ''));
        if (isNaN(num)) return "-";
        const sign = num > 0 ? "+" : "";
        return `${sign}${num.toFixed(2)}%`;
    }

    function calcNetPctClient(entry, target) {
        if (!entry || entry <= 0 || !target || target <= 0) return 0;
        const grossBuy = entry * 1.0015;
        const netSell = target * 0.9975;
        return ((netSell - grossBuy) / grossBuy) * 100;
    }

    function escapeHtml(str) {
        return String(str || '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    // -------------------------------------------------------------------------
    // 2. MULTI-TIMEFRAME CHART RENDERER (DAILY 5m+VWAP | WEEKLY 7D | MONTHLY 31D)
    // -------------------------------------------------------------------------
    function renderStockChartByMode(data, mode) {
        if (!data) return;
        const isIndex = (data.kode === 'IHSG' || data.symbol === '^JKSE');

        let historyBars = [];
        let forecastPoints = [];
        let refLineData = [];
        let refLineLabel = 'EMA 20';
        let forecastLabel = 'Proyeksi Kuantitatif 31H';
        let tp = Number(data.multi_data?.Target_Price || data.live_close * 1.08);
        let sl = Number(data.multi_data?.Stop_Loss || data.live_close * 0.95);
        const currentPrice = Number(data.live_close || data.multi_data?.Close_Terakhir || 1000);

        if (mode === 'daily') {
            const intra = Array.isArray(data.history_intraday) && data.history_intraday.length > 2
                ? data.history_intraday
                : (data.history || []).slice(-25);
            historyBars = intra.map(b => ({
                label: String(b.date || '').length > 10 ? String(b.date).slice(11, 16) : b.date,
                close: Number(b.close),
                ref: b.vwap !== null && b.vwap !== undefined ? Number(b.vwap) : (b.ema_20 ? Number(b.ema_20) : null)
            }));
            const scalpForecast = data.forecast_scalp || [
                { label: '+5m', price: data.scalp_data?.['+5m'] || currentPrice },
                { label: '+15m', price: data.scalp_data?.['+15m'] || currentPrice },
                { label: '+30m', price: data.scalp_data?.['+30m'] || currentPrice },
                { label: '+60m', price: data.scalp_data?.['+60m'] || currentPrice }
            ];
            forecastPoints = scalpForecast.map(f => ({
                date: f.label,
                projected_price: Number(f.price),
                is_target: true
            }));
            refLineLabel = 'VWAP Sesi';
            forecastLabel = 'Proyeksi Intraday (+5m s/d +60m)';
            tp = Number(data.worth_buying?.horizons?.daily?.tp || data.scalp_data?.TP_Scalp || tp);
            sl = Number(data.worth_buying?.horizons?.daily?.sl || data.scalp_data?.SL_Scalp || sl);
        } else if (mode === 'weekly') {
            const daily = (data.history || []).slice(-25);
            historyBars = daily.map(b => ({
                label: b.date,
                close: Number(b.close),
                ref: b.ema_20 ? Number(b.ema_20) : null
            }));
            const weeklyTraj = (data.forecast_weekly && data.forecast_weekly.length)
                ? data.forecast_weekly
                : (data.forecast_trajectory || []).slice(0, 7);
            forecastPoints = weeklyTraj;
            refLineLabel = 'EMA 20';
            forecastLabel = 'Proyeksi Mingguan (7 Hari)';
            tp = Number(data.worth_buying?.horizons?.weekly?.tp || data.multi_data?.['H+7'] || tp);
            sl = Number(data.worth_buying?.horizons?.weekly?.sl || sl);
        } else {
            const daily = data.history || [];
            historyBars = daily.map(b => ({
                label: b.date,
                close: Number(b.close),
                ref: b.ema_20 ? Number(b.ema_20) : null
            }));
            forecastPoints = data.forecast_trajectory || [];
            refLineLabel = 'EMA 20';
            forecastLabel = 'Proyeksi Bulanan (31 Hari)';
            tp = Number(data.worth_buying?.horizons?.monthly?.tp || data.multi_data?.Target_Price || tp);
            sl = Number(data.worth_buying?.horizons?.monthly?.sl || data.multi_data?.Stop_Loss || sl);
        }

        if (stockChart) {
            stockChart.destroy();
        }

        if (!historyBars.length) {
            historyBars = [{ label: 'Live', close: currentPrice, ref: currentPrice }];
        }
        if (!forecastPoints.length) {
            forecastPoints = [{ date: 'Target', projected_price: tp, is_target: true }];
        }

        const histLabels = historyBars.map(b => b.label);
        const forecastLabels = forecastPoints.map(f => f.date);
        const allLabels = [...histLabels, ...forecastLabels];

        const histClose = historyBars.map(b => b.close);
        const histSeries = [...histClose, ...new Array(forecastLabels.length).fill(null)];
        refLineData = [...historyBars.map(b => b.ref), ...new Array(forecastLabels.length).fill(null)];

        const forecastPrices = forecastPoints.map(d => d.projected_price);
        const lastHistClose = histClose.length ? histClose[histClose.length - 1] : currentPrice;
        const forecastSeries = [
            ...new Array(Math.max(0, histLabels.length - 1)).fill(null),
            lastHistClose,
            ...forecastPrices
        ];

        const targetPointRadius = allLabels.map((_, idx) => {
            if (idx < histLabels.length) return 0;
            const fIdx = idx - histLabels.length;
            return (forecastPoints[fIdx] && forecastPoints[fIdx].is_target) ? 5.5 : 0;
        });

        const targetPointColor = allLabels.map((_, idx) => {
            if (idx < histLabels.length) return '#ffffff';
            const fIdx = idx - histLabels.length;
            if (forecastPoints[fIdx] && forecastPoints[fIdx].is_target) {
                return forecastPoints[fIdx].projected_price >= currentPrice ? '#10b981' : '#f43f5e';
            }
            return '#38bdf8';
        });

        const allValues = [...histClose, ...forecastPrices, tp, sl].filter(v => v !== null && !isNaN(v));
        const padFactor = mode === 'daily' ? 0.008 : (isIndex ? 0.015 : 0.03);
        const minVal = Math.min(...allValues) * (1 - padFactor);
        const maxVal = Math.max(...allValues) * (1 + padFactor);

        const gradientForecast = ctx.createLinearGradient(0, 0, 0, 380);
        gradientForecast.addColorStop(0, 'rgba(56, 189, 248, 0.22)');
        gradientForecast.addColorStop(1, 'rgba(56, 189, 248, 0.0)');

        const annotations = {};
        if (!isNaN(tp) && tp > 0) {
            annotations.tpLine = {
                type: 'line',
                yMin: tp,
                yMax: tp,
                borderColor: 'rgba(16, 185, 129, 0.65)',
                borderWidth: 1.5,
                borderDash: [5, 5],
                label: {
                    display: true,
                    content: `TP ${isIndex ? tp : formatRupiah(tp)}`,
                    position: 'end',
                    backgroundColor: 'rgba(16, 185, 129, 0.85)',
                    color: '#031c18',
                    font: { size: 10, weight: 'bold', family: 'JetBrains Mono' },
                    padding: 3
                }
            };
        }
        if (!isNaN(sl) && sl > 0) {
            annotations.slLine = {
                type: 'line',
                yMin: sl,
                yMax: sl,
                borderColor: 'rgba(244, 63, 94, 0.65)',
                borderWidth: 1.5,
                borderDash: [5, 5],
                label: {
                    display: true,
                    content: `SL ${isIndex ? sl : formatRupiah(sl)}`,
                    position: 'end',
                    backgroundColor: 'rgba(244, 63, 94, 0.85)',
                    color: '#ffffff',
                    font: { size: 10, weight: 'bold', family: 'JetBrains Mono' },
                    padding: 3
                }
            };
        }

        stockChart = new Chart(ctx, {
            type: 'line',
            data: {
                labels: allLabels,
                datasets: [
                    {
                        label: mode === 'daily' ? 'Harga Aktual (5m)' : 'Harga Aktual (1H)',
                        data: histSeries,
                        borderColor: '#cbd5e1',
                        borderWidth: 2,
                        pointRadius: 0,
                        pointHoverRadius: 5,
                        tension: 0.12
                    },
                    {
                        label: refLineLabel,
                        data: refLineData,
                        borderColor: '#f59e0b',
                        borderWidth: 1.5,
                        borderDash: [4, 4],
                        pointRadius: 0,
                        tension: 0.15
                    },
                    {
                        label: forecastLabel,
                        data: forecastSeries,
                        borderColor: '#38bdf8',
                        borderWidth: 2.5,
                        backgroundColor: gradientForecast,
                        fill: true,
                        pointRadius: targetPointRadius,
                        pointBackgroundColor: targetPointColor,
                        pointBorderColor: '#ffffff',
                        pointBorderWidth: 1.5,
                        pointHoverRadius: 7,
                        tension: 0.2
                    }
                ]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                interaction: {
                    mode: 'index',
                    intersect: false
                },
                scales: {
                    x: {
                        grid: { color: 'rgba(255, 255, 255, 0.04)' },
                        ticks: {
                            color: '#64748b',
                            maxTicksLimit: 9,
                            font: { family: 'Plus Jakarta Sans', size: 11 }
                        }
                    },
                    y: {
                        min: isIndex ? Number(minVal.toFixed(2)) : Math.floor(minVal),
                        max: isIndex ? Number(maxVal.toFixed(2)) : Math.ceil(maxVal),
                        grid: { color: 'rgba(255, 255, 255, 0.05)' },
                        ticks: {
                            color: '#64748b',
                            font: { family: 'JetBrains Mono', size: 11 },
                            callback: (val) => isIndex
                                ? Math.round(val).toLocaleString('id-ID') + " Pts"
                                : "Rp " + Math.round(val).toLocaleString('id-ID')
                        }
                    }
                },
                plugins: {
                    legend: { display: false },
                    annotation: { annotations },
                    tooltip: {
                        backgroundColor: 'rgba(15, 23, 42, 0.96)',
                        titleColor: '#f8fafc',
                        bodyColor: '#cbd5e1',
                        borderColor: 'rgba(56, 189, 248, 0.35)',
                        borderWidth: 1,
                        padding: 10,
                        bodyFont: { family: 'JetBrains Mono', size: 12 },
                        callbacks: {
                            label: function (context) {
                                const label = context.dataset.label || '';
                                if (context.parsed.y !== null) {
                                    if (isIndex) {
                                        return `${label}: ${context.parsed.y.toLocaleString('id-ID', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} Pts`;
                                    }
                                    return `${label}: Rp ${Math.round(context.parsed.y).toLocaleString('id-ID')}`;
                                }
                                return null;
                            }
                        }
                    }
                }
            }
        });
    }

    function updateMilestonesAndPlanByMode(data, mode) {
        if (!data) return;
        const isIndex = (data.kode === 'IHSG' || data.symbol === '^JKSE');
        const closeLast = Number(data.live_close || data.multi_data?.Close_Terakhir || 1000);
        const milestonesRow = document.getElementById('milestonesRow');
        if (!milestonesRow) return;
        milestonesRow.innerHTML = '';

        const fmtVal = (v) => isIndex
            ? Number(v).toLocaleString('id-ID', { minimumFractionDigits: 2 }) + ' Pts'
            : formatRupiah(v);

        let items = [];
        let planTitle = 'Bulanan (31H)';
        let tp = Number(data.multi_data?.Target_Price || closeLast * 1.08);
        let sl = Number(data.multi_data?.Stop_Loss || closeLast * 0.95);
        let rrr = Number(data.multi_data?.RRR || 1.6);

        if (mode === 'daily') {
            planTitle = 'Scalping Harian (5m)';
            const s = data.scalp_data || {};
            const hDaily = data.worth_buying?.horizons?.daily || {};
            tp = Number(hDaily.tp || s.TP_Scalp || closeLast * 1.015);
            sl = Number(hDaily.sl || s.SL_Scalp || closeLast * 0.99);
            rrr = Number(hDaily.rrr || s.RRR_Scalp || 1.5);
            items = [
                { label: '+5 Menit', val: s['+5m'] || closeLast },
                { label: '+15 Menit', val: s['+15m'] || closeLast },
                { label: '+30 Menit', val: s['+30m'] || closeLast },
                { label: '+60 Menit', val: s['+60m'] || closeLast },
                { label: 'Target TP', val: tp },
                { label: 'Batas SL', val: sl }
            ];
        } else if (mode === 'weekly') {
            planTitle = 'Swing Mingguan (7H)';
            const hWeekly = data.worth_buying?.horizons?.weekly || {};
            const traj = data.forecast_weekly || (data.forecast_trajectory || []).slice(0, 7);
            tp = Number(hWeekly.tp || data.multi_data?.['H+7'] || closeLast * 1.03);
            sl = Number(hWeekly.sl || closeLast * 0.97);
            rrr = Number(hWeekly.rrr || 1.6);
            const pickDay = (idx, fallback) => traj[idx]?.projected_price || fallback;
            items = [
                { label: 'Hari ke-1', val: data.multi_data?.['H+1'] || pickDay(0, closeLast) },
                { label: 'Hari ke-2', val: pickDay(1, closeLast) },
                { label: 'Hari ke-3', val: pickDay(2, closeLast) },
                { label: 'Hari ke-5', val: pickDay(4, tp) },
                { label: 'Hari ke-7', val: data.multi_data?.['H+7'] || tp },
                { label: 'Batas SL', val: sl }
            ];
        } else {
            planTitle = 'Position Bulanan (31H)';
            const hMonthly = data.worth_buying?.horizons?.monthly || {};
            tp = Number(hMonthly.tp || data.multi_data?.Target_Price || closeLast * 1.08);
            sl = Number(hMonthly.sl || data.multi_data?.Stop_Loss || closeLast * 0.95);
            rrr = Number(hMonthly.rrr || data.multi_data?.RRR || 1.6);
            [1, 7, 14, 21, 30, 31].forEach(d => {
                const dayVal = data.multi_data ? data.multi_data[`H+${d}`] : null;
                if (dayVal) items.push({ label: `Hari ke-${d}`, val: dayVal });
            });
        }

        items.forEach(m => {
            const deltaPct = closeLast > 0 ? ((Number(m.val) - closeLast) / closeLast) * 100 : 0;
            const div = document.createElement('div');
            div.className = 'milestone-item';
            div.innerHTML = `
                <div class="ms-target">${m.label}</div>
                <div class="ms-price">${fmtVal(m.val)}</div>
                <div class="ms-delta ${deltaPct >= 0 ? 'text-green' : 'text-red'}">
                    ${deltaPct >= 0 ? '+' : ''}${deltaPct.toFixed(2)}%
                </div>
            `;
            milestonesRow.appendChild(div);
        });

        // Update Measured Trading Plan Card
        const tpGainPct = closeLast > 0 ? (((tp - closeLast) / closeLast) * 100).toFixed(2) : "0.00";
        const slLossPct = closeLast > 0 ? (((sl - closeLast) / closeLast) * 100).toFixed(2) : "-3.00";
        const netGainTp = isIndex ? Number(tpGainPct) : calcNetPctClient(closeLast, tp);

        const horizonLbl = document.getElementById('planHorizonLabel');
        if (horizonLbl) horizonLbl.innerText = planTitle;

        const netBadge = document.getElementById('planNetBadge');
        if (netBadge) {
            netBadge.innerText = `Net TP: ${netGainTp >= 0 ? '+' : ''}${netGainTp.toFixed(2)}%`;
            netBadge.style.color = netGainTp > 0 ? 'var(--accent-green)' : 'var(--accent-red)';
        }

        document.getElementById('planEntry').innerText = fmtVal(closeLast);
        document.getElementById('planTP').innerText = `${fmtVal(tp)} (+${tpGainPct}%)`;
        document.getElementById('planSL').innerText = `${fmtVal(sl)} (${slLossPct}%)`;
        document.getElementById('planRRR').innerText = `${Number(rrr).toFixed(2)} : 1.0`;

        // Sync Calculator inputs cleanly
        document.getElementById('calcEntryPrice').value = Math.round(closeLast);
        document.getElementById('calcStopLoss').value = Math.round(sl);
        document.getElementById('calcTargetPrice').value = Math.round(tp);
        calculatePositionSize();
    }

    // Chart mode tabs
    document.querySelectorAll('.chart-mode-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            document.querySelectorAll('.chart-mode-btn').forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
            currentChartMode = btn.getAttribute('data-mode') || 'monthly';
            if (currentStockPayload) {
                renderStockChartByMode(currentStockPayload, currentChartMode);
                updateMilestonesAndPlanByMode(currentStockPayload, currentChartMode);
            }
        });
    });

    // -------------------------------------------------------------------------
    // 3. OVERVIEW, MARKET STATUS & IHSG SUMMARY
    // -------------------------------------------------------------------------
    async function loadOverview() {
        try {
            const res = await fetch('/api/overview');
            const data = await res.json();

            document.getElementById('kpiTotal').innerText = `${data.total_emiten} Saham`;

            try {
                const statusRes = await fetch('/api/status');
                const statusData = await statusRes.json();
                const statusEl = document.querySelector('.live-status');
                if (statusEl && statusData.market) {
                    const m = statusData.market;
                    const lastEod = statusData.last_updated_wib ? statusData.last_updated_wib.split(',')[0] : '-';

                    if (m.state === 'OPEN') {
                        statusEl.className = 'live-status status-open';
                        statusEl.innerHTML = `<span class="pulse-dot"></span> <strong>Pasar Buka</strong> • Live BEI`;
                        statusEl.title = `Sesi Perdagangan BEI Aktif (09:00 - 16:00 WIB)\n• Sinkronisasi harga live setiap 30 detik\n• Jam server: ${m.currentTimeWib}`;
                    } else if (m.state === 'PRE_OPEN') {
                        statusEl.className = 'live-status status-preopen';
                        statusEl.innerHTML = `<span class="amber-dot"></span> <strong>Pra-Buka</strong> • Buka 09:00`;
                        statusEl.title = `Sesi Pra-Pembukaan BEI Aktif\n• Perdagangan reguler dimulai pukul 09:00 WIB`;
                    } else if (m.state === 'WEEKEND') {
                        statusEl.className = 'live-status status-closed';
                        statusEl.innerHTML = `<span class="gray-dot"></span> <strong>Libur Akhir Pekan</strong>`;
                        statusEl.title = `Bursa BEI libur akhir pekan\n• Buka kembali Senin 09:00 WIB\n• Penutupan terakhir: ${lastEod}`;
                    } else {
                        statusEl.className = 'live-status status-closed';
                        statusEl.innerHTML = `<span class="blue-dot"></span> <strong>Pasar Tutup</strong> • Buka 09:00 WIB`;
                        statusEl.title = `Bursa BEI tutup (Jam aktif 09:00 - 16:00 WIB)\n• Data penutupan terakhir: ${lastEod}`;
                    }
                }
            } catch (e) {}

            if (data.top_swing && data.top_swing.kode) {
                document.getElementById('kpiTopSwing').innerText = `${data.top_swing.kode} (+${data.top_swing.potensi.toFixed(1)}%)`;
                document.getElementById('kpiTopSwingSub').innerText = `${data.top_swing.sektor} • TP ${formatRupiah(data.top_swing.target)}`;
            }

            if (data.top_scalp && data.top_scalp.kode) {
                document.getElementById('kpiTopScalp').innerText = `${data.top_scalp.kode} (Net +${data.top_scalp.net_gain.toFixed(1)}%)`;
                document.getElementById('kpiTopScalpSub').innerText = `${data.top_scalp.sektor} • TP ${formatRupiah(data.top_scalp.tp)}`;
            }

            const sectorGrid = document.getElementById('sectorCardsGrid');
            sectorGrid.innerHTML = '';

            let highestReturn = -999;
            let strongestSec = '-';

            data.sector_summary.forEach(sec => {
                if (sec.avg_return_h31 > highestReturn) {
                    highestReturn = sec.avg_return_h31;
                    strongestSec = sec.sektor;
                }

                const card = document.createElement('div');
                card.className = 'sector-card card';
                card.style.cursor = 'pointer';
                card.title = `Klik untuk menyaring daftar saham sektor ${sec.sektor}`;
                card.innerHTML = `
                    <div class="sector-card-top">
                        <span class="sector-card-name">${sec.sektor}</span>
                        <span class="sector-card-count">${sec.total_emiten} Emiten</span>
                    </div>
                    <div class="sector-metric-row">
                        <span>Rata2 Potensi H+31:</span>
                        <span class="sector-metric-val ${sec.avg_return_h31 >= 0 ? 'text-green' : 'text-red'}">
                            ${sec.avg_return_h31 >= 0 ? '+' : ''}${sec.avg_return_h31}%
                        </span>
                    </div>
                    <div class="sector-metric-row">
                        <span>Rata2 Potensi H+7:</span>
                        <span class="sector-metric-val">${sec.avg_return_h7 >= 0 ? '+' : ''}${sec.avg_return_h7}%</span>
                    </div>
                    <div class="sector-metric-row">
                        <span>Rata-rata MAPE Error:</span>
                        <span class="sector-metric-val">${sec.avg_mape}%</span>
                    </div>
                    <div class="sector-metric-row">
                        <span>Sinyal Beli (Strong/Buy):</span>
                        <span class="sector-metric-val text-cyan">${sec.strong_buys + sec.buys} Saham</span>
                    </div>
                `;

                card.addEventListener('click', () => {
                    const multiFilter = document.getElementById('filterSectorMulti');
                    if (multiFilter) {
                        multiFilter.value = sec.sektor;
                        loadMultiHariTable();
                        scrollToElement(document.getElementById('multihari'));
                    }
                });

                sectorGrid.appendChild(card);
            });

            document.getElementById('kpiStrongSector').innerText = strongestSec;
            document.getElementById('kpiStrongSectorSub').innerText = `Rata2 Return +${highestReturn.toFixed(1)}%`;

            loadIhsgOverview();
        } catch (e) {
            console.error("Failed to load overview:", e);
        }
    }

    async function loadIhsgOverview() {
        try {
            const res = await fetch('/api/ihsg');
            const data = await res.json();
            if (data.status !== 'success') return;

            const priceEl = document.getElementById('ihsgLivePrice');
            const pillEl = document.getElementById('ihsgChangePill');
            const rangeEl = document.getElementById('ihsgDayRange');
            const sentEl = document.getElementById('ihsgSentiment');
            const asOfEl = document.getElementById('ihsgAsOf');

            if (priceEl) {
                priceEl.innerText = Number(data.price).toLocaleString('id-ID', {
                    minimumFractionDigits: 2,
                    maximumFractionDigits: 2
                });
            }

            if (pillEl) {
                const sign = data.change >= 0 ? '+' : '';
                pillEl.innerText = `${sign}${Number(data.change).toLocaleString('id-ID', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} (${sign}${data.pct_change.toFixed(2)}%)`;
                pillEl.className = `ihsg-change-pill ${data.change >= 0 ? 'positive' : 'negative'}`;
            }

            if (rangeEl) {
                rangeEl.innerText = `${Number(data.day_low).toLocaleString('id-ID', { minimumFractionDigits: 2 })} - ${Number(data.day_high).toLocaleString('id-ID', { minimumFractionDigits: 2 })}`;
            }

            if (sentEl) sentEl.innerText = data.signal || 'Konsolidasi Sehat';
            if (asOfEl) asOfEl.innerText = data.as_of;
        } catch (e) {
            console.warn("Failed to load IHSG summary:", e);
        }
    }

    // -------------------------------------------------------------------------
    // 4. REAL-TIME WORTH-BUYING RADAR (DAILY / WEEKLY / MONTHLY)
    // -------------------------------------------------------------------------
    function renderRadarCards() {
        const grid = document.getElementById('radarCardsGrid');
        if (!grid) return;

        const onlyWorthy = document.getElementById('radarOnlyBuyWorthy')?.checked || false;
        let list = [...cachedRadarData];

        // Sort dynamically by active horizon net gain + confluence
        list.sort((a, b) => {
            const aHor = a[radarHorizonMode] || a.daily;
            const bHor = b[radarHorizonMode] || b.daily;
            const scoreA = a.confluence_score + (aHor.net_gain_pct || 0) * 3;
            const scoreB = b.confluence_score + (bHor.net_gain_pct || 0) * 3;
            return scoreB - scoreA;
        });

        if (onlyWorthy) {
            list = list.filter(item => item.verdict_code === 'BUY_WORTHY' || item[radarHorizonMode]?.suitable);
        }

        const countBadge = document.getElementById('radarBuyCountBadge');
        const worthyTotal = cachedRadarData.filter(x => x.verdict_code === 'BUY_WORTHY').length;
        if (countBadge) {
            countBadge.innerText = `${worthyTotal} dari ${cachedRadarData.length} saham Layak Beli`;
        }

        if (!list.length) {
            grid.innerHTML = `<div class="card radar-skeleton-card"><span class="news-loading-skeleton">Belum ada emiten yang memenuhi filter ketat "LAYAK BELI" saat ini. Matikan filter untuk melihat semua emiten yang sedang dipantau.</span></div>`;
            return;
        }

        grid.innerHTML = list.slice(0, 12).map(item => {
            const h = item[radarHorizonMode] || item.daily;
            const vClass = item.verdict_code === 'BUY_WORTHY' ? 'worthy' : (item.verdict_code === 'AVOID' ? 'avoid' : 'watch');
            const pctSign = item.pct_change_today >= 0 ? '+' : '';
            const netSign = h.net_gain_pct >= 0 ? '+' : '';
            const rsiVal = radarHorizonMode === 'daily' ? item.rsi_5m : item.rsi_14;

            return `
                <div class="radar-card card ${vClass === 'worthy' ? 'worthy' : ''}">
                    <div class="radar-card-top">
                        <div class="radar-ticker-wrap">
                            <div class="radar-ticker-line">
                                <span class="radar-ticker">${escapeHtml(item.kode)}</span>
                                <span class="radar-sector">${escapeHtml(item.sektor)}</span>
                            </div>
                            <div class="radar-price-line">
                                <span class="radar-price">${formatRupiah(item.live_close)}</span>
                                <span class="radar-pct ${item.pct_change_today >= 0 ? 'text-green' : 'text-red'}">${pctSign}${Number(item.pct_change_today).toFixed(2)}%</span>
                            </div>
                        </div>
                        <span class="radar-verdict-pill ${vClass}">${escapeHtml(item.verdict)}</span>
                    </div>

                    <div class="radar-metrics-strip">
                        <div class="radar-metric">
                            <span>${radarHorizonMode === 'daily' ? 'RSI 5m' : 'RSI 14'}</span>
                            <strong class="${rsiVal > 70 ? 'text-red' : (rsiVal < 60 ? 'text-green' : 'text-gold')}">${Number(rsiVal).toFixed(1)}</strong>
                        </div>
                        <div class="radar-metric">
                            <span>Volume</span>
                            <strong class="${item.volume_surge ? 'text-cyan' : ''}">${Number(item.vol_ratio).toFixed(2)}x</strong>
                        </div>
                        <div class="radar-metric">
                            <span>Net TP</span>
                            <strong class="${h.net_gain_pct >= 0.8 ? 'text-green' : 'text-gold'}">${netSign}${Number(h.net_gain_pct).toFixed(2)}%</strong>
                        </div>
                    </div>

                    <div class="radar-levels-grid">
                        <div class="radar-level-item">
                            <span class="radar-level-lbl">Entry:</span>
                            <span class="radar-level-val">${formatRupiah(h.entry)}</span>
                        </div>
                        <div class="radar-level-item">
                            <span class="radar-level-lbl">TP:</span>
                            <span class="radar-level-val text-green">${formatRupiah(h.tp)}</span>
                        </div>
                        <div class="radar-level-item">
                            <span class="radar-level-lbl">SL:</span>
                            <span class="radar-level-val text-red">${formatRupiah(h.sl)}</span>
                        </div>
                        <div class="radar-level-item">
                            <span class="radar-level-lbl">RRR:</span>
                            <span class="radar-level-val text-gold">1 : ${Number(h.rrr).toFixed(2)}</span>
                        </div>
                    </div>

                    <div class="radar-card-footer">
                        <span class="radar-score-txt">Skor: <strong>${item.confluence_score}</strong>/100</span>
                        <button type="button" class="radar-btn-analyze" data-ticker="${escapeHtml(item.kode)}">Analisa &amp; Hitung Lot</button>
                    </div>
                </div>
            `;
        }).join('');

        grid.querySelectorAll('.radar-btn-analyze').forEach(btn => {
            btn.addEventListener('click', () => {
                const t = btn.getAttribute('data-ticker');
                const selector = document.getElementById('stockSelector');
                const searchInput = document.getElementById('inspectorSearch');
                if (selector) selector.value = t;
                if (searchInput) searchInput.value = t;

                // Match chart horizon to active radar horizon
                currentChartMode = radarHorizonMode;
                document.querySelectorAll('.chart-mode-btn').forEach(b => {
                    b.classList.toggle('active', b.getAttribute('data-mode') === currentChartMode);
                });

                loadStockDetail(t);
                scrollToElement(document.getElementById('inspector'));
            });
        });
    }

    async function loadScalpingRadar(forceRefresh = false) {
        try {
            const url = forceRefresh ? '/api/radar/scalping?refresh=true' : '/api/radar/scalping';
            const res = await fetch(url);
            const json = await res.json();
            if (json.status === 'success' && Array.isArray(json.items)) {
                cachedRadarData = json.items;
                renderRadarCards();
            }
        } catch (e) {
            console.warn('Radar scan notice:', e.message);
        }
    }

    document.querySelectorAll('.radar-tab').forEach(tab => {
        tab.addEventListener('click', () => {
            document.querySelectorAll('.radar-tab').forEach(t => t.classList.remove('active'));
            tab.classList.add('active');
            radarHorizonMode = tab.getAttribute('data-horizon') || 'daily';
            renderRadarCards();
        });
    });

    document.getElementById('radarOnlyBuyWorthy')?.addEventListener('change', renderRadarCards);

    const btnRefreshRadar = document.getElementById('btnRefreshRadar');
    if (btnRefreshRadar) {
        btnRefreshRadar.addEventListener('click', async () => {
            btnRefreshRadar.disabled = true;
            btnRefreshRadar.innerHTML = '<span class="pulse-dot"></span> Memindai...';
            await loadScalpingRadar(true);
            btnRefreshRadar.disabled = false;
            btnRefreshRadar.innerHTML = '<svg class="ui-icon" viewBox="0 0 24 24"><path d="M23 4v6h-6"></path><path d="M1 20v-6h6"></path><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"></path></svg> Pindai Ulang';
        });
    }

    // -------------------------------------------------------------------------
    // 5. STOCK SELECTOR & DEEP WORTH-BUYING INSPECTION
    // -------------------------------------------------------------------------
    async function populateStockSelector() {
        try {
            const res = await fetch('/api/stocks');
            const data = await res.json();
            const selector = document.getElementById('stockSelector');
            selector.innerHTML = '';

            const indexGroup = document.createElement('optgroup');
            indexGroup.label = 'Indeks Komposit BEI';
            const ihsgOpt = document.createElement('option');
            ihsgOpt.value = 'IHSG';
            ihsgOpt.text = 'IHSG — Indeks Harga Saham Gabungan (^JKSE)';
            indexGroup.appendChild(ihsgOpt);
            selector.appendChild(indexGroup);

            const grouped = {};
            data.stocks.forEach(s => {
                if (!grouped[s.sektor]) grouped[s.sektor] = [];
                grouped[s.sektor].push(s.kode);
            });

            for (const [sektor, tickers] of Object.entries(grouped)) {
                const optGroup = document.createElement('optgroup');
                optGroup.label = `${sektor} (${tickers.length} Saham)`;
                tickers.forEach(t => {
                    const opt = document.createElement('option');
                    opt.value = t;
                    opt.text = `${t} - ${sektor}`;
                    optGroup.appendChild(opt);
                });
                selector.appendChild(optGroup);
            }

            document.querySelectorAll('.ticker-chip').forEach(chip => {
                chip.addEventListener('click', () => {
                    const t = chip.getAttribute('data-ticker');
                    if (selector) selector.value = t;
                    const searchInput = document.getElementById('inspectorSearch');
                    if (searchInput) searchInput.value = t;
                    loadStockDetail(t);
                });
            });

            const btnOpenIhsg = document.getElementById('btnOpenIhsgChart');
            if (btnOpenIhsg) {
                btnOpenIhsg.addEventListener('click', () => {
                    if (selector) selector.value = 'IHSG';
                    const searchInput = document.getElementById('inspectorSearch');
                    if (searchInput) searchInput.value = 'IHSG';
                    loadStockDetail('IHSG');
                    scrollToElement(document.getElementById('inspector'));
                });
            }

            const inspectorSearch = document.getElementById('inspectorSearch');
            if (inspectorSearch) {
                const handleSearch = () => {
                    const q = inspectorSearch.value.trim().toUpperCase();
                    if (!q) return;
                    const allOptions = Array.from(selector.options);
                    const match = allOptions.find(opt => opt.value === q) ||
                        allOptions.find(opt => opt.value.startsWith(q));
                    if (match) {
                        selector.value = match.value;
                        loadStockDetail(match.value);
                    }
                };
                inspectorSearch.addEventListener('input', debounce(handleSearch, 250));
                inspectorSearch.addEventListener('keydown', (e) => {
                    if (e.key === 'Enter') handleSearch();
                });
            }

            selector.value = "BBCA";
            if (inspectorSearch) inspectorSearch.value = "BBCA";
            loadStockDetail("BBCA");

            selector.addEventListener('change', (e) => {
                if (inspectorSearch) inspectorSearch.value = e.target.value;
                loadStockDetail(e.target.value);
            });
        } catch (e) {
            console.error("Failed to load stock list:", e);
        }
    }

    function updateWorthBuyingUI(data) {
        const wb = data.worth_buying;
        const cScore = data.confluence_score || wb?.score || 55;

        const scoreEl = document.getElementById('confluenceScore');
        const circleNumEl = document.getElementById('confluenceCircleNum');
        if (scoreEl) scoreEl.innerText = cScore;
        if (circleNumEl) circleNumEl.innerText = cScore;

        const meterCircle = document.querySelector('.confluence-meter-circle');
        if (meterCircle) {
            const color = cScore >= 70 ? '#10b981' : (cScore < 48 ? '#f43f5e' : '#f59e0b');
            meterCircle.style.background = `conic-gradient(${color} ${cScore}%, rgba(255,255,255,0.08) 0)`;
        }

        const badge = document.getElementById('wbVerdictBadge');
        const summary = document.getElementById('wbSummary');
        const checklist = document.getElementById('wbChecklist');

        if (wb && badge) {
            badge.innerText = wb.verdict;
            badge.className = 'wb-verdict-badge ' + (
                wb.verdict_code === 'BUY_WORTHY' ? 'worthy' : (wb.verdict_code === 'AVOID' ? 'avoid' : 'watch')
            );
        }
        if (wb && summary) {
            summary.innerText = wb.summary;
        }

        // Beginner RSI Gauge
        const rsiVal = Number(data.indicators?.rsi_14 ?? 50);
        const clampedRsi = Math.max(2, Math.min(98, rsiVal));
        const rsiGuide = wb?.rsi_guide || {
            value: rsiVal,
            label: rsiVal < 30 ? 'Oversold (Murah)' : (rsiVal > 70 ? 'Overbought (Jenuh Beli)' : 'Zona Aman'),
            action_hint: ''
        };
        const rsiGaugeVal = document.getElementById('rsiGaugeVal');
        const rsiNeedle = document.getElementById('rsiNeedle');
        const rsiHint = document.getElementById('rsiBeginnerHint');
        if (rsiGaugeVal) rsiGaugeVal.innerText = `${rsiVal.toFixed(1)} — ${rsiGuide.label}`;
        if (rsiNeedle) rsiNeedle.style.left = `${clampedRsi}%`;
        if (rsiHint) rsiHint.innerText = rsiGuide.action_hint || '';

        // 5-Point Checklist
        if (checklist && wb?.checks) {
            checklist.innerHTML = wb.checks.map(chk => `
                <div class="wb-check-item">
                    <span class="wb-check-dot ${chk.status}"></span>
                    <div class="wb-check-content">
                        <strong>${escapeHtml(chk.label)}</strong>
                        <span>${escapeHtml(chk.detail)}</span>
                    </div>
                </div>
            `).join('');
        }

        // Compact Indicators
        if (data.indicators) {
            const rsi5mTxt = data.indicators.rsi_5m ? ` / 5m: ${Number(data.indicators.rsi_5m).toFixed(1)}` : '';
            document.getElementById('valRsi').innerText = `${Number(data.indicators.rsi_14 ?? 50).toFixed(1)}${rsi5mTxt}`;
            document.getElementById('valMacd').innerText = data.indicators.macd_status || 'Neutral';
            document.getElementById('valEma').innerText = data.indicators.vwap_status || data.indicators.trend_ema || 'Consolidating';
            document.getElementById('valVol').innerText = data.indicators.volume_surge
                ? `Surge (${data.indicators.vol_ratio || 1.3}x Avg)`
                : `Normal (${data.indicators.vol_ratio || 1.0}x Avg)`;
        }
    }

    async function loadStockDetail(ticker, forceRefresh = false) {
        if (!ticker) return;
        const isIndex = (ticker === 'IHSG' || ticker === '^JKSE');

        document.querySelectorAll('.ticker-chip').forEach(chip => {
            chip.classList.toggle('active', chip.getAttribute('data-ticker') === ticker);
        });

        const inspectorSearch = document.getElementById('inspectorSearch');
        if (inspectorSearch && document.activeElement !== inspectorSearch) {
            inspectorSearch.value = ticker;
        }

        try {
            const url = forceRefresh ? `/api/stock/${ticker}?refresh=true` : `/api/stock/${ticker}`;
            const res = await fetch(url);
            const data = await res.json();

            if (data.error) {
                console.warn(`Stock ${ticker} notice:`, data.error);
                return;
            }

            currentStockPayload = data;

            document.getElementById('chartTicker').innerText = isIndex ? 'IHSG (^JKSE)' : (data.kode || ticker);
            document.getElementById('chartSector').innerText = isIndex ? 'Indeks Komposit BEI' : (data.sektor || 'Emiten BEI');

            const closeLast = Number(data.live_close || data.multi_data?.Close_Terakhir || 1000);
            document.getElementById('chartPrice').innerText = isIndex
                ? `${closeLast.toLocaleString('id-ID', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} Pts`
                : formatRupiah(closeLast);

            const pctToday = Number(data.pct_change_today || 0);
            const dayChangeEl = document.getElementById('chartDayChange');
            if (dayChangeEl) {
                const sign = pctToday > 0 ? '+' : '';
                dayChangeEl.innerText = `${sign}${pctToday.toFixed(2)}%`;
                dayChangeEl.className = `chart-day-change ${pctToday >= 0 ? 'text-green' : 'text-red'}`;
            }

            const vwapReadout = document.getElementById('chartVwapReadout');
            if (vwapReadout) {
                const vwapVal = data.vwap ? (isIndex ? data.vwap : formatRupiah(data.vwap)) : '-';
                const supVal = data.support_20 ? (isIndex ? data.support_20 : formatRupiah(data.support_20)) : '-';
                const resVal = data.resistance_20 ? (isIndex ? data.resistance_20 : formatRupiah(data.resistance_20)) : '-';
                vwapReadout.innerText = `VWAP: ${vwapVal} • S/R: ${supVal} / ${resVal}`;
            }

            const signal = (data.multi_data && data.multi_data.Sinyal_Swing) ? data.multi_data.Sinyal_Swing : "HOLD";
            const signalBadge = document.getElementById('chartSignal');
            signalBadge.innerText = signal;
            signalBadge.className = 'chart-badge';
            if (signal.includes('BULLISH') || signal === 'STRONG BUY') signalBadge.classList.add('badge-strong-buy');
            else if (signal.includes('BUY')) signalBadge.classList.add('badge-buy');
            else if (String(signal).includes('SELL') || signal.includes('WASPADA')) signalBadge.classList.add('badge-sell');
            else signalBadge.classList.add('badge-hold');

            updateWorthBuyingUI(data);
            updateMilestonesAndPlanByMode(data, currentChartMode);
            renderStockChartByMode(data, currentChartMode);
            loadTickerNews(ticker, forceRefresh);
        } catch (e) {
            console.error(`Failed to load details for ${ticker}:`, e);
        }
    }

    document.getElementById('btnApplyToCalculator')?.addEventListener('click', () => {
        scrollToElement(document.getElementById('calculator'));
    });

    // Live On-Demand Refresh Button
    const btnLiveForecast = document.getElementById('btnLiveForecast');
    if (btnLiveForecast) {
        btnLiveForecast.addEventListener('click', async () => {
            const selector = document.getElementById('stockSelector');
            const ticker = selector.value || 'BBCA';
            if (!ticker) return;

            btnLiveForecast.disabled = true;
            btnLiveForecast.innerHTML = '<span class="pulse-dot"></span> Sinkronisasi Live Yahoo Finance...';

            try {
                await loadStockDetail(ticker, true);
                const liveBanner = document.getElementById('liveBanner');
                const bannerText = document.getElementById('liveBannerText');
                if (liveBanner && bannerText && currentStockPayload) {
                    liveBanner.classList.remove('hidden');
                    const p = currentStockPayload.live_close;
                    const priceFormatted = ticker === 'IHSG'
                        ? `${Number(p).toLocaleString('id-ID', { minimumFractionDigits: 2 })} Pts`
                        : formatRupiah(p);
                    bannerText.innerHTML = `<strong>Live Sync (${currentStockPayload.as_of || 'WIB'}):</strong> ${currentStockPayload.kode} di ${priceFormatted} (${currentStockPayload.pct_change_today >= 0 ? '+' : ''}${currentStockPayload.pct_change_today}%). Kelayakan: <strong>${currentStockPayload.worth_buying?.verdict || '-'}</strong>.`;
                }
                if (ticker === 'IHSG') loadIhsgOverview();
            } catch (e) {
                console.warn(`Gagal memperbarui data live: ${e.message}`);
            } finally {
                btnLiveForecast.disabled = false;
                btnLiveForecast.innerHTML = '<svg class="ui-icon" viewBox="0 0 24 24"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"></polygon></svg> Segarkan Harga Live & Indikator';
            }
        });
    }

    // -------------------------------------------------------------------------
    // 6. MONEY MANAGEMENT, NET PROFIT, OVERALL EARNINGS & JOURNAL
    // -------------------------------------------------------------------------
    let simHorizonTrades = 20;
    let simHorizonLabel = '1 Bulan (20x Scalp Harian)';
    let lastCalcSnapshot = {
        ticker: 'BBCA',
        lots: 4,
        entry: 10000,
        tp: 11200,
        sl: 9500,
        grossProfitRp: 480000,
        netProfitRp: 462800,
        totalFeesTP: 17200,
        grossLossRp: 200000,
        netLossRp: 215500,
        totalFeesSL: 15500
    };

    document.querySelectorAll('.btn-preset').forEach(btn => {
        btn.addEventListener('click', () => {
            document.querySelectorAll('.btn-preset').forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
            const risk = parseFloat(btn.getAttribute('data-risk')) || 2.0;
            const riskInput = document.getElementById('calcRiskPct');
            if (riskInput) {
                riskInput.value = risk;
                calculatePositionSize();
            }
        });
    });

    document.getElementById('calcIncludeFees')?.addEventListener('change', calculatePositionSize);

    function updateOverallEarningsSimulation() {
        const capital = parseFloat(document.getElementById('calcCapital')?.value) || 0;
        const winRatePct = parseFloat(document.getElementById('simWinRate')?.value) || 60;
        const wins = Math.round(simHorizonTrades * (winRatePct / 100));
        const losses = simHorizonTrades - wins;

        const labelEl = document.getElementById('simWinRateLabel');
        if (labelEl) {
            labelEl.innerText = `${winRatePct}% (${wins} Menang • ${losses} Cut Loss)`;
        }

        const totalGrossPnl = (wins * lastCalcSnapshot.grossProfitRp) - (losses * lastCalcSnapshot.grossLossRp);
        const totalFees = (wins * lastCalcSnapshot.totalFeesTP) + (losses * lastCalcSnapshot.totalFeesSL);
        const overallNetEarnings = (wins * lastCalcSnapshot.netProfitRp) - (losses * lastCalcSnapshot.netLossRp);
        const roiPct = capital > 0 ? (overallNetEarnings / capital) * 100 : 0;
        const endingBalance = Math.max(0, capital + overallNetEarnings);

        const grossEl = document.getElementById('simGrossPnl');
        if (grossEl) {
            grossEl.innerText = formatSignedRupiah(totalGrossPnl);
            grossEl.className = `earn-val ${totalGrossPnl >= 0 ? 'text-green' : 'text-red'}`;
        }

        const feeEl = document.getElementById('simTotalFees');
        if (feeEl) feeEl.innerText = `-${formatRupiah(totalFees)}`;

        const netEl = document.getElementById('simOverallEarnings');
        if (netEl) {
            netEl.innerText = formatSignedRupiah(overallNetEarnings);
            netEl.className = `earn-val ${overallNetEarnings >= 0 ? 'text-green' : 'text-red'}`;
        }

        const roiEl = document.getElementById('simOverallRoi');
        if (roiEl) roiEl.innerText = `Pertumbuhan modal: ${roiPct >= 0 ? '+' : ''}${roiPct.toFixed(2)}%`;

        const balEl = document.getElementById('simEndingBalance');
        if (balEl) balEl.innerText = formatRupiah(endingBalance);

        const sumEl = document.getElementById('simHorizonSummary');
        if (sumEl) sumEl.innerText = `Periode: ${simHorizonLabel}`;
    }

    document.querySelectorAll('.earn-tab').forEach(tab => {
        tab.addEventListener('click', () => {
            document.querySelectorAll('.earn-tab').forEach(t => t.classList.remove('active'));
            tab.classList.add('active');
            simHorizonTrades = parseInt(tab.getAttribute('data-trades'), 10) || 20;
            simHorizonLabel = tab.getAttribute('data-label') || '1 Bulan';
            updateOverallEarningsSimulation();
        });
    });

    document.getElementById('simWinRate')?.addEventListener('input', updateOverallEarningsSimulation);

    function calculatePositionSize() {
        const capital = parseFloat(document.getElementById('calcCapital').value) || 0;
        const riskPct = parseFloat(document.getElementById('calcRiskPct').value) || 0;
        const entry = parseFloat(document.getElementById('calcEntryPrice').value) || 0;
        const sl = parseFloat(document.getElementById('calcStopLoss').value) || 0;
        const tp = parseFloat(document.getElementById('calcTargetPrice').value) || 0;
        const includeFees = document.getElementById('calcIncludeFees')?.checked ?? true;

        const BUY_FEE_RATE = includeFees ? 0.0015 : 0.0000;
        const SELL_FEE_RATE = includeFees ? 0.0025 : 0.0000;

        const maxRiskBudget = capital * (riskPct / 100);
        const riskSummaryEl = document.getElementById('calcRiskSummary');
        if (riskSummaryEl) riskSummaryEl.innerText = `Batas rugi maksimal: ${formatRupiah(maxRiskBudget)}`;

        const slDelta = entry - sl;
        const slDeltaPct = entry > 0 ? ((sl - entry) / entry) * 100 : 0;
        const slHintEl = document.getElementById('calcSlPctHint');
        if (slHintEl) {
            slHintEl.innerText = entry > 0 ? `Jarak SL: ${slDeltaPct.toFixed(2)}% (-${formatRupiah(slDelta)})` : 'Jarak SL: -';
        }

        const tpDelta = tp - entry;
        const tpDeltaPct = entry > 0 ? ((tp - entry) / entry) * 100 : 0;
        const tpHintEl = document.getElementById('calcTpPctHint');
        if (tpHintEl) {
            tpHintEl.innerText = entry > 0 ? `Potensi TP: +${tpDeltaPct.toFixed(2)}% (+${formatRupiah(tpDelta)})` : 'Potensi TP: -';
        }

        if (capital <= 0 || entry <= 0 || sl >= entry) {
            document.getElementById('resLots').innerText = "0 Lot";
            document.getElementById('resShares').innerText = "0 Lembar";
            document.getElementById('resTotalBuy').innerText = "Total Beli: Rp 0";
            document.getElementById('resCapStatus').innerHTML = sl >= entry
                ? '<span class="res-pip red"></span> Stop Loss harus lebih rendah dari harga Entry'
                : '<span class="res-pip red"></span> Periksa input modal dan harga';
            document.getElementById('resCapStatus').className = "res-status text-red";
            document.getElementById('resMaxRisk').innerText = "Rp 0";
            document.getElementById('resRiskExplanation').innerText = "Belum ada posisi yang dihitung.";
            document.getElementById('resRiskPerShare').innerText = "Risiko: Rp 0 / lembar";
            document.getElementById('resProfit').innerText = "Rp 0";
            document.getElementById('resProfitPct').innerText = "Return Bersih: 0.0%";
            document.getElementById('resGrossTP').innerText = "Rp 0";
            document.getElementById('resFeeTP').innerText = "-Rp 0";
            document.getElementById('resEndingCapitalTP').innerText = formatRupiah(capital);
            document.getElementById('resLoss').innerText = "-Rp 0";
            document.getElementById('resLossPct').innerText = "Rugi Bersih: 0.0%";
            document.getElementById('resGrossSL').innerText = "Rp 0";
            document.getElementById('resFeeSL').innerText = "-Rp 0";
            document.getElementById('resEndingCapitalSL').innerText = formatRupiah(capital);
            document.getElementById('resRRR').innerText = "1 : 0.00";
            document.getElementById('resBEP').innerText = formatRupiah(entry);
            return;
        }

        const riskPerShare = entry - sl;
        const rawAllowedShares = Math.floor(maxRiskBudget / riskPerShare);
        const maxAffordableShares = Math.floor(capital / entry);
        const actualAllowedShares = Math.min(rawAllowedShares, maxAffordableShares);

        let lots = Math.floor(actualAllowedShares / 100);
        if (lots < 1) lots = 1;

        const actualShares = lots * 100;
        const totalBuyGross = actualShares * entry;
        const buyFee = totalBuyGross * BUY_FEE_RATE;
        const totalOutflow = totalBuyGross + buyFee;
        const capPct = (totalBuyGross / capital) * 100;

        const capStatusEl = document.getElementById('resCapStatus');
        if (totalOutflow > capital) {
            capStatusEl.innerHTML = `<span class="res-pip red"></span> Total beli (${formatRupiah(totalOutflow)}) melampaui kas modal`;
            capStatusEl.className = "res-status text-red";
        } else if (rawAllowedShares > maxAffordableShares) {
            capStatusEl.innerHTML = `<span class="res-pip gold"></span> Dibatasi kas tunai (${capPct.toFixed(1)}% modal) agar bebas margin`;
            capStatusEl.className = "res-status text-gold";
        } else {
            capStatusEl.innerHTML = `<span class="res-pip green"></span> Sesuai batas risiko &amp; kas (${capPct.toFixed(1)}% modal)`;
            capStatusEl.className = "res-status text-green";
        }

        // Scenario: Take Profit
        const grossTP = actualShares * tp;
        const grossProfitRp = grossTP - totalBuyGross;
        const sellFeeTP = grossTP * SELL_FEE_RATE;
        const totalFeesTP = buyFee + sellFeeTP;
        const netProfitRp = grossProfitRp - totalFeesTP;
        const netProfitPct = totalBuyGross > 0 ? (netProfitRp / totalBuyGross) * 100 : 0;
        const endingCapitalTP = capital + netProfitRp;

        // Scenario: Stop Loss
        const grossSL = actualShares * sl;
        const grossLossRp = totalBuyGross - grossSL;
        const sellFeeSL = grossSL * SELL_FEE_RATE;
        const totalFeesSL = buyFee + sellFeeSL;
        const netLossRp = grossLossRp + totalFeesSL;
        const netLossPctOfCapital = capital > 0 ? (netLossRp / capital) * 100 : 0;
        const endingCapitalSL = Math.max(0, capital - netLossRp);

        const rrr = netLossRp > 0 ? (netProfitRp / netLossRp).toFixed(2) : "0.00";
        const rrrBadge = document.getElementById('resRRRBadge');
        if (rrrBadge) {
            if (Number(rrr) >= 2.0) {
                rrrBadge.className = "stat-badge badge-strong-buy";
                rrrBadge.innerText = "Sangat Sehat (>= 1:2)";
            } else if (Number(rrr) >= 1.5) {
                rrrBadge.className = "stat-badge badge-buy";
                rrrBadge.innerText = "Cukup Layak (>= 1:1.5)";
            } else {
                rrrBadge.className = "stat-badge badge-hold";
                rrrBadge.innerText = "Margin Ketat (< 1:1.5)";
            }
        }

        const bep = entry * ((1 + BUY_FEE_RATE) / (1 - SELL_FEE_RATE));

        document.getElementById('resLots').innerText = `${lots} Lot`;
        document.getElementById('resShares').innerText = `${actualShares.toLocaleString('id-ID')} Lembar Saham`;
        document.getElementById('resTotalBuy').innerText = `Total Beli: ${formatRupiah(totalBuyGross)} (${capPct.toFixed(1)}% modal)`;

        document.getElementById('resMaxRisk').innerText = formatRupiah(netLossRp);
        document.getElementById('resRiskExplanation').innerText = `Jika kena SL di ${formatRupiah(sl)}, modal HANYA berkurang ${formatRupiah(netLossRp)} (${netLossPctOfCapital.toFixed(2)}%), bukan seluruh modal.`;
        document.getElementById('resRiskPerShare').innerText = `Risiko: ${formatRupiah(riskPerShare)} / lembar`;

        const resProfitEl = document.getElementById('resProfit');
        resProfitEl.innerText = formatSignedRupiah(netProfitRp);
        resProfitEl.className = `res-value ${netProfitRp >= 0 ? 'text-green' : 'text-red'}`;
        document.getElementById('resProfitPct').innerText = `Net Return: ${netProfitPct >= 0 ? '+' : ''}${netProfitPct.toFixed(2)}% (pasca fee)`;
        const grossProfitEl = document.getElementById('resGrossProfit');
        if (grossProfitEl) grossProfitEl.innerText = formatSignedRupiah(grossProfitRp);
        document.getElementById('resGrossTP').innerText = formatRupiah(grossTP);
        document.getElementById('resFeeTP').innerText = `-${formatRupiah(totalFeesTP)}`;
        document.getElementById('resEndingCapitalTP').innerText = formatRupiah(endingCapitalTP);

        document.getElementById('resLoss').innerText = `-${formatRupiah(netLossRp)}`;
        document.getElementById('resLossPct').innerText = `Rugi Bersih: -${netLossPctOfCapital.toFixed(2)}% modal (incl. fee)`;
        const grossLossEl = document.getElementById('resGrossLoss');
        if (grossLossEl) grossLossEl.innerText = `-${formatRupiah(grossLossRp)}`;
        document.getElementById('resGrossSL').innerText = formatRupiah(grossSL);
        document.getElementById('resFeeSL').innerText = `-${formatRupiah(totalFeesSL)}`;
        document.getElementById('resEndingCapitalSL').innerText = formatRupiah(endingCapitalSL);

        document.getElementById('resRRR').innerText = `1 : ${rrr}`;
        document.getElementById('resBEP').innerText = formatRupiah(Math.ceil(bep));

        lastCalcSnapshot = {
            ticker: document.getElementById('stockSelector')?.value || 'BBCA',
            lots,
            entry,
            tp,
            sl,
            grossProfitRp,
            netProfitRp,
            totalFeesTP,
            grossLossRp,
            netLossRp,
            totalFeesSL
        };
        updateOverallEarningsSimulation();
    }

    ['calcCapital', 'calcRiskPct', 'calcEntryPrice', 'calcStopLoss', 'calcTargetPrice'].forEach(id => {
        document.getElementById(id)?.addEventListener('input', calculatePositionSize);
    });

    // Trade Journal (localStorage persistence)
    const JOURNAL_STORAGE_KEY = 'idx_terminal_trade_journal_v1';
    function loadTradeJournal() {
        try {
            const raw = localStorage.getItem(JOURNAL_STORAGE_KEY);
            return raw ? JSON.parse(raw) : [];
        } catch (e) {
            return [];
        }
    }

    function saveTradeJournal(entries) {
        try {
            localStorage.setItem(JOURNAL_STORAGE_KEY, JSON.stringify(entries.slice(0, 50)));
        } catch (e) {}
    }

    function renderTradeJournal() {
        const entries = loadTradeJournal();
        const total = entries.length;
        const wins = entries.filter(e => e.type === 'WIN').length;
        const winRate = total > 0 ? ((wins / total) * 100).toFixed(0) : 0;
        const totalGross = entries.reduce((s, e) => s + Number(e.gross || 0), 0);
        const totalFee = entries.reduce((s, e) => s + Number(e.fee || 0), 0);
        const totalNet = entries.reduce((s, e) => s + Number(e.net || 0), 0);

        document.getElementById('jTotalTrades').innerText = total;
        document.getElementById('jWinRate').innerText = `${winRate}%`;
        const gEl = document.getElementById('jGrossPnl');
        gEl.innerText = formatSignedRupiah(totalGross);
        gEl.className = totalGross >= 0 ? 'text-green' : 'text-red';

        document.getElementById('jTotalFee').innerText = `-${formatRupiah(totalFee)}`;

        const nEl = document.getElementById('jNetEarnings');
        nEl.innerText = formatSignedRupiah(totalNet);
        nEl.className = totalNet >= 0 ? 'text-green' : 'text-red';

        const listEl = document.getElementById('journalTradeList');
        if (!listEl) return;

        if (total === 0) {
            listEl.innerHTML = '<div class="journal-empty">Belum ada catatan transaksi. Gunakan tombol "Catat Profit (TP)" atau "Catat Cut Loss (SL)" untuk simulasi jurnal harian.</div>';
            return;
        }

        listEl.innerHTML = entries.map((item, idx) => `
            <div class="journal-row">
                <span><strong>${escapeHtml(item.ticker)}</strong> • ${item.lots} Lot (${item.type})</span>
                <span>Gross: ${formatSignedRupiah(item.gross)} • Fee: -${formatRupiah(item.fee)}</span>
                <strong class="${item.net >= 0 ? 'text-green' : 'text-red'}">Net: ${formatSignedRupiah(item.net)}</strong>
                <button type="button" class="btn-sm-view" data-jidx="${idx}" title="Hapus baris">Hapus</button>
            </div>
        `).join('');

        listEl.querySelectorAll('[data-jidx]').forEach(btn => {
            btn.addEventListener('click', () => {
                const i = parseInt(btn.getAttribute('data-jidx'), 10);
                const cur = loadTradeJournal();
                cur.splice(i, 1);
                saveTradeJournal(cur);
                renderTradeJournal();
            });
        });
    }

    document.getElementById('btnLogWinTrade')?.addEventListener('click', () => {
        const entries = loadTradeJournal();
        entries.unshift({
            type: 'WIN',
            ticker: lastCalcSnapshot.ticker || 'BBCA',
            lots: lastCalcSnapshot.lots,
            gross: Math.round(lastCalcSnapshot.grossProfitRp),
            fee: Math.round(lastCalcSnapshot.totalFeesTP),
            net: Math.round(lastCalcSnapshot.netProfitRp),
            ts: new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })
        });
        saveTradeJournal(entries);
        renderTradeJournal();
    });

    document.getElementById('btnLogLossTrade')?.addEventListener('click', () => {
        const entries = loadTradeJournal();
        entries.unshift({
            type: 'SL',
            ticker: lastCalcSnapshot.ticker || 'BBCA',
            lots: lastCalcSnapshot.lots,
            gross: -Math.round(lastCalcSnapshot.grossLossRp),
            fee: Math.round(lastCalcSnapshot.totalFeesSL),
            net: -Math.round(lastCalcSnapshot.netLossRp),
            ts: new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })
        });
        saveTradeJournal(entries);
        renderTradeJournal();
    });

    document.getElementById('btnClearTradeLog')?.addEventListener('click', () => {
        saveTradeJournal([]);
        renderTradeJournal();
    });

    // -------------------------------------------------------------------------
    // 7. STEP-BY-STEP BEGINNER GUIDE TABS
    // -------------------------------------------------------------------------
    document.querySelectorAll('.guide-tab').forEach(tab => {
        tab.addEventListener('click', () => {
            const targetStep = tab.getAttribute('data-step');
            document.querySelectorAll('.guide-tab').forEach(t => t.classList.remove('active'));
            document.querySelectorAll('.guide-panel').forEach(p => p.classList.remove('active'));
            tab.classList.add('active');
            document.getElementById(`guide-${targetStep}`)?.classList.add('active');
        });
    });

    // -------------------------------------------------------------------------
    // 8. MULTI-HARI TABLE (167 STOCKS)
    // -------------------------------------------------------------------------
    let currentMultiData = [];
    let multiCurrentPage = 1;
    let multiPageSize = 25;

    function renderMultiTablePage() {
        const tbody = document.getElementById('tbodyMulti');
        tbody.innerHTML = '';

        const totalRecords = currentMultiData.length;
        document.getElementById('multiTotalCount').innerText = totalRecords;

        if (totalRecords === 0) {
            tbody.innerHTML = '<tr><td colspan="15" style="text-align:center; padding: 25px; color: #94a3b8;">Tidak ada data emiten yang cocok dengan filter pencarian.</td></tr>';
            document.getElementById('multiShowingCount').innerText = '0';
            document.getElementById('multiPageInfo').innerText = '0 / 0';
            ['btnMultiPrev', 'btnMultiNext', 'btnMultiFirst', 'btnMultiLast'].forEach(id => {
                document.getElementById(id).disabled = true;
            });
            return;
        }

        const effectiveSize = multiPageSize === 'ALL' ? totalRecords : parseInt(multiPageSize, 10);
        const totalPages = Math.ceil(totalRecords / effectiveSize);
        if (multiCurrentPage > totalPages) multiCurrentPage = totalPages;
        if (multiCurrentPage < 1) multiCurrentPage = 1;

        const startIdx = (multiCurrentPage - 1) * effectiveSize;
        const endIdx = Math.min(startIdx + effectiveSize, totalRecords);
        const pageRows = currentMultiData.slice(startIdx, endIdx);

        document.getElementById('multiShowingCount').innerText = `${startIdx + 1} - ${endIdx}`;
        document.getElementById('multiPageInfo').innerText = `${multiCurrentPage} / ${totalPages}`;

        document.getElementById('btnMultiFirst').disabled = multiCurrentPage <= 1;
        document.getElementById('btnMultiPrev').disabled = multiCurrentPage <= 1;
        document.getElementById('btnMultiNext').disabled = multiCurrentPage >= totalPages;
        document.getElementById('btnMultiLast').disabled = multiCurrentPage >= totalPages;

        pageRows.forEach(row => {
            const tr = document.createElement('tr');
            const p31 = row['Potensi_H+31(%)'] ?? 0;
            const sinyal = row.Sinyal_Swing || 'HOLD';
            const badgeClass = sinyal === 'STRONG BUY' ? 'badge-strong-buy' :
                sinyal === 'BUY' ? 'badge-buy' :
                    String(sinyal).includes('SELL') ? 'badge-sell' : 'badge-hold';
            const rrr = row.RRR !== undefined ? String(row.RRR).replace(' : 1.0', '') : '1.60';

            tr.innerHTML = `
                <td>${escapeHtml(row.Sektor || '-')}</td>
                <td><strong>${escapeHtml(row.Kode || '-')}</strong></td>
                <td>${formatRupiah(row.Close_Terakhir)}</td>
                <td>${formatRupiah(row['H+1'])}</td>
                <td>${formatRupiah(row['H+7'])}</td>
                <td>${formatRupiah(row['H+14'])}</td>
                <td>${formatRupiah(row['H+21'])}</td>
                <td>${formatRupiah(row['H+30'])}</td>
                <td>${formatRupiah(row['H+31'])}</td>
                <td class="${p31 >= 0 ? 'text-green' : 'text-red'}"><strong>${formatPercent(p31)}</strong></td>
                <td><span class="badge ${badgeClass}">${escapeHtml(sinyal)}</span></td>
                <td>${formatRupiah(row.Target_Price)}</td>
                <td>${formatRupiah(row.Stop_Loss)}</td>
                <td>${rrr} : 1.0</td>
                <td><button class="btn-sm-view" data-ticker="${escapeHtml(row.Kode)}">Analisis</button></td>
            `;
            tbody.appendChild(tr);
        });

        tbody.querySelectorAll('.btn-sm-view').forEach(btn => {
            btn.addEventListener('click', () => {
                const t = btn.getAttribute('data-ticker');
                document.getElementById('stockSelector').value = t;
                loadStockDetail(t);
                scrollToElement(document.getElementById('inspector'));
            });
        });
    }

    async function loadMultiHariTable() {
        const sector = document.getElementById('filterSectorMulti').value;
        const signal = document.getElementById('filterSignalMulti').value;
        const search = document.getElementById('searchMulti').value;

        const params = new URLSearchParams();
        if (sector && sector !== 'ALL') params.append('sektor', sector);
        if (signal && signal !== 'ALL') params.append('sinyal', signal);
        if (search) params.append('search', search);

        try {
            const res = await fetch(`/api/predictions/multihari?${params.toString()}`);
            const result = await res.json();
            currentMultiData = result.data || [];
            multiCurrentPage = 1;
            renderMultiTablePage();
        } catch (e) {
            console.error("Failed to load multi-hari table:", e);
        }
    }

    document.getElementById('pageSizeMulti')?.addEventListener('change', (e) => {
        multiPageSize = e.target.value === 'ALL' ? 'ALL' : parseInt(e.target.value, 10);
        multiCurrentPage = 1;
        renderMultiTablePage();
    });
    document.getElementById('btnMultiFirst')?.addEventListener('click', () => { multiCurrentPage = 1; renderMultiTablePage(); });
    document.getElementById('btnMultiPrev')?.addEventListener('click', () => { if (multiCurrentPage > 1) { multiCurrentPage--; renderMultiTablePage(); } });
    document.getElementById('btnMultiNext')?.addEventListener('click', () => { multiCurrentPage++; renderMultiTablePage(); });
    document.getElementById('btnMultiLast')?.addEventListener('click', () => {
        const effectiveSize = multiPageSize === 'ALL' ? currentMultiData.length : parseInt(multiPageSize, 10);
        multiCurrentPage = Math.ceil(currentMultiData.length / effectiveSize);
        renderMultiTablePage();
    });
    ['filterSectorMulti', 'filterSignalMulti'].forEach(id => {
        document.getElementById(id).addEventListener('change', loadMultiHariTable);
    });
    document.getElementById('searchMulti').addEventListener('input', debounce(loadMultiHariTable, 300));
    document.getElementById('btnExportMulti').addEventListener('click', () => {
        window.location.href = '/data/rekomendasi_saham_multihari_rapi.csv';
    });

    // -------------------------------------------------------------------------
    // 9. SCALPING TABLE (5m - 60m)
    // -------------------------------------------------------------------------
    let currentScalpData = [];
    let scalpCurrentPage = 1;
    let scalpPageSize = 25;

    function renderScalpTablePage() {
        const tbody = document.getElementById('tbodyScalp');
        tbody.innerHTML = '';

        const totalRecords = currentScalpData.length;
        document.getElementById('scalpTotalCount').innerText = totalRecords;

        if (totalRecords === 0) {
            tbody.innerHTML = '<tr><td colspan="14" style="text-align:center; padding: 25px; color: #94a3b8;">Tidak ada data scalping yang cocok.</td></tr>';
            document.getElementById('scalpShowingCount').innerText = '0';
            document.getElementById('scalpPageInfo').innerText = '0 / 0';
            ['btnScalpPrev', 'btnScalpNext', 'btnScalpFirst', 'btnScalpLast'].forEach(id => {
                document.getElementById(id).disabled = true;
            });
            return;
        }

        const effectiveSize = scalpPageSize === 'ALL' ? totalRecords : parseInt(scalpPageSize, 10);
        const totalPages = Math.ceil(totalRecords / effectiveSize);
        if (scalpCurrentPage > totalPages) scalpCurrentPage = totalPages;
        if (scalpCurrentPage < 1) scalpCurrentPage = 1;

        const startIdx = (scalpCurrentPage - 1) * effectiveSize;
        const endIdx = Math.min(startIdx + effectiveSize, totalRecords);
        const pageRows = currentScalpData.slice(startIdx, endIdx);

        document.getElementById('scalpShowingCount').innerText = `${startIdx + 1} - ${endIdx}`;
        document.getElementById('scalpPageInfo').innerText = `${scalpCurrentPage} / ${totalPages}`;

        document.getElementById('btnScalpFirst').disabled = scalpCurrentPage <= 1;
        document.getElementById('btnScalpPrev').disabled = scalpCurrentPage <= 1;
        document.getElementById('btnScalpNext').disabled = scalpCurrentPage >= totalPages;
        document.getElementById('btnScalpLast').disabled = scalpCurrentPage >= totalPages;

        pageRows.forEach(row => {
            const tr = document.createElement('tr');
            const net = row['Net_Gain_60m(%)'] ?? 0;
            const volStatus = row.Volume_Status || 'NORMAL';
            const isSurge = String(volStatus).toUpperCase().includes('SURGE');
            const sinyal = row.Sinyal_Scalp || 'SCALP BUY';
            const mape = (row['MAPE_60m(%)'] !== undefined && row['MAPE_60m(%)'] !== null)
                ? `${Number(row['MAPE_60m(%)']).toFixed(2)}%`
                : '-';

            tr.innerHTML = `
                <td>${escapeHtml(row.Sektor || '-')}</td>
                <td><strong>${escapeHtml(row.Kode || '-')}</strong></td>
                <td>${formatRupiah(row.Last_Close)}</td>
                <td>${formatRupiah(row['+5m'])}</td>
                <td>${formatRupiah(row['+15m'])}</td>
                <td>${formatRupiah(row['+30m'])}</td>
                <td>${formatRupiah(row['+60m'])}</td>
                <td class="${net > 0 ? 'text-green' : 'text-red'}"><strong>${formatPercent(net)}</strong></td>
                <td><span class="badge ${isSurge ? 'badge-strong-buy' : 'badge-hold'}">${escapeHtml(volStatus)}</span></td>
                <td><span class="badge badge-buy">${escapeHtml(sinyal)}</span></td>
                <td>${formatRupiah(row.TP_Scalp)}</td>
                <td>${formatRupiah(row.SL_Scalp)}</td>
                <td>${mape}</td>
                <td><button class="btn-sm-view" data-ticker="${escapeHtml(row.Kode)}">Analisis</button></td>
            `;
            tbody.appendChild(tr);
        });

        tbody.querySelectorAll('.btn-sm-view').forEach(btn => {
            btn.addEventListener('click', () => {
                const t = btn.getAttribute('data-ticker');
                document.getElementById('stockSelector').value = t;
                loadStockDetail(t);
                scrollToElement(document.getElementById('inspector'));
            });
        });
    }

    async function loadScalpingTable() {
        const sector = document.getElementById('filterSectorScalp').value;
        const search = document.getElementById('searchScalp').value;

        const params = new URLSearchParams();
        if (sector && sector !== 'ALL') params.append('sektor', sector);
        if (search) params.append('search', search);

        try {
            const res = await fetch(`/api/predictions/scalping?${params.toString()}`);
            const result = await res.json();
            currentScalpData = result.data || [];
            scalpCurrentPage = 1;
            renderScalpTablePage();
        } catch (e) {
            console.error("Failed to load scalping table:", e);
        }
    }

    document.getElementById('pageSizeScalp')?.addEventListener('change', (e) => {
        scalpPageSize = e.target.value === 'ALL' ? 'ALL' : parseInt(e.target.value, 10);
        scalpCurrentPage = 1;
        renderScalpTablePage();
    });
    document.getElementById('btnScalpFirst')?.addEventListener('click', () => { scalpCurrentPage = 1; renderScalpTablePage(); });
    document.getElementById('btnScalpPrev')?.addEventListener('click', () => { if (scalpCurrentPage > 1) { scalpCurrentPage--; renderScalpTablePage(); } });
    document.getElementById('btnScalpNext')?.addEventListener('click', () => { scalpCurrentPage++; renderScalpTablePage(); });
    document.getElementById('btnScalpLast')?.addEventListener('click', () => {
        const effectiveSize = scalpPageSize === 'ALL' ? currentScalpData.length : parseInt(scalpPageSize, 10);
        scalpCurrentPage = Math.ceil(currentScalpData.length / effectiveSize);
        renderScalpTablePage();
    });
    document.getElementById('filterSectorScalp').addEventListener('change', loadScalpingTable);
    document.getElementById('searchScalp').addEventListener('input', debounce(loadScalpingTable, 300));
    document.getElementById('btnExportScalp').addEventListener('click', () => {
        window.location.href = '/data/rekomendasi_saham_scalping_rapi.csv';
    });

    // -------------------------------------------------------------------------
    // UTILITY FUNCTIONS & SCROLLSPY
    // -------------------------------------------------------------------------
    function debounce(func, wait) {
        let timeout;
        return function (...args) {
            clearTimeout(timeout);
            timeout = setTimeout(() => func.apply(this, args), wait);
        };
    }

    window.addEventListener('scroll', debounce(() => {
        const sections = document.querySelectorAll('section[id]');
        const scrollPosition = window.pageYOffset + 140;

        sections.forEach(sec => {
            const top = sec.offsetTop;
            const height = sec.offsetHeight;
            const id = sec.getAttribute('id');

            if (scrollPosition >= top && scrollPosition < top + height) {
                document.querySelectorAll('.nav-link').forEach(link => {
                    link.classList.remove('active');
                    if (link.getAttribute('href') === `#${id}`) {
                        link.classList.add('active');
                    }
                });
            }
        });
    }, 100));

    // -------------------------------------------------------------------------
    // 10. REAL-TIME MARKET & MACROECONOMIC NEWS ENGINE (ANTI-AI SLOP)
    // -------------------------------------------------------------------------
    let currentNewsCategory = 'all';
    let cachedMarketNews = [];

    function getCategoryBadgeLabel(cat) {
        if (cat === 'emiten') return 'Aksi Emiten';
        if (cat === 'macro') return 'Ekonomi Makro';
        if (cat === 'idx') return 'Rekomendasi Saham';
        return 'Berita Pasar';
    }

    async function loadTickerNews(ticker, isAutoUpdate = false) {
        const cleanT = (ticker || 'BBCA').toUpperCase();
        const targetLabel = document.getElementById('newsTickerTarget');
        if (targetLabel) {
            targetLabel.innerText = cleanT === 'IHSG' ? 'IHSG (^JKSE)' : cleanT;
        }

        const container = document.getElementById('tickerNewsItems');
        const badgeConsensus = document.getElementById('sentimentConsensusBadge');
        if (!container) return;

        if (!isAutoUpdate && !container.children.length) {
            container.innerHTML = '<div class="news-loading-skeleton">Memuat sentimen berita real-time...</div>';
        }

        try {
            const refreshQuery = isAutoUpdate ? '?refresh=true' : '';
            const res = await fetch(`/api/news/ticker/${cleanT}${refreshQuery}`);
            const json = await res.json();
            const items = json.data || [];

            if (items.length === 0) {
                container.innerHTML = '<div class="news-loading-skeleton">Belum ada berita spesifik hari ini. Mengikuti sentimen umum pasar bursa.</div>';
                if (badgeConsensus) {
                    badgeConsensus.className = 'sentiment-consensus-pill neutral';
                    badgeConsensus.innerHTML = '<span class="sentiment-pip neutral"></span> Sentimen Netral';
                }
                return;
            }

            let bullCount = 0, bearCount = 0;
            items.forEach(it => {
                if (it.sentiment === 'bullish') bullCount++;
                if (it.sentiment === 'bearish') bearCount++;
            });

            if (badgeConsensus) {
                if (bullCount > bearCount) {
                    badgeConsensus.className = 'sentiment-consensus-pill bullish';
                    badgeConsensus.innerHTML = '<span class="sentiment-pip bullish"></span> Sentimen Berita Positif';
                } else if (bearCount > bullCount) {
                    badgeConsensus.className = 'sentiment-consensus-pill bearish';
                    badgeConsensus.innerHTML = '<span class="sentiment-pip bearish"></span> Sentimen Waspada Koreksi';
                } else {
                    badgeConsensus.className = 'sentiment-consensus-pill neutral';
                    badgeConsensus.innerHTML = '<span class="sentiment-pip neutral"></span> Sentimen Netral';
                }
            }

            container.innerHTML = items.slice(0, 3).map(item => `
                <a href="${escapeHtml(item.url || '#')}" target="_blank" rel="noopener noreferrer" class="ticker-news-item">
                    <div class="news-item-left">
                        <span class="news-item-sentiment ${item.sentiment}"><span class="sentiment-pip ${item.sentiment}"></span>${item.sentiment === 'bullish' ? 'Bullish' : (item.sentiment === 'bearish' ? 'Waspada' : 'Netral')}</span>
                        <span class="news-item-title" title="${escapeHtml(item.title)}">${escapeHtml(item.title)}</span>
                    </div>
                    <div class="news-item-meta">
                        <span>${escapeHtml(item.source)} • ${escapeHtml(item.time_ago)}</span>
                        <svg class="ui-icon icon-xs" viewBox="0 0 24 24"><line x1="7" y1="17" x2="17" y2="7"></line><polyline points="7 7 17 7 17 17"></polyline></svg>
                    </div>
                </a>
            `).join('');
        } catch (e) {
            console.warn('Failed to load ticker news:', e);
        }
    }

    async function loadMarketNews(category = 'all', searchQuery = '', isAutoUpdate = false) {
        const grid = document.getElementById('newsCardsGrid');
        if (!grid) return;

        currentNewsCategory = category;

        const syncBadge = document.getElementById('newsAutoSyncIndicator');
        if (syncBadge && isAutoUpdate) {
            syncBadge.style.borderColor = 'var(--accent-cyan)';
            setTimeout(() => {
                if (syncBadge) syncBadge.style.borderColor = 'rgba(0, 230, 118, 0.25)';
            }, 1000);
        }

        try {
            const refreshParam = isAutoUpdate ? '&refresh=true' : '';
            const url = `/api/news?category=${category}&limit=12${refreshParam}`;
            const res = await fetch(url);
            const json = await res.json();
            cachedMarketNews = json.data || [];

            const activeSearch = searchQuery || document.getElementById('newsSearchInput')?.value.trim() || '';
            renderNewsGrid(activeSearch);
        } catch (e) {
            console.warn('Failed to load market news:', e);
        }
    }

    function renderNewsGrid(searchQuery = '') {
        const grid = document.getElementById('newsCardsGrid');
        if (!grid) return;

        let filtered = cachedMarketNews;
        if (searchQuery) {
            const q = searchQuery.toLowerCase();
            filtered = filtered.filter(n =>
                (n.title && n.title.toLowerCase().includes(q)) ||
                (n.source && n.source.toLowerCase().includes(q)) ||
                (n.related_ticker && n.related_ticker.toLowerCase().includes(q)) ||
                (n.related_sector && n.related_sector.toLowerCase().includes(q))
            );
        }

        if (filtered.length === 0) {
            grid.innerHTML = `
                <div class="card" style="grid-column: 1 / -1; text-align: center; padding: 2.5rem; color: var(--text-secondary);">
                    <p style="font-size: 1.05rem; margin-bottom: 0.5rem;">Tidak ada berita yang cocok dengan filter "${escapeHtml(searchQuery)}".</p>
                    <p style="font-size: 0.85rem; color: var(--text-muted);">Coba kata kunci lain seperti <em>IHSG, Dividen, Laba, Rupiah, BI</em></p>
                </div>
            `;
            return;
        }

        grid.innerHTML = filtered.map(item => `
            <a href="${escapeHtml(item.url || '#')}" target="_blank" rel="noopener noreferrer" class="news-card card">
                <div class="news-card-top">
                    <span class="news-category-badge">${getCategoryBadgeLabel(item.category)}</span>
                    <span class="news-sentiment-badge ${item.sentiment}">${escapeHtml(String(item.sentiment_label || 'Netral').replace(/⚪/g, '').trim())}</span>
                </div>
                <h3 class="news-card-title">${escapeHtml(item.title)}</h3>
                <div class="news-card-footer">
                    <span class="news-card-source">${escapeHtml(item.source)} • ${escapeHtml(item.time_ago)}</span>
                    <span class="news-card-link-icon">Baca <svg class="ui-icon icon-xs" viewBox="0 0 24 24"><line x1="7" y1="17" x2="17" y2="7"></line><polyline points="7 7 17 7 17 17"></polyline></svg></span>
                </div>
            </a>
        `).join('');
    }

    document.querySelectorAll('.news-tab').forEach(tab => {
        tab.addEventListener('click', () => {
            document.querySelectorAll('.news-tab').forEach(t => t.classList.remove('active'));
            tab.classList.add('active');
            const cat = tab.getAttribute('data-category');
            const searchVal = document.getElementById('newsSearchInput')?.value || '';
            loadMarketNews(cat, searchVal);
        });
    });

    const newsSearchInput = document.getElementById('newsSearchInput');
    if (newsSearchInput) {
        newsSearchInput.addEventListener('input', debounce((e) => {
            renderNewsGrid(e.target.value.trim());
        }, 200));
    }

    const btnRefreshNews = document.getElementById('btnRefreshNews');
    if (btnRefreshNews) {
        btnRefreshNews.addEventListener('click', async () => {
            btnRefreshNews.disabled = true;
            btnRefreshNews.innerHTML = '<span class="pulse-dot"></span> Memperbarui...';
            const searchVal = newsSearchInput?.value || '';
            await loadMarketNews(currentNewsCategory, searchVal, true);
            const selector = document.getElementById('stockSelector');
            if (selector && selector.value) {
                await loadTickerNews(selector.value, true);
            }
            autoUpdateSecondsLeft = AUTO_UPDATE_INTERVAL;
            updateSyncCountdownDOM(autoUpdateSecondsLeft);
            btnRefreshNews.disabled = false;
            btnRefreshNews.innerHTML = '<svg class="ui-icon" viewBox="0 0 24 24"><path d="M23 4v6h-6"></path><path d="M1 20v-6h6"></path><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"></path></svg> Segarkan Berita';
        });
    }

    // -------------------------------------------------------------------------
    // 11. REAL-TIME AUTO-SYNC ENGINE (30 SECONDS INTERVAL)
    // -------------------------------------------------------------------------
    const AUTO_UPDATE_INTERVAL = 30;
    let autoUpdateSecondsLeft = AUTO_UPDATE_INTERVAL;

    function updateSyncCountdownDOM(sec) {
        ['ihsgSyncTimer', 'chartSyncTimer', 'newsSyncTimer', 'tickerNewsTimer', 'radarSyncTimer'].forEach(id => {
            const el = document.getElementById(id);
            if (el) el.innerText = `${sec}s`;
        });
    }

    function runLiveSyncCycle() {
        loadIhsgOverview();
        const selector = document.getElementById('stockSelector');
        const curTicker = selector ? selector.value : 'BBCA';
        if (curTicker) {
            loadStockDetail(curTicker, true);
        }
        const searchVal = document.getElementById('newsSearchInput')?.value.trim() || '';
        loadMarketNews(currentNewsCategory, searchVal, true);
        loadScalpingRadar(true);
    }

    function startAutoUpdateTimer() {
        setInterval(() => {
            autoUpdateSecondsLeft--;
            updateSyncCountdownDOM(autoUpdateSecondsLeft);

            if (autoUpdateSecondsLeft <= 0) {
                autoUpdateSecondsLeft = AUTO_UPDATE_INTERVAL;
                updateSyncCountdownDOM(autoUpdateSecondsLeft);
                runLiveSyncCycle();
            }
        }, 1000);

        document.addEventListener('visibilitychange', () => {
            if (!document.hidden && autoUpdateSecondsLeft < 15) {
                autoUpdateSecondsLeft = AUTO_UPDATE_INTERVAL;
                updateSyncCountdownDOM(autoUpdateSecondsLeft);
                runLiveSyncCycle();
            }
        });
    }

    // -------------------------------------------------------------------------
    // INITIAL BOOTSTRAP
    // -------------------------------------------------------------------------
    loadOverview();
    loadIhsgOverview();
    populateStockSelector();
    loadScalpingRadar();
    loadTickerNews('BBCA');
    loadMarketNews('all');
    loadMultiHariTable();
    loadScalpingTable();
    renderTradeJournal();
    startAutoUpdateTimer();
});
