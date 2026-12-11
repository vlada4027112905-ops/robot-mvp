// Панель управления сменой завода роботов: опрос API (/ui/runs) и визуализация
(() => {
  const $ = (id) => document.getElementById(id);
  const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();

  const KIND = [
    { k: 'sheet', name: 'листы', c: '--s1' },
    { k: 'control', name: 'управление', c: '--s2' },
    { k: 'body', name: 'корпуса', c: '--s3' },
    { k: 'robot', name: 'роботы', c: '--s4' },
  ];
  const COLOR_RU = { red: 'красный', green: 'зелёный', blue: 'синий' };
  const ROBOT_DOT = { red: '#ff3b00', green: '#009957', blue: '#0047ff' };
  const WHY_RU = { below_min_price: 'ниже minPrice', cooldown: 'пауза' };
  const VIEW_TITLES = {
    overview: 'Обзор и графики',
    floor: 'Состояние цеха',
    model: 'Модель покупателей',
    sales: 'Журнал сделок',
  };

  const fmt = (x, d = 0) =>
    x == null || Number.isNaN(x)
      ? '—'
      : Number(x).toLocaleString('ru-RU', { minimumFractionDigits: d, maximumFractionDigits: d });
  const avgNum = (arr) => {
    const vals = (arr || []).filter((x) => Number.isFinite(x));
    return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : 0;
  };
  const pct = (v, d = 0) => `${fmt((v || 0) * 100, d)}%`;
  const storageUsed = (p) => KIND.reduce((a, K) => a + (p?.kinds?.[K.k] || 0), 0);

  const typeKey = (p) => (p ? `${p.color}|${p.handles ? 1 : 0}` : '');
  const typeName = (p) => (p ? `${COLOR_RU[p.color] || p.color}${p.handles ? ', с ручками' : ', без ручек'}` : '—');

  let data = null;
  let selected = '';
  let tick = 0;
  let playing = null;
  let activeView = 'overview';
  let lastSyncAt = 0;

  let salesExpanded = false;
  let filterBuyer = '';
  let filterRobot = '';
  let filterOutcome = '';
  let lastBuyerOpts = '';
  let lastRobotOpts = '';

  const tip = $('tip');
  const frames = {};

  // ---------- Тема ----------
  const themeBtn = $('themeBtn');
  const syncThemeBtn = () => {
    const cur = document.documentElement.getAttribute('data-theme') || 'light';
    if (themeBtn) themeBtn.textContent = cur === 'light' ? 'Тёмная тема' : 'Светлая тема';
  };
  try {
    const saved = localStorage.getItem('factory-studio-theme');
    if (saved === 'light' || saved === 'dark') {
      document.documentElement.setAttribute('data-theme', saved);
    }
  } catch {}
  syncThemeBtn();

  if (themeBtn) {
    themeBtn.addEventListener('click', () => {
      const cur = document.documentElement.getAttribute('data-theme') || 'light';
      const next = cur === 'light' ? 'dark' : 'light';
      document.documentElement.setAttribute('data-theme', next);
      try { localStorage.setItem('factory-studio-theme', next); } catch {}
      syncThemeBtn();
      drawAll();
    });
  }

  // ---------- Навигация ----------
  function setView(name) {
    activeView = name;
    document.querySelectorAll('.nav-item').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.view === name);
    });
    document.querySelectorAll('.view').forEach((sec) => {
      sec.classList.toggle('active', sec.id === `view-${name}`);
    });
    const titleEl = $('viewTitle');
    if (titleEl) titleEl.textContent = VIEW_TITLES[name] || name;
    $('timelineBar').hidden = !(name === 'overview' || name === 'floor');

    if (data && name === 'overview') {
      requestAnimationFrame(() => {
        drawCash();
        drawStorage();
        drawMachines();
        drawFlow();
      });
    }
  }

  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.addEventListener('click', () => setView(btn.dataset.view));
  });

  // ---------- Индикатор синхронизации ----------
  setInterval(() => {
    const el = $('syncLbl');
    if (!el) return;
    if (!lastSyncAt) {
      el.textContent = 'ожидание API…';
      return;
    }
    const sec = Math.max(0, Math.floor((Date.now() - lastSyncAt) / 1000));
    el.textContent = sec === 0 ? 'sync: now' : `sync: ${sec}s`;
  }, 1000);

  // ---------- Каркас графиков ----------
  function setup(canvas) {
    if (!canvas) return null;
    const w = canvas.clientWidth;
    if (!w) return null;
    if (!canvas.dataset.h) {
      canvas.dataset.h = canvas.getAttribute('height') || '224';
    }
    const h = Number(canvas.dataset.h) || 224;
    const dpr = window.devicePixelRatio || 1;
    const targetW = Math.round(w * dpr);
    const targetH = Math.round(h * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
      canvas.style.height = h + 'px';
    }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    return { ctx, w, h };
  }

  function niceTicks(lo, hi, n = 4) {
    if (hi <= lo) hi = lo + 1;
    const raw = (hi - lo) / n;
    const p = Math.pow(10, Math.floor(Math.log10(raw)));
    const step = [1, 2, 2.5, 5, 10].map((m) => m * p).find((s) => s >= raw) || raw;
    const out = [];
    for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) out.push(v);
    if (!out.length) out.push(lo, hi);
    return { ticks: out, lo: Math.min(lo, out[0]), hi: Math.max(hi, out[out.length - 1]) };
  }

  function frame(canvas, xMax, yLo, yHi, { left = 54, yFmt = (v) => fmt(v) } = {}) {
    const s = setup(canvas);
    if (!s) return null;
    const { ctx, w, h } = s;
    const pad = { l: left, r: 16, t: 22, b: 24 };
    const safeXMax = Math.max(1, xMax || 1);
    const yt = niceTicks(yLo, yHi);
    const sx = (t) => pad.l + (t / safeXMax) * (w - pad.l - pad.r);
    const sy = (v) => pad.t + (1 - (v - yt.lo) / (yt.hi - yt.lo)) * (h - pad.t - pad.b);

    ctx.font = '10.5px "JetBrains Mono", monospace';
    ctx.fillStyle = css('--text-3');
    ctx.strokeStyle = css('--grid');
    ctx.lineWidth = 1;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';

    for (const v of yt.ticks) {
      const y = Math.round(sy(v)) + 0.5;
      ctx.beginPath();
      ctx.moveTo(pad.l, y);
      ctx.lineTo(w - pad.r, y);
      ctx.stroke();
      ctx.fillText(yFmt(v), pad.l - 8, y);
    }

    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    const xs = niceTicks(0, safeXMax, 6).ticks.filter((v) => v <= safeXMax);
    for (const v of xs) ctx.fillText(fmt(v), sx(v), h - pad.b + 7);

    if (yt.lo <= 0 && yt.hi >= 0) {
      ctx.strokeStyle = css('--ink');
      ctx.globalAlpha = 0.35;
      ctx.setLineDash([4, 3]);
      const y0 = Math.round(sy(0)) + 0.5;
      ctx.beginPath();
      ctx.moveTo(pad.l, y0);
      ctx.lineTo(w - pad.r, y0);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.globalAlpha = 1;
    }

    return { ctx, w, h, pad, sx, sy };
  }

  function cursor(f, t) {
    const { ctx, pad, sx, h } = f;
    const x = Math.round(sx(t)) + 0.5;
    const col = css('--signal') || css('--red') || '#e11d48';
    ctx.strokeStyle = col;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(x, pad.t - 4);
    ctx.lineTo(x, h - pad.b);
    ctx.stroke();

    ctx.fillStyle = col;
    ctx.fillRect(x - 3, pad.t - 8, 6, 6);
  }

  function hoverable(canvas, getFrame, html) {
    canvas.addEventListener('mousemove', (e) => {
      const f = getFrame();
      if (!f || !data || !data.series?.length) return;
      const r = canvas.getBoundingClientRect();
      const x = e.clientX - r.left;
      const xMax = data.series.length - 1;
      const span = Math.max(1, f.w - f.pad.l - f.pad.r);
      const t = Math.max(
        0,
        Math.min(xMax, Math.round(((x - f.pad.l) / span) * Math.max(1, data.horizon || xMax)))
      );
      const content = html(t, e.clientY - r.top);
      if (!content) {
        tip.hidden = true;
        return;
      }
      tip.innerHTML = content;
      tip.hidden = false;
      const tw = tip.offsetWidth;
      const th = tip.offsetHeight;
      tip.style.left = Math.min(window.innerWidth - tw - 12, e.clientX + 14) + 'px';
      tip.style.top = Math.min(window.innerHeight - th - 12, e.clientY + 14) + 'px';
    });
    canvas.addEventListener('mouseleave', () => { tip.hidden = true; });
    canvas.addEventListener('click', (e) => {
      const f = getFrame();
      if (!f || !data || !data.series?.length) return;
      const r = canvas.getBoundingClientRect();
      const span = Math.max(1, f.w - f.pad.l - f.pad.r);
      const t = Math.round(((e.clientX - r.left - f.pad.l) / span) * Math.max(1, data.horizon || data.series.length - 1));
      setTick(Math.max(0, Math.min(data.series.length - 1, t)));
      $('follow').checked = false;
    });
  }

  // ---------- Графики ----------
  function drawCash() {
    const s = data.series || [];
    if (!s.length) return;
    const vals = s.map((x) => x.cash);
    const lo = Math.min(0, ...vals);
    const hi = Math.max(10, ...vals);
    const f = frame($('cCash'), data.horizon, lo, hi);
    if (!f) return;
    frames.cash = f;
    const { ctx, sx, sy, pad, h } = f;
    const col = css('--emerald');

    if (s.length > 1) {
      const grad = ctx.createLinearGradient(0, pad.t, 0, h - pad.b);
      grad.addColorStop(0, col + '2e');
      grad.addColorStop(1, col + '00');
      ctx.fillStyle = grad;
      ctx.beginPath();
      s.forEach((p, i) => (i ? ctx.lineTo(sx(p.t), sy(p.cash)) : ctx.moveTo(sx(p.t), sy(p.cash))));
      ctx.lineTo(sx(s[s.length - 1].t), h - pad.b);
      ctx.lineTo(sx(s[0].t), h - pad.b);
      ctx.closePath();
      ctx.fill();
    }

    ctx.strokeStyle = col;
    ctx.lineWidth = 2.4;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    s.forEach((p, i) => (i ? ctx.lineTo(sx(p.t), sy(p.cash)) : ctx.moveTo(sx(p.t), sy(p.cash))));
    ctx.stroke();

    const last = s[s.length - 1];
    if (last) {
      const lx = sx(last.t);
      const ly = sy(last.cash);
      ctx.fillStyle = col;
      ctx.fillRect(lx - 3.5, ly - 3.5, 7, 7);
      $('cashTag').textContent = `FINAL ${fmt(last.cash, 1)}`;
    }
    cursor(f, tick);
  }

  function drawStorage() {
    const s = data.series || [];
    if (!s.length) return;
    const f = frame($('cStorage'), data.horizon, 0, data.capacity || 12, { left: 36 });
    if (!f) return;
    frames.storage = f;
    const { ctx, sx, sy } = f;
    const acc = s.map(() => 0);

    for (const K of KIND) {
      const top = s.map((p, i) => acc[i] + (p.kinds?.[K.k] || 0));
      ctx.fillStyle = css(K.c);
      ctx.globalAlpha = 0.86;
      ctx.beginPath();
      s.forEach((p, i) => {
        const x0 = sx(p.t);
        const x1 = sx(p.t + 1);
        if (i === 0) ctx.moveTo(x0, sy(top[i]));
        else ctx.lineTo(x0, sy(top[i]));
        ctx.lineTo(x1, sy(top[i]));
      });
      for (let i = s.length - 1; i >= 0; i--) {
        ctx.lineTo(sx(s[i].t + 1), sy(acc[i]));
        ctx.lineTo(sx(s[i].t), sy(acc[i]));
      }
      ctx.closePath();
      ctx.fill();
      ctx.globalAlpha = 1;
      top.forEach((v, i) => (acc[i] = v));
    }

    ctx.strokeStyle = css('--ink');
    ctx.setLineDash([4, 4]);
    ctx.lineWidth = 1;
    const cy = Math.round(sy(data.capacity || 12)) + 0.5;
    ctx.beginPath();
    ctx.moveTo(f.pad.l, cy);
    ctx.lineTo(f.w - f.pad.r, cy);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = css('--text-2');
    ctx.font = '10px "JetBrains Mono", monospace';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'bottom';
    ctx.fillText(`CAP ${data.capacity}`, f.pad.l + 4, cy - 3);
    cursor(f, tick);
  }

  function drawFlow() {
    const s = data.series || [];
    if (!s.length) return;
    const hi = Math.max(5, ...s.map((p) => p.produced));
    const f = frame($('cFlow'), data.horizon, 0, hi, { left: 40 });
    if (!f) return;
    frames.flow = f;
    const { ctx, sx, sy } = f;
    const lines = [
      ['produced', '--cobalt'],
      ['sold', '--emerald'],
    ];
    for (const [k, c] of lines) {
      ctx.strokeStyle = css(c);
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      s.forEach((p, i) => (i ? ctx.lineTo(sx(p.t), sy(p[k])) : ctx.moveTo(sx(p.t), sy(p[k]))));
      ctx.stroke();
    }
    cursor(f, tick);
  }

  function drawMachines() {
    const s = setup($('cMachines'));
    if (!s) return;
    const { ctx, w, h } = s;
    const pad = { l: 90, r: 48, t: 14, b: 24 };
    const ms = data.machines || [];
    const safeHorizon = Math.max(1, data.horizon || 1);
    const rowH = (h - pad.t - pad.b) / Math.max(1, ms.length);
    const sx = (t) => pad.l + (t / safeHorizon) * (w - pad.l - pad.r);
    frames.machines = { pad, sx, w, h, ctx, rowH };

    ms.forEach((m, i) => {
      const y = pad.t + i * rowH;
      const barY = y + rowH * 0.24;
      const barH = Math.max(7, rowH * 0.52);

      ctx.fillStyle = css('--grid');
      ctx.fillRect(pad.l, barY, w - pad.l - pad.r, barH);

      ctx.fillStyle = css('--cobalt');
      const arr = data.busy?.[m] || [];
      let k = 0;
      while (k < arr.length) {
        if (!arr[k]) { k++; continue; }
        let j = k;
        while (j < arr.length && arr[j]) j++;
        const bw = Math.max(1.5, sx(j) - sx(k) - 0.5);
        ctx.fillRect(sx(k), barY, bw, barH);
        k = j;
      }

      ctx.fillStyle = css('--text-2');
      ctx.font = '600 11px "JetBrains Mono", monospace';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText(m, pad.l - 10, y + rowH / 2);

      ctx.fillStyle = css('--ink');
      ctx.textAlign = 'left';
      ctx.font = '700 11px "JetBrains Mono", monospace';
      ctx.fillText(`${Math.round((data.util?.[m] || 0) * 100)}%`, w - pad.r + 8, y + rowH / 2);
    });

    ctx.fillStyle = css('--text-3');
    ctx.font = '10.5px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (const v of niceTicks(0, safeHorizon, 6).ticks.filter((v) => v <= safeHorizon)) {
      ctx.fillText(fmt(v), sx(v), h - pad.b + 7);
    }
    cursor({ ctx, pad, sx, h }, tick);
  }

  // ---------- Интерфейс ----------
  function legends() {
    const stHtml = KIND.map((K) => `<span><i style="background:${css(K.c)}"></i>${K.name}</span>`).join('');
    $('lgStorage').innerHTML = stHtml;
    $('lgFloor').innerHTML = stHtml;
    $('lgFlow').innerHTML =
      `<span><i style="background:${css('--cobalt')}"></i>выпущено</span>` +
      `<span><i style="background:${css('--emerald')}"></i>продано</span>`;
  }

  function overviewDerived() {
    const s = data?.stats || {};
    const series = data?.series || [];
    const last = series[series.length - 1] || {};
    const cap = Math.max(1, data?.capacity || 1);
    const fills = series.map((p) => storageUsed(p));
    const avgFill = avgNum(fills);
    const peakFill = fills.length ? Math.max(...fills) : 0;
    const robotPeak = series.length ? Math.max(...series.map((p) => p.kinds?.robot || 0)) : 0;
    const avgBusyMachines = avgNum(
      series.map((p) => Object.values(p.busyUntil || {}).filter((v) => v != null && v > p.t).length)
    );
    const curBusyMachines = Object.values(last.busyUntil || {}).filter((v) => v != null && v > (last.t ?? 0)).length;
    const readyNow = (last.buyers || []).filter((b) => b.cd == null || b.cd <= (last.t ?? 0)).length;
    const offerConv = s.offers ? s.sold / s.offers : 0;
    const sellThrough = s.produced ? s.sold / s.produced : 0;
    const avgUtil = avgNum(Object.values(data?.util || {}));
    const salesPer100 = s.sold * 100 / Math.max(1, (data?.t ?? 0) + 1);
    const revenuePerTick = s.revenue / Math.max(1, (data?.t ?? 0) + 1);
    const win = Math.min(25, Math.max(1, series.length - 1));
    const base = series.length > win ? series[series.length - 1 - win] : series[0] || {};
    const recentSold = Math.max(0, (last.sold || 0) - (base.sold || 0));
    const recentProduced = Math.max(0, (last.produced || 0) - (base.produced || 0));
    return {
      avgFill,
      peakFill,
      robotPeak,
      avgBusyMachines,
      curBusyMachines,
      readyNow,
      offerConv,
      sellThrough,
      avgUtil,
      salesPer100,
      revenuePerTick,
      recentSold,
      recentProduced,
      avgFillRatio: avgFill / cap,
      peakFillRatio: peakFill / cap,
      curFill: storageUsed(last),
      cap,
      buyersCount: (last.buyers || []).length,
      machineCount: (data?.machines || []).length,
    };
  }

  function heroPanels() {
    const d = overviewDerived();
    const s = data.stats || {};
    const profit = data.finish?.profit ?? data.series[data.series.length - 1]?.cash ?? 0;
    const statusEl = $('heroStatus');
    if (statusEl) {
      statusEl.textContent = `${data.source === 'local' ? 'локальная симуляция' : 'arena/' + data.mode} · ${data.done ? 'finish' : 'live'}`;
    }

    const summaryEl = $('heroSummary');
    if (summaryEl) {
      summaryEl.innerHTML = `
        <div class="hero-main">
          <div class="hero-profit">
            <div class="lbl">Текущий финансовый результат</div>
            <div class="val">${fmt(profit, 1)}</div>
            <div class="sub mono">run: ${data.runId || '—'}<br>такт ${fmt(data.t)} / ${fmt(data.horizon)} · продано ${fmt(s.sold)} из ${fmt(s.produced)}</div>
          </div>
          <div class="hero-facts">
            <div class="fact-card">
              <div class="f-label">Конверсия офферов</div>
              <div class="f-value">${pct(d.offerConv)}</div>
              <div class="f-sub mono">продаж ${fmt(s.sold)} / офферов ${fmt(s.offers)}</div>
            </div>
            <div class="fact-card">
              <div class="f-label">Темп продаж</div>
              <div class="f-value">${fmt(d.salesPer100, 1)}</div>
              <div class="f-sub mono">роботов на 100 тактов</div>
            </div>
            <div class="fact-card">
              <div class="f-label">Склад под нагрузкой</div>
              <div class="f-value">${pct(d.avgFillRatio)}</div>
              <div class="f-sub mono">пик ${fmt(d.peakFill, 0)} / ${fmt(d.cap, 0)} ячеек</div>
            </div>
            <div class="fact-card">
              <div class="f-label">Загрузка станков</div>
              <div class="f-value">${pct(d.avgUtil)}</div>
              <div class="f-sub mono">сейчас активно ${fmt(d.curBusyMachines)} / ${fmt(d.machineCount)}</div>
            </div>
          </div>
        </div>`;
    }

    const insights = [];
    if (d.offerConv >= 0.8) {
      insights.push(['✓', 'Офферы с высокой отдачей', `Покупатели принимают ${pct(d.offerConv)} предложений. Линия продаж работает уверенно и без лишних отказов.`]);
    } else if (d.offerConv >= 0.6) {
      insights.push(['≈', 'Нормальная конверсия', `Конверсия офферов ${pct(d.offerConv)}. Стратегия продаёт стабильно, но ещё есть запас по качеству предложений.`]);
    } else {
      insights.push(['!', 'Есть потери на переговорах', `Конверсия офферов всего ${pct(d.offerConv)}. Стоит внимательнее смотреть на minPrice и выбор покупателя.`]);
    }

    if (d.peakFillRatio >= 0.85) {
      insights.push(['⚠', 'Склад близок к переполнению', `Пиковая занятость достигала ${fmt(d.peakFill)} из ${fmt(d.cap)} ячеек. Быстрые продажи особенно важны, чтобы не терять поставки.`]);
    } else if (d.avgFillRatio <= 0.45) {
      insights.push(['○', 'Запас по складу комфортный', `Средняя занятость склада ${pct(d.avgFillRatio)}. Это даёт больше свободы для производства и экспериментов с ассортиментом.`]);
    } else {
      insights.push(['↔', 'Склад используется плотно', `Средняя занятость склада ${pct(d.avgFillRatio)}, пик ${fmt(d.peakFill)} из ${fmt(d.cap)}. Баланс нормальный, но за пиками стоит следить.`]);
    }

    if (d.avgUtil >= 0.72) {
      insights.push(['▣', 'Цех загружен интенсивно', `Средняя загрузка станков ${pct(d.avgUtil)}. Производство работает почти без простоев.`]);
    } else if (d.avgUtil >= 0.5) {
      insights.push(['□', 'Умеренная загрузка производства', `Средняя загрузка станков ${pct(d.avgUtil)}. Есть резерв для наращивания выпуска.`]);
    } else {
      insights.push(['…', 'Много простоев в цехе', `Средняя загрузка станков ${pct(d.avgUtil)}. Возможно, спрос или логика запуска операций ограничивают выпуск.`]);
    }

    if (d.buyersCount) {
      const readyText = `${fmt(d.readyNow)} из ${fmt(d.buyersCount)} покупателей готовы прямо сейчас`;
      const trendText = d.recentSold >= d.recentProduced
        ? `За последние ~${Math.min(25, Math.max(1, (data?.series || []).length - 1))} тактов продажи не отстают от выпуска: ${fmt(d.recentSold)} против ${fmt(d.recentProduced)}.`
        : `За последние ~${Math.min(25, Math.max(1, (data?.series || []).length - 1))} тактов выпуск опережает продажи: ${fmt(d.recentProduced)} против ${fmt(d.recentSold)}.`;
      insights.push(['⌚', 'Текущее окно спроса', `${readyText}. ${trendText}`]);
    }

    const insightsEl = $('heroInsights');
    if (insightsEl) {
      insightsEl.innerHTML = `<div class="insight-list">${insights
        .map(
          ([icon, title, text]) =>
            `<div class="insight-item"><div class="insight-icon">${icon}</div><div class="insight-copy"><strong>${title}</strong><span>${text}</span></div></div>`
        )
        .join('')}</div>`;
    }
  }

  function kpis() {
    const s = data.stats;
    const last = data.series[data.series.length - 1] || {};
    const avg = s.sold ? s.revenue / s.sold : 0;
    const profit = data.finish?.profit ?? last.cash;
    const refPct = s.sold + s.refused ? Math.round((100 * s.refused) / (s.sold + s.refused)) : 0;
    const pctDone = Math.min(100, Math.round((data.t / Math.max(1, data.horizon)) * 100));
    const d = overviewDerived();

    heroPanels();

    $('kpis').innerHTML = `
      <div class="kpi kpi-profit">
        <div class="kpi-label">Прибыль смены</div>
        <div class="kpi-val">${fmt(profit, 1)}</div>
        <div class="kpi-sub mono">${data.done ? 'смена завершена' : `такт ${data.t} / ${data.horizon} (${pctDone}%)`}</div>
      </div>

      <div class="kpi kpi-sold">
        <div class="kpi-label">Продано</div>
        <div class="kpi-val">${fmt(s.sold)}</div>
        <div class="kpi-sub mono">выручка: ${fmt(s.revenue)}</div>
      </div>

      <div class="kpi kpi-produced">
        <div class="kpi-label">Выпущено</div>
        <div class="kpi-val">${fmt(s.produced)}</div>
        <div class="kpi-sub mono">заготовок: ${fmt(s.accepted)}</div>
      </div>

      <div class="kpi kpi-price">
        <div class="kpi-label">Средняя цена</div>
        <div class="kpi-val">${fmt(avg, 1)}</div>
        <div class="kpi-sub mono">офферов: ${fmt(s.offers)}</div>
      </div>

      <div class="kpi kpi-extra">
        <div class="kpi-label">Конверсия офферов</div>
        <div class="kpi-val">${pct(d.offerConv)}</div>
        <div class="kpi-sub mono">отказов: ${fmt(s.refused)} (${refPct}%)</div>
      </div>

      <div class="kpi kpi-extra">
        <div class="kpi-label">Средняя занятость склада</div>
        <div class="kpi-val">${pct(d.avgFillRatio)}</div>
        <div class="kpi-sub mono">пик: ${fmt(d.peakFill)} / ${fmt(d.cap)}</div>
      </div>
    `;

    const chips = [
      ['Темп продаж', `${fmt(d.salesPer100, 1)} / 100 тактов`, false],
      ['Загрузка станков', pct(d.avgUtil), d.avgUtil < 0.45],
      ['Отклик', `${fmt(s.maxLatencyMs, 1)} / ${fmt(s.avgLatencyMs, 2)} мс`, false],
    ];
    $('subChips').innerHTML = chips
      .map(
        ([k, v, bad]) =>
          `<div class="chip mono${bad ? ' chip-bad' : ''}"><span class="chip-k">${k}</span><span class="chip-v">${v}</span></div>`
      )
      .join('');

    $('bcRun').textContent = data.runId || 'нет прогона';
    $('liveDot').classList.toggle('on', !data.done);
    $('statusText').textContent = data.done ? 'Смена завершена' : 'Идёт симуляция';
    $('statusMeta').textContent = `такт ${data.t} / ${data.horizon} · ${pctDone}% · ${fmt(d.readyNow)} / ${fmt(d.buyersCount)} покупателей готовы`;
    $('statusBar').style.width = `${pctDone}%`;
    $('navSalesBadge').textContent = String((data.sales || []).length);
  }

  function snapshot() {
    const p = data.series[Math.min(tick, data.series.length - 1)];
    const tVal = p ? p.t : 0;
    const hor = data.horizon || 0;
    $('atT').textContent = tVal;
    $('tickLbl').textContent = `t = ${tVal} / ${hor}`;
    $('navTickBadge').textContent = `t=${tVal}`;
    if (!p) return;

    const cap = data.capacity || 12;
    const cells = [];
    const busyNow = Object.values(p.busyUntil || {}).filter((v) => v != null && v > p.t).length;
    let slotIdx = 1;

    for (const it of p.items) {
      const K = KIND.find((x) => x.k === it.k);
      const col = css(K?.c || '--cobalt');
      let label = K ? K.name.split(' ')[0] : it.k;
      let dot = '';
      if (it.k === 'robot' || (it.k === 'body' && it.c)) {
        dot = `<span class="dot" style="background:${ROBOT_DOT[it.c] || '#999'}"></span>`;
      }
      if (it.k === 'body' && !it.c) label = 'корпус';
      if (it.k === 'body' && it.c) label = 'окрашен';
      if (it.k === 'robot') label = 'робот';
      if (it.k === 'sheet') label = 'лист';
      if (it.k === 'control') label = 'упр.';
      const num = String(slotIdx++).padStart(2, '0');
      cells.push(
        `<div class="cell full" style="--c:${col}" title="${it.k}${it.c ? ', ' + it.c : ''}${it.h ? ', ручки' : ''}"><span class="cell-idx">${num}</span>${dot}<span>${label}${it.h ? ' ⊓' : ''}</span></div>`
      );
    }
    for (let i = 0; i < busyNow; i++) {
      const num = String(slotIdx++).padStart(2, '0');
      cells.push(`<div class="cell reserved"><span class="cell-idx">${num}</span><span>РЕЗЕРВ</span></div>`);
    }
    while (cells.length < cap) {
      const num = String(slotIdx++).padStart(2, '0');
      cells.push(`<div class="cell"><span class="cell-idx">${num}</span><span>—</span></div>`);
    }
    $('cells').innerHTML = cells.join('');
    $('floorSummary').textContent = `Склад: ${p.items.length} занято · ${busyNow} резерв · лимит ${cap}`;

    let busyMachines = 0;
    $('mstate').innerHTML = (data.machines || [])
      .map((m) => {
        const bu = p.busyUntil?.[m];
        const on = bu != null && bu > p.t;
        if (on) busyMachines++;
        return `<div class="state-row"><span class="mono">${m}</span><span class="badge ${on ? 'badge-busy' : 'badge-ok'}">${on ? `занят → t=${bu}` : 'свободен'}</span></div>`;
      })
      .join('');
    $('machinesSummary').textContent = `${busyMachines} / ${(data.machines || []).length} занято`;

    const bs = p.buyers || [];
    let readyBuyers = 0;
    $('bstate').innerHTML = bs
      .map((b) => {
        const ready = b.cd == null;
        if (ready) readyBuyers++;
        return `<div class="state-row"><span class="mono">${b.id}</span><span class="badge ${ready ? 'badge-ok' : 'badge-warn'}">${ready ? 'принимает' : `пауза → t=${b.cd}`}</span></div>`;
      })
      .join('');
    $('buyersSummary').textContent = `${readyBuyers} / ${bs.length} готовы`;
  }

  function beliefs() {
    const bl = data.beliefs || [];
    if (!bl.length) {
      $('beliefs').innerHTML = '<p class="empty-note">Нет данных: выбранная стратегия не ведёт байесовскую модель покупателей.</p>';
      return;
    }

    const buyers = [...new Set(bl.map((b) => b.buyerId))];
    const types = [];
    for (const b of bl) {
      if (!types.some((t) => t.color === b.color && t.handles === b.handles)) {
        types.push({ color: b.color, handles: b.handles });
      }
    }
    const sum = data.buyerSummary || [];
    const truth = data.finish?.buyers || null;

    const maxByBuyer = {};
    for (const b of buyers) {
      const s = sum.find((x) => x.buyerId === b);
      const maxMean = Math.max(...bl.filter((x) => x.buyerId === b).map((x) => x.mean || 0), 1);
      maxByBuyer[b] = Math.max(s?.pmax || 0, maxMean);
    }

    let html = '<table><thead><tr><th>Тип робота</th>' + buyers.map((b) => `<th>${b}</th>`).join('') + '</tr></thead><tbody>';

    for (const ty of types) {
      html += `<tr><td><span class="sw" style="background:${ROBOT_DOT[ty.color] || '#999'}"></span>${typeName(ty)}</td>`;
      for (const b of buyers) {
        const row = bl.find((x) => x.buyerId === b && x.color === ty.color && x.handles === ty.handles);
        if (!row) {
          html += '<td>—</td>';
          continue;
        }
        const best = Math.max(...bl.filter((x) => x.buyerId === b).map((x) => x.mean));
        const isBest = row.mean === best;
        const pct = Math.max(4, Math.min(100, Math.round((row.mean / maxByBuyer[b]) * 100)));
        html += `<td class="${isBest ? 'best' : ''}">
          <div class="price-cell">
            <div class="price-top">
              <span class="p-num">${fmt(row.mean, 1)}${isBest ? '<span class="best-tag">TOP</span>' : ''}</span>
              <span class="p-rng">${fmt(row.low)}–${fmt(row.high)}</span>
            </div>
            <div class="price-bar"><i style="width:${pct}%"></i></div>
          </div>
        </td>`;
      }
      html += '</tr>';
    }

    html +=
      '<tr class="row-meta"><td><b>Образец по модели</b></td>' +
      buyers
        .map((b) => {
          const s = sum.find((x) => x.buyerId === b);
          return `<td>${s ? `${typeName(s.sample)} <span class="p-rng">${Math.round(s.confidence * 100)}%</span>` : '—'}</td>`;
        })
        .join('') +
      '</tr>';

    html +=
      '<tr class="row-meta"><td><b>Pmax / f по модели</b></td>' +
      buyers
        .map((b) => {
          const s = sum.find((x) => x.buyerId === b);
          return `<td class="mono">${s ? `${fmt(s.pmax, 1)} / ${fmt(s.f, 2)}` : '—'}</td>`;
        })
        .join('') +
      '</tr>';

    if (truth) {
      html +=
        '<tr class="row-meta"><td><b>Истинные параметры</b></td>' +
        buyers
          .map((b) => {
            const h = truth.find((x) => x.id === b);
            const s = sum.find((x) => x.buyerId === b);
            const okS = h && s && h.sample.color === s.sample.color && h.sample.handles === s.sample.handles;
            return `<td>${
              h
                ? `<span class="${okS ? 'ok' : 'no'}">${typeName(h.sample)}</span> <span class="p-rng">${fmt(h.pmax, 1)} / ${fmt(h.f, 2)}</span>`
                : '—'
            }</td>`;
          })
          .join('') +
        '</tr>';
    }

    $('beliefs').innerHTML = html + '</tbody></table>';
  }

  function getFilteredSales() {
    const all = (data?.sales || []).slice().reverse();
    return all.filter((r) => {
      if (filterBuyer && r.buyerId !== filterBuyer) return false;
      if (filterRobot && typeKey(r.props) !== filterRobot) return false;
      if (filterOutcome === 'sold' && r.outcome !== 'sold') return false;
      if (filterOutcome === 'refused' && r.outcome === 'sold') return false;
      return true;
    });
  }

  function syncSalesFilters() {
    const all = data?.sales || [];
    const buyers = [...new Set(all.map((r) => r.buyerId))].sort();
    const bKey = buyers.join('|');
    if (bKey !== lastBuyerOpts) {
      lastBuyerOpts = bKey;
      const sel = $('fBuyer');
      sel.innerHTML =
        '<option value="">Все покупатели</option>' +
        buyers.map((b) => `<option value="${b}">${b}</option>`).join('');
      if (buyers.includes(filterBuyer)) sel.value = filterBuyer;
      else filterBuyer = '';
    }

    const robotMap = new Map();
    for (const r of all) {
      if (r.props) robotMap.set(typeKey(r.props), typeName(r.props));
    }
    const rEntries = [...robotMap.entries()].sort((a, b) => a[1].localeCompare(b[1], 'ru'));
    const rKey = rEntries.map((x) => x[0]).join('|');
    if (rKey !== lastRobotOpts) {
      lastRobotOpts = rKey;
      const sel = $('fRobot');
      sel.innerHTML =
        '<option value="">Все типы роботов</option>' +
        rEntries.map(([k, label]) => `<option value="${k}">${label}</option>`).join('');
      if (robotMap.has(filterRobot)) sel.value = filterRobot;
      else filterRobot = '';
    }
  }

  function sales() {
    syncSalesFilters();
    const filtered = getFilteredSales();
    const total = (data?.sales || []).length;
    $('salesCount').textContent = filtered.length === total ? String(total) : `${filtered.length} / ${total}`;

    if (!filtered.length) {
      $('sales').innerHTML = '<p class="empty-note">Сделок по выбранным фильтрам пока нет.</p>';
      $('salesFoot').hidden = true;
      return;
    }

    const limit = 15;
    const shown = salesExpanded ? filtered : filtered.slice(0, limit);

    $('sales').innerHTML =
      '<table><thead><tr><th>Такт</th><th>Покупатель</th><th>Робот</th><th>Итог</th><th>Цена</th></tr></thead><tbody>' +
      shown
        .map(
          (r) =>
            `<tr>` +
            `<td class="mono">${r.t}</td>` +
            `<td class="mono">${r.buyerId}</td>` +
            `<td><span class="sw" style="background:${ROBOT_DOT[r.props?.color] || '#999'}"></span>${typeName(r.props)}</td>` +
            `<td><span class="${r.outcome === 'sold' ? 'pill-ok' : 'pill-no'}">${
              r.outcome === 'sold' ? 'ПРОДАН' : 'ОТКАЗ · ' + (WHY_RU[r.reason] || r.reason || '—')
            }</span></td>` +
            `<td class="mono">${r.price != null ? fmt(r.price, 2) : '—'}</td>` +
            `</tr>`
        )
        .join('') +
      '</tbody></table>';

    const foot = $('salesFoot');
    if (filtered.length > limit) {
      foot.hidden = false;
      $('toggleSalesBtn').textContent = salesExpanded
        ? 'Свернуть до 15'
        : `Показать все (${filtered.length})`;
    } else {
      foot.hidden = true;
    }
  }

  function exportSalesCsv() {
    const rows = getFilteredSales();
    if (!rows.length) return;
    const header = ['t', 'buyerId', 'robot', 'outcome', 'reason', 'price'];
    const lines = [
      header.join(';'),
      ...rows.map((r) => [
        r.t,
        r.buyerId,
        `"${typeName(r.props)}"`,
        r.outcome,
        r.reason || '',
        r.price != null ? String(r.price).replace('.', ',') : '',
      ].join(';')),
    ];
    const blob = new Blob(['\ufeff' + lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `sales-${data?.runId || 'run'}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  // ---------- Обновление ----------
  function drawAll() {
    if (!data) return;
    const max = Math.max(0, (data.series || []).length - 1);
    const slider = $('tick');
    slider.max = max;
    if ($('follow').checked && !playing) tick = max;
    tick = Math.min(tick, max);
    slider.value = tick;

    legends();
    kpis();
    if (activeView === 'overview') {
      drawCash();
      drawStorage();
      drawMachines();
      drawFlow();
    }
    snapshot();
    beliefs();
    sales();
  }

  function setTick(t) {
    tick = t;
    $('tick').value = t;
    if (activeView === 'overview') {
      drawCash();
      drawStorage();
      drawMachines();
      drawFlow();
    }
    snapshot();
  }

  function togglePlay() {
    if (playing) {
      clearInterval(playing);
      playing = null;
      $('playBtn').textContent = '▶';
      return;
    }
    if (!data || !data.series?.length) return;
    $('follow').checked = false;
    if (tick >= data.series.length - 1) tick = 0;
    $('playBtn').textContent = '❚❚';
    playing = setInterval(() => {
      if (tick >= data.series.length - 1) {
        clearInterval(playing);
        playing = null;
        $('playBtn').textContent = '▶';
        return;
      }
      setTick(tick + 2);
    }, 30);
  }

  // ---------- Подсказки графиков ----------
  const tickTip = (t, rows) => `<b>TAKT ${t}</b><br>` + rows.join('<br>');
  hoverable($('cCash'), () => frames.cash, (t) => {
    const p = data.series[t];
    return p && tickTip(t, [`деньги: <b>${fmt(p.cash, 1)}</b>`, `выручка: ${fmt(p.revenue)}`]);
  });
  hoverable($('cStorage'), () => frames.storage, (t) => {
    const p = data.series[t];
    if (!p) return '';
    const used = KIND.reduce((a, K) => a + (p.kinds?.[K.k] || 0), 0);
    return tickTip(
      t,
      KIND.slice()
        .reverse()
        .map((K) => `<span class="sw" style="background:${css(K.c)}"></span>${K.name}: <b>${p.kinds?.[K.k] || 0}</b>`)
        .concat([`занято ${used} из ${data.capacity}`])
    );
  });
  hoverable($('cFlow'), () => frames.flow, (t) => {
    const p = data.series[t];
    return (
      p &&
      tickTip(t, [
        `<span class="sw" style="background:${css('--cobalt')}"></span>выпущено: <b>${p.produced}</b>`,
        `<span class="sw" style="background:${css('--emerald')}"></span>продано: <b>${p.sold}</b>`,
      ])
    );
  });
  hoverable($('cMachines'), () => frames.machines, (t, y) => {
    const f = frames.machines;
    const i = Math.floor((y - f.pad.t) / f.rowH);
    const m = data.machines?.[i];
    if (!m) return '';
    const on = data.busy?.[m]?.[t];
    return tickTip(t, [`${m}: <b>${on ? 'работает' : 'простаивает'}</b>`, `загрузка: ${Math.round((data.util?.[m] || 0) * 100)}%`]);
  });

  // ---------- Опрос API ----------
  async function loadRuns() {
    try {
      const list = await (await fetch('/ui/runs')).json();
      lastSyncAt = Date.now();
      const sel = $('runSel');
      const cur = sel.value;
      const label = (r) =>
        `${r.source === 'local' ? 'симуляция' : 'арена/' + r.mode} · ${r.runId} · ${
          r.done ? 'прибыль ' + fmt(r.profit) : 't=' + r.t
        }`;
      sel.innerHTML = list.length
        ? list.map((r) => `<option value="${r.runId}">${label(r)}</option>`).join('')
        : '<option value="">— нет активных прогонов —</option>';
      if (cur && list.some((r) => r.runId === cur)) sel.value = cur;
      if (!selected && list.length) select(list[0].runId);
    } catch {}
  }

  async function loadRun() {
    if (!selected) return;
    const reqId = selected;
    try {
      const r = await fetch('/ui/runs/' + encodeURIComponent(reqId));
      if (!r.ok || reqId !== selected) return;
      data = await r.json();
      lastSyncAt = Date.now();
      $('hint').hidden = true;
      drawAll();
    } catch {}
  }

  function select(id) {
    selected = id;
    $('runSel').value = id;
    $('follow').checked = true;
    salesExpanded = false;
    loadRun();
  }

  // ---------- События ----------
  $('runSel').addEventListener('change', (e) => select(e.target.value));

  $('simBtn').addEventListener('click', async () => {
    const body = {
      seed: Number($('seed').value) || 1,
      strategy: $('strat').value,
      delayMs: Number($('speed').value),
    };
    const r = await (
      await fetch('/ui/simulate', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
    ).json();
    await loadRuns();
    select(r.runId);
  });

  $('tick').addEventListener('input', (e) => {
    $('follow').checked = false;
    setTick(Number(e.target.value));
  });

  $('playBtn').addEventListener('click', togglePlay);

  window.addEventListener('keydown', (e) => {
    if (!data || !data.series?.length) return;
    const tag = (e.target && e.target.tagName) || '';
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
    if (e.code === 'Space' && (activeView === 'overview' || activeView === 'floor')) {
      e.preventDefault();
      togglePlay();
    } else if (e.code === 'ArrowLeft') {
      $('follow').checked = false;
      setTick(Math.max(0, tick - 1));
    } else if (e.code === 'ArrowRight') {
      $('follow').checked = false;
      setTick(Math.min(data.series.length - 1, tick + 1));
    }
  });

  $('fBuyer').addEventListener('change', (e) => {
    filterBuyer = e.target.value;
    salesExpanded = false;
    sales();
  });

  $('fRobot').addEventListener('change', (e) => {
    filterRobot = e.target.value;
    salesExpanded = false;
    sales();
  });

  $('fOutcome').addEventListener('click', (e) => {
    const btn = e.target.closest('.seg');
    if (!btn) return;
    filterOutcome = btn.dataset.val || '';
    $('fOutcome').querySelectorAll('.seg').forEach((b) => b.classList.toggle('active', b === btn));
    salesExpanded = false;
    sales();
  });

  $('toggleSalesBtn').addEventListener('click', () => {
    salesExpanded = !salesExpanded;
    sales();
  });

  $('csvBtn').addEventListener('click', exportSalesCsv);

  window.addEventListener('resize', () => {
    if (data && activeView === 'overview') {
      drawCash();
      drawStorage();
      drawMachines();
      drawFlow();
    }
  });

  loadRuns();
  setInterval(loadRuns, 2000);
  setInterval(() => {
    if (data && data.done && data.runId === selected) return;
    loadRun();
  }, 600);
})();
