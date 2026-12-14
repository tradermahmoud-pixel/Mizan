/* ميزان — مؤشرات لوحة «برامجي»
   أرقام الرئيسية بتتحسب على الجهاز (محرك calc)، فأي جهاز مفتوح عليه ميزان بحساب مدير (تقارير + رؤية التكلفة)
   بيبعت نسخة منها للسيرفر كل دقيقة لو اتغيّرت (أو كل ٥ دقايق)، ولوحة «برامجي» بتقرا آخر نسخة من /hub-kpi. */
(function () {
  'use strict';
  if (!window.MZ_STANDALONE) return;
  const n0 = v => Math.round(+v || 0).toLocaleString('en-US');
  let last = '', lastAt = 0, off = false, lowN = null, lowAt = 0, busy = false;

  function ready() {
    try {
      return S.mode === 'cloud' && window.MZ && MZ.syncMs !== undefined && S.data.invoices && S.data.invoices.size > 0
        && can('reports') && can('seeCost');
    } catch (e) { return false; }
  }

  function build() {
    const R = calc(); const t = today(); const Z = { sales: 0, profit: 0, count: 0 };
    const d = R.daily[t] || Z, y = R.daily[addDays(t, -1)] || Z;
    const ym = t.slice(0, 7); let mS = 0, mP = 0;
    for (const k in R.daily) if (k.startsWith(ym)) { mS += R.daily[k].sales; mP += R.daily[k].profit; }
    const emps = L('employees').filter(e => !e.inactive); const att = L('attendance').filter(a => a.date === t);
    const present = att.filter(a => a.in && !a.out).length, came = att.filter(a => a.in).length;
    const rt = L('invoices').filter(i => i.type === 'sret' && i.date === t).reduce((a, i) => a + ((R.inv[i.id] && R.inv[i.id].total) || 0), 0);
    if (typeof shortages === 'function' && Date.now() - lowAt > 10 * 60e3) { lowAt = Date.now(); try { lowN = shortages().length; } catch (e) {} }
    const spark = []; for (let i = 13; i >= 0; i--) spark.push(Math.round((R.daily[addDays(t, -i)] || Z).sales));
    const stats = [
      { label: 'ربح اليوم', value: d.profit, fmt: 'money', tone: d.profit < 0 ? 'bad' : '', sub: `هامش ${d.sales ? Math.round(d.profit / d.sales * 100) : 0}%` },
      { label: 'مبيعات ' + ymLabel(ym), value: mS, fmt: 'money', sub: 'ربح الشهر ' + n0(mP) },
      { label: 'رصيد الخزينة', value: R.cash, fmt: 'money', tone: R.cash < 0 ? 'bad' : '', sub: 'كل الخزن' },
      { label: 'الحاضرون الآن', value: present, fmt: 'int', unit: '/ ' + emps.length, sub: 'حضر اليوم ' + came },
    ];
    if (lowN !== null) stats.push({ label: 'نواقص عليها طلب', value: lowN, fmt: 'int', unit: 'صنف', tone: lowN ? 'bad' : '', sub: 'اتباعت ورصيدها قليل' });
    try {
      const fl = window.MZ_FLOW && MZ_FLOW.counts ? MZ_FLOW.counts() : null;
      if (fl && fl.length) {
        const total = fl.reduce((s, x) => s + x[1], 0);
        stats.push({ label: 'أوردرات النهارده', value: total, fmt: 'int', sub: fl.filter(x => x[1] || x[2]).map(x => x[0] + ' ' + x[1]).join(' · ') });
      }
    } catch (e) {}
    return {
      hero: { label: 'مبيعات اليوم', value: d.sales, fmt: 'money', sub: `${d.count} فاتورة · أمس ${n0(y.sales)}${rt ? ' · مرتجع ' + n0(rt) : ''}` },
      stats, spark: { label: 'المبيعات — آخر ١٤ يوم', values: spark },
    };
  }

  async function tick() {
    if (off || busy || !ready()) return;
    busy = true;
    try {
      const snap = build(); const s = JSON.stringify(snap);
      if (s === last && Date.now() - lastAt < 5 * 60e3) return;
      const r = await fetch('/api/hub-snap', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-Mizan': '1' }, body: s });
      if (r.status === 403 || r.status === 404) { off = true; return; }
      if (r.ok) { last = s; lastAt = Date.now(); }
    } catch (e) {} finally { busy = false; }
  }
  setTimeout(tick, 15e3);
  setInterval(tick, 60e3);
})();
