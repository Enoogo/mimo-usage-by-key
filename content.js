/**
 * MiMo 用量按 API Key 分色 —— 小米 MiMo 开放平台「账单明细」(/console/usage) 页面增强
 *
 * 效果（类似 https://platform.deepseek.com/usage）：
 *   - 消费金额 / Token 消耗 / 请求次数 三张图，按 API Key 拆分成不同颜色的堆叠柱
 *   - 每张图上方显示彩色图例：API Key 名称 + 该时间段合计值
 *   - 保留原有"合计"折线；每张图带「按 API Key 分色」开关，可随时恢复原生视图
 *   - 与页面自身的筛选器联动（年/月、API Key 多选、模型筛选等，均跟随页面请求）
 *
 * 实现要点：
 *   - 以 MAIN world content script 运行，可直接访问页面 JS（React Fiber -> ECharts 实例）
 *   - Hook window.fetch，捕获页面自己发出的 /api/v1/usage/detail/list 响应（数据里带 apiKey 维度）
 *   - 拦截 ECharts 实例的 setOption：页面每次刷新图表时，把系列替换为"按 Key 分色"的系列
 *   - api-platform_ph 指纹会轮换，主动补拉数据时从 cookie 实时取
 */
(function () {
  'use strict';
  if (window.__mimoByKey) { window.__mimoByKey.scan(); window.__mimoByKey.applyAll(); return; }

  var PALETTE = ['#5470c8', '#ff994d', '#0ca8df', '#b6d634', '#fb628b', '#785db0', '#3fbe95', '#ffd10a', '#505372', '#f04438'];
  var PREF = 'mimoUsageByKey';

  var K = window.__mimoByKey = {
    __ver: '2.0.2',
    modeOn: localStorage.getItem(PREF) !== '0',
    names: {}, order: [], extras: [], colorOf: {},
    data: [], pending: {}, charts: []
  };

  // ---------- 请求指纹（会轮换，优先取 cookie） ----------
  function phQuery() {
    try {
      var m = /(?:^|;\s*)api-platform_ph="?([^";]+)"?/.exec(document.cookie);
      if (m) return '?api-platform_ph=' + encodeURIComponent(decodeURIComponent(m[1]));
    } catch (e) {}
    try {
      var ents = performance.getEntriesByType('resource').filter(function (e) { return /usage\/detail\/list\?/.test(e.name); });
      if (ents.length) { var u = ents[ents.length - 1].name; var i = u.indexOf('?'); if (i >= 0) return u.slice(i); }
    } catch (e) {}
    return '';
  }
  function detailUrl() { return '/api/v1/usage/detail/list' + phQuery(); }

  function pushData(bodyObj, rows) {
    if (!bodyObj || !Array.isArray(rows)) return;
    var key = null;
    try { key = JSON.stringify(bodyObj); } catch (e) { return; }
    var ex = K.data.find(function (d) { return d.key === key; });
    if (ex) { ex.rows = rows; ex.ts = Date.now(); }
    else { K.data.push({ key: key, bodyObj: bodyObj, rows: rows, ts: Date.now() }); if (K.data.length > 40) K.data.shift(); }
    K.applyAll();
  }

  // ---------- Hook 页面自己的用量请求 ----------
  var origFetch = window.fetch;
  window.fetch = function (input, init) {
    var url = '';
    try { url = typeof input === 'string' ? input : (input && input.url) || ''; } catch (e) {}
    var bodyObj = null;
    if (url.indexOf('/api/v1/usage/detail/list') !== -1) {
      var body = (init && init.body) || (input && input.body) || '';
      try { bodyObj = typeof body === 'string' && body ? JSON.parse(body) : null; } catch (e) {}
    }
    var p = origFetch.apply(this, arguments);
    if (bodyObj) {
      p.then(function (resp) {
        var c = null; try { c = resp.clone(); } catch (e) { return; }
        c.json().then(function (j) { if (j && j.code === 0) pushData(bodyObj, j.data); }).catch(function () {});
      }).catch(function () {});
    }
    return p;
  };

  // ---------- API Key 名称与配色（按 id 排序，颜色稳定） ----------
  function ensureColors() {
    var full = K.order.concat(K.extras.filter(function (e) { return K.order.indexOf(e) < 0; }).sort());
    full.forEach(function (k, i) { if (!K.colorOf[k]) K.colorOf[k] = PALETTE[i % PALETTE.length]; });
  }
  function displayName(k) {
    if (K.names[k]) return K.names[k];
    if (k === '其它' || k === 'other' || k === 'Others') return '其它';
    return k.length > 24 ? k.slice(0, 10) + '…' + k.slice(-6) : k;
  }
  function loadKeys() {
    return origFetch('/api/v1/apiKeys?withDeleted=true')
      .then(function (r) { return r.json(); })
      .then(function (j) {
        var list = (j.data || []).slice().sort(function (a, b) { return a.id - b.id; });
        K.order = list.map(function (k) { return k.redactedApiKey; });
        list.forEach(function (k) { K.names[k.redactedApiKey] = k.apiKeyName; });
        ensureColors();
        K.applyAll();
      })
      .catch(function () {});
  }

  // ---------- 时间粒度 / 指标识别 ----------
  function catsOf(base) {
    var xa = Array.isArray(base.xAxis) ? base.xAxis[0] : base.xAxis;
    return (xa && xa.data) || [];
  }
  function detectPeriod(cats) {
    var c0 = String((cats && cats[0]) || '');
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(c0);
    if (m) return { gran: 'day', year: +m[1], month: +m[2] };
    m = /^(\d{4})-(\d{2})$/.exec(c0);
    if (m) return { gran: 'month', year: +m[1] };
    var ym = c0.match(/(\d{4})/), mm = c0.match(/(\d{1,2})\s*月/);
    if (ym && mm) return { gran: 'day', year: +ym[1], month: +mm[1] };
    if (ym) return { gran: 'month', year: +ym[1] };
    return { gran: 'unknown', sample: c0 };
  }
  function bodyMatches(b, period) {
    if (!b || +b.year !== period.year) return false;
    if (period.gran === 'day') return +b.month === period.month;
    return b.month === undefined || b.month === null;
  }
  function detectMetric(base) {
    // stack 名是页面代码写死的，不随中英文界面变化，优先用它
    var stacks = (base.series || []).map(function (s) { return s.stack || ''; });
    if (stacks.indexOf('tokens') >= 0) return 'token';
    if (stacks.indexOf('amount') >= 0) return 'amount';
    if (stacks.indexOf('requests') >= 0) return 'request';
    var names = (base.series || []).map(function (s) { return s.name || ''; }).join('|');
    if (/Token/i.test(names)) return 'token';
    if (/消费|Amount|Cost|Consumption|Price|Billing/i.test(names)) return 'amount';
    if (/请求|Requests?/i.test(names)) return 'request';
    return null;
  }
  function nativeTotalOf(base) {
    var sum = 0;
    (base.series || []).forEach(function (s) { if (s.type === 'line' && Array.isArray(s.data)) s.data.forEach(function (v) { sum += Number(v) || 0; }); });
    if (!sum) (base.series || []).forEach(function (s) { if (Array.isArray(s.data)) s.data.forEach(function (v) { sum += Number(v) || 0; }); });
    return sum;
  }
  function rowValue(r, metric) {
    if (metric === 'amount') return Number(r.consumedAmount) || 0;
    if (metric === 'token') return Number(r.totalToken) || 0;
    return Number(r.requestCount) || 0;
  }
  // 在同一时间范围内可能有多份数据（不同筛选条件），用合计值最接近原图的一份
  function rowsFor(period, metric, nativeTotal) {
    var cands = K.data.filter(function (d) { return bodyMatches(d.bodyObj, period); });
    if (!cands.length) return null;
    if (cands.length === 1) return cands[0].rows;
    var best = cands[0].rows, bestDiff = Infinity;
    cands.forEach(function (d) {
      var s = 0; d.rows.forEach(function (r) { s += rowValue(r, metric); });
      var diff = Math.abs(s - nativeTotal);
      if (diff < bestDiff) { bestDiff = diff; best = d.rows; }
    });
    return best;
  }
  // 页面数据未到达（或脚本加载晚于页面首次请求）时，按同样的参数补拉一次
  function ensureFetch(period) {
    var body = period.gran === 'day' ? { year: period.year, month: period.month } : { year: period.year };
    var key = JSON.stringify(body);
    if (K.data.some(function (d) { return d.key === key; }) || K.pending[key]) return;
    K.pending[key] = true;
    setTimeout(function () {
      var done = function () { delete K.pending[key]; };
      if (K.data.some(function (d) { return d.key === key; })) { done(); return; }
      origFetch(detailUrl(), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
        .then(function (r) { return r.json(); })
        .then(function (j) { if (j && j.code === 0) pushData(body, j.data || []); })
        .catch(function () {})
        .then(done, done);
    }, 800);
  }

  // ---------- 组装"按 Key 分色"的图表配置 ----------
  function makeCatOf(cats) {
    return function (d) {
      if (!d) return null;
      if (cats.indexOf(d) >= 0) return d;
      for (var i = 0; i < cats.length; i++) { var c = cats[i]; if (c.indexOf(d) === 0 || d.indexOf(c) === 0) return c; }
      return null;
    };
  }
  function esc(s) {
    return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; });
  }
  // 悬浮窗（DeepSeek 风格）：日期 + 合计在顶部，下面按颜色逐行列出该天有用量的 API Key
  function makeTooltip(base, metric, colorByName) {
    var raw = Array.isArray(base.tooltip) ? base.tooltip[0] : base.tooltip;
    var tt = Object.assign({}, raw || {});
    // enterable:true —— ECharts 会写入 pointer-events:auto（而非 none），
    // 这样不再命中站点在窄屏(@media max-width:1023px)下隐藏 ECharts 悬浮窗的规则
    tt.enterable = true;
    tt.formatter = function (params) {
      var arr = Array.isArray(params) ? params : [params];
      if (!arr.length) return '';
      var label = arr[0].axisValueLabel != null ? arr[0].axisValueLabel : (arr[0].axisValue != null ? arr[0].axisValue : '');
      var rows = [], total = 0, hasLine = false;
      arr.forEach(function (p) {
        var v = Number(p.value) || 0;
        if (p.seriesType === 'line') { total = v; hasLine = true; return; }
        if (v > 0) rows.push({ si: p.seriesIndex, name: p.seriesName, color: colorByName[p.seriesName] || (typeof p.color === 'string' ? p.color : '#999'), v: v });
      });
      // 与柱子堆叠顺序一致：堆叠里越靠上（seriesIndex 越大）的 Key，在悬浮窗里排得越靠上
      rows.sort(function (a, b) { return (b.si || 0) - (a.si || 0); });
      if (!hasLine) arr.forEach(function (p) { if (p.seriesType !== 'line') total += Number(p.value) || 0; });
      var rowsHtml = rows.map(function (r) {
        return '<div style="display:flex;justify-content:space-between;align-items:center;gap:20px;font-size:12px;line-height:20px;font-variant-numeric:tabular-nums;color:#1d2129">'
          + '<span style="display:flex;align-items:center;gap:8px;min-width:0">'
          + '<i style="flex:none;width:12px;height:12px;border-radius:2px;background:' + r.color + '"></i>'
          + '<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + esc(r.name) + '</span></span>'
          + '<span style="font-weight:500;white-space:nowrap">' + fmt(r.v, metric) + '</span></div>';
      }).join('');
      return '<div style="background:#ffffff;border:0.5px solid rgba(255,255,255,1);border-radius:6px;padding:10px 14px;box-shadow:0 4px 16px rgba(0,0,0,.12);min-width:180px">'
        + '<div style="display:flex;justify-content:space-between;gap:24px;font-weight:600;font-size:12px;line-height:20px;color:#1d2129;font-variant-numeric:tabular-nums">'
        + '<span>' + esc(label) + '</span><span>' + fmt(total, metric) + '</span></div>'
        + (rowsHtml
          ? '<div style="display:flex;flex-direction:column;gap:4px;border-top:1px dashed #e5e6eb;margin-top:6px;padding-top:6px">' + rowsHtml + '</div>'
          : '')
        + '</div>';
    };
    return tt;
  }
  function buildOption(base, cats, metric, rows) {
    var catOf = makeCatOf(cats);
    var byKey = {};
    rows.forEach(function (r) {
      var ck = catOf(r.date); if (ck === null) return;
      var key = r.apiKey || '其它';
      if (K.order.indexOf(key) < 0 && K.extras.indexOf(key) < 0) { K.extras.push(key); ensureColors(); }
      byKey[key] = byKey[key] || {};
      byKey[key][ck] = (byKey[key][ck] || 0) + rowValue(r, metric);
    });
    var rank = function (k) { var i = K.order.indexOf(k); return i < 0 ? 500 + K.extras.indexOf(k) : i; };
    var keys = Object.keys(byKey).sort(function (a, b) { return rank(a) - rank(b) || a.localeCompare(b); });
    var barSeries = keys.map(function (k) {
      var agg = byKey[k];
      return { name: displayName(k), type: 'bar', stack: 'mimoByKey', barMaxWidth: 24,
        itemStyle: { color: K.colorOf[k] }, data: cats.map(function (c) { return agg[c] || 0; }) };
    });
    // 保留原图的"合计"折线
    var lineSeries = (base.series || []).filter(function (s) { return s.type === 'line'; }).map(function (s) {
      var idx = base.series.indexOf(s);
      var color = s.color || (Array.isArray(base.color) ? base.color[idx] : null);
      var clone = Object.assign({}, s);
      if (color) clone.color = color;
      return clone;
    });
    var legendItems = keys.map(function (k) {
      var total = 0; var agg = byKey[k];
      cats.forEach(function (c) { total += agg[c] || 0; });
      return { name: displayName(k), color: K.colorOf[k], total: total, metric: metric };
    }).filter(function (it) { return it.total > 0; });
    var colorByName = {};
    keys.forEach(function (k) { colorByName[displayName(k)] = K.colorOf[k]; });
    var option = Object.assign({}, base, { series: barSeries.concat(lineSeries) });
    option.tooltip = makeTooltip(base, metric, colorByName);
    return { option: option, legendItems: legendItems };
  }
  function fmt(v, metric) {
    if (metric === 'amount') return '¥' + (Math.round(v * 100) / 100).toFixed(2);
    return Number(v).toLocaleString('en-US', { maximumFractionDigits: 0 });
  }

  // ---------- 应用 ----------
  function applyChart(ch) {
    var base = ch.base;
    if (!base || !base.series) return;
    var cats = catsOf(base);
    var metric = detectMetric(base);
    if (!cats.length || !metric) return;
    var period = detectPeriod(cats);

    if (!K.modeOn || period.gran === 'unknown') {
      if (ch.applied !== 'native' || ch.appliedBase !== base) { ch.orig(nativeOption(base), true); ch.applied = 'native'; ch.appliedBase = base; }
      renderLegend(ch, [], metric);
      return;
    }
    var rows = rowsFor(period, metric, nativeTotalOf(base));
    if (!rows) {
      ensureFetch(period);
      if (ch.applied !== 'native' || ch.appliedBase !== base) { ch.orig(nativeOption(base), true); ch.applied = 'native'; ch.appliedBase = base; }
      renderLegend(ch, [], metric);
      return;
    }
    var built = buildOption(base, cats, metric, rows);
    if (ch.applied !== 'key' || ch.appliedBase !== base || ch.appliedRows !== rows) {
      ch.orig(built.option, true);
      ch.applied = 'key';
      ch.appliedBase = base;
      ch.appliedRows = rows;
    }
    renderLegend(ch, built.legendItems, metric);
  }
  function applyAll() {
    K.charts.forEach(function (ch) { if (ch.base) { try { applyChart(ch); } catch (e) { console.warn('[mimoByKey]', e); } } });
  }

  // ---------- 注入开关按钮 + 彩色图例 ----------
  var style = document.createElement('style');
  style.textContent = '.mimo-keybar{display:flex;flex-wrap:wrap;gap:6px 14px;align-items:center;padding:2px 0 8px;font-size:12px}'
    + '.mimo-keytoggle{border:1px solid #d9d9d9;background:#fff;color:#555;border-radius:14px;padding:2px 10px;font-size:12px;cursor:pointer;line-height:18px;font-family:inherit}'
    + '.mimo-keytoggle:hover{border-color:#5070dd;color:#5070dd}'
    + '.mimo-keytoggle.on{background:#5070dd;border-color:#5070dd;color:#fff}'
    + '.mimo-keylegend{display:flex;flex-wrap:wrap;gap:4px 12px;color:#4b5563;align-items:center}'
    + '.mimo-keylegend .it{display:inline-flex;align-items:center;gap:5px;white-space:nowrap}'
    + '.mimo-keylegend .lb{color:#9aa0a6}'
    + '.mimo-keylegend i{width:9px;height:9px;border-radius:2px;display:inline-block;flex:none}'
    + '.mimo-keylegend em{font-style:normal;color:#111;font-variant-numeric:tabular-nums}';
  document.head.appendChild(style);

  function ensureBar(ch) {
    if (ch.bar && document.body.contains(ch.bar)) return;
    var bar = document.createElement('div');
    bar.className = 'mimo-keybar';
    var btn = document.createElement('button');
    btn.className = 'mimo-keytoggle' + (K.modeOn ? ' on' : '');
    btn.textContent = '按 API Key 分色';
    btn.title = '切换：按 API Key 分颜色显示随时间的用量（DeepSeek 风格）';
    btn.addEventListener('click', function () {
      K.modeOn = !K.modeOn;
      localStorage.setItem(PREF, K.modeOn ? '1' : '0');
      document.querySelectorAll('.mimo-keytoggle').forEach(function (b) { b.classList.toggle('on', K.modeOn); });
      K.charts.forEach(function (c) { c.applied = null; });
      K.applyAll();
    });
    var leg = document.createElement('div');
    leg.className = 'mimo-keylegend';
    bar.appendChild(btn); bar.appendChild(leg);
    if (ch.el.parentNode) ch.el.parentNode.insertBefore(bar, ch.el);
    ch.bar = bar; ch.legEl = leg;
  }
  function renderLegend(ch, items, metric) {
    ensureBar(ch);
    if (!ch.legEl) return;
    ch.legEl.innerHTML = '<span class="it lb">API Key</span>' + items.map(function (it) {
      return '<span class="it"><i style="background:' + it.color + '"></i>' + it.name + '<em>' + fmt(it.total, it.metric) + '</em></span>';
    }).join('');
  }

  // ---------- 通过 React Fiber 拿到 ECharts 实例，包装 setOption ----------
  function resolveComp(el) {
    var fk = Object.keys(el).find(function (k) { return k.indexOf('__reactFiber') === 0; });
    if (!fk) return null;
    var p = el[fk];
    while (p) { if (p.stateNode && typeof p.stateNode === 'object' && p.stateNode.echarts && p.stateNode.ele) return p.stateNode; p = p.return; }
    return null;
  }
  function wrap(el, comp, inst) {
    var ch = { el: el, comp: comp, inst: inst, base: null, applied: null };
    ch.orig = inst.setOption.bind(inst);
    try { ch.base = inst.getOption(); } catch (e) {}
    inst.setOption = function (opt) {
      ch.base = opt;
      try { applyChart(ch); } catch (e) { console.warn('[mimoByKey]', e); }
    };
    el.__mimoCh = ch;
    K.charts.push(ch);
    ensureBar(ch);
    if (ch.base) { try { applyChart(ch); } catch (e) {} }
  }
  function scan() {
    if (location.pathname.indexOf('/console/usage') !== 0) return;
    document.querySelectorAll('.echarts-for-react').forEach(function (el) {
      var comp = resolveComp(el);
      if (!comp) return;
      var inst = null;
      try { inst = comp.echarts.getInstanceByDom(comp.ele); } catch (e) {}
      if (!inst) return;
      var cur = el.__mimoCh;
      if (cur && cur.inst === inst) return;
      if (cur) {
        K.charts = K.charts.filter(function (c) { return c !== cur; });
        if (cur.bar && cur.bar.parentNode) cur.bar.parentNode.removeChild(cur.bar);
        delete el.__mimoCh;
      }
      wrap(el, comp, inst);
    });
    K.charts = K.charts.filter(function (ch) { return document.body.contains(ch.el); });
    // 清理孤儿开关栏：图表节点被页面替换时，旧的开关栏会遗留在原容器里
    document.querySelectorAll('.mimo-keybar').forEach(function (b) {
      if (!K.charts.some(function (ch) { return ch.bar === b; }) && b.parentNode) b.parentNode.removeChild(b);
    });
  }

  var t = null;
  var mo = new MutationObserver(function () { clearTimeout(t); t = setTimeout(scan, 150); });
  mo.observe(document.body, { childList: true, subtree: true });
  setInterval(scan, 3000);
  setInterval(function () {
    K.charts.forEach(function (ch) { if (ch.applied === null && ch.base) { try { applyChart(ch); } catch (e) {} } });
  }, 2000);

  K.scan = scan;
  K.applyAll = applyAll;
  scan();
  loadKeys();
  applyAll();
  setTimeout(applyAll, 1200);
  setTimeout(applyAll, 3000);
})();
