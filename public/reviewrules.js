/* ميزان — قواعد المراجع الآلي (مشتركة بين السيرفر والعميل).
   بتفحص فاتورة بيع/شراء/مرتجع أو حركة خزينة وبترجّع قائمة بالقيم الشاذة.
   severity: 'err' = خطأ شبه مؤكد، 'warn' = مشبوه يستاهل مراجعة.
   ctx = { prod(pid) -> {name,cost,cons} | null, cfg } */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.MZ_RULES = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const num = v => { const n = +v; return Number.isFinite(n) ? n : 0; };
  const r2 = n => Math.round(num(n) * 100) / 100;

  const DEF = {
    qtyMax: 1000,     // كمية أكبر من كده مشبوهة (صفر زيادة)
    saleHighX: 3,     // سعر بيع أعلى من المستهلك بـ ×؟ = غلطة
    purDevX: 5,       // سعر شراء أبعد من التكلفة بـ ×؟ (أعلى أو أقل) = غلطة إدخال
    cashMax: 500000,  // مبلغ حركة خزينة أكبر من كده مشبوه
    minMarginPct: null, // اختياري: هامش ربح أقل من كده% تنبيه (null = مقفول)
  };
  // بداية المراجعة: أي مستند قبل اليوم ده قديم ومابيظهرش. بيتغيّر من إعدادات المراجع (settings.main.review.from)
  const START = '2026-12-16';
  const DRX = /^\d{4}-\d{2}-\d{2}$/;
  const startOf = rv => (rv && DRX.test(rv.from || '') ? rv.from : START);
  // وقت التسجيل → يومه بتوقيت القاهرة (ميزان بيسجّل UTC، وأورجا بتوقيت محلي من غير Z)
  const cairoDay = at => {
    const s = String(at || ''); if (!/Z$/.test(s)) return s.slice(0, 10);
    const d = new Date(s); if (isNaN(d)) return '';
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
  };
  /* يوم المستند في المراجعة، أو '' لو قديم. المستند اللي اتسجّل بعد البداية بتاريخ قديم بيتحسب بيوم تسجيله عشان مايعدّيش من غير مراجعة */
  const dayOf = (v, from) => {
    const st = from || START, d = String((v && v.date) || '').slice(0, 10);
    if (DRX.test(d) && d >= st) return d;
    const c = cairoDay(v && v.createdAt);
    return DRX.test(c) && c >= st ? c : '';
  };

  const SALE = new Set(['sale', 'sret']);
  const PUR = new Set(['purchase', 'pret']);
  const REVIEWED = new Set(['sale', 'purchase', 'sret', 'pret']); // الأنواع اللي بتتراجع بس

  // إجمالي الفاتورة بنفس منطق invTotals في العميل
  function totals(inv) {
    let sub = 0, costTot = 0;
    (inv.lines || []).forEach(l => {
      if (!l || !l.pid) return;
      const q = num(l.qty), eff = num(l.price) * (1 - num(l.disc) / 100);
      sub += q * eff;
      if (l.cost !== '' && l.cost != null) costTot += q * num(l.cost);
    });
    const after = sub - num(inv.discount);
    const tax = after * num(inv.taxRate) / 100;
    return { sub, after, total: after + tax, costTot };
  }

  function scanInvoice(inv, id, ctx) {
    const cfg = Object.assign({}, DEF, (ctx && ctx.cfg) || {});
    const prod = (ctx && ctx.prod) || (() => null);
    const out = [];
    if (!inv || !REVIEWED.has(inv.type) || !Array.isArray(inv.lines)) return out;
    const t = inv.type, isSale = SALE.has(t), isPur = PUR.has(t);
    const base = { refType: 'invoices', refId: id, invType: t, no: inv.no || '', party: inv.partyId || '', date: inv.date || '' };
    const push = (sev, code, msg, ex) => out.push(Object.assign({ sev, code, msg }, base, ex || {}));

    inv.lines.forEach((l, i) => {
      if (!l || !l.pid) return;
      const qty = num(l.qty), price = num(l.price), disc = num(l.disc);
      const eff = price * (1 - disc / 100);
      const cost = (l.cost !== '' && l.cost != null) ? num(l.cost) : null;
      const p = prod(l.pid) || {};
      const nm = p.name || l.pid;
      const lx = { line: i, pid: l.pid, pname: nm };
      if (qty <= 0) push('err', 'qty0', `كمية غير صالحة (${r2(qty)}) للصنف «${nm}»`, Object.assign({ val: qty }, lx));
      else if (qty > cfg.qtyMax) push('warn', 'qtybig', `كمية ضخمة (${r2(qty)}) للصنف «${nm}» — راجع لو فيه صفر زيادة`, Object.assign({ val: qty }, lx));
      if (disc < 0 || disc > 100) push('err', 'discline', `خصم سطر غير منطقي (${r2(disc)}%) للصنف «${nm}»`, Object.assign({ val: disc }, lx));
      if (isSale && eff <= 0) push('err', 'price0', `سعر بيع = ${r2(eff)} للصنف «${nm}»`, Object.assign({ val: eff }, lx));
      if (isPur && price <= 0) push('err', 'pprice0', `سعر شراء = ${r2(price)} للصنف «${nm}»`, Object.assign({ val: price }, lx));
      if (t === 'sale' && eff > 0 && cost > 0 && eff < cost)
        push('err', 'below', `بيع بخسارة: السعر ${r2(eff)} أقل من التكلفة ${r2(cost)} للصنف «${nm}»`, Object.assign({ val: eff, ref: cost }, lx));
      if (t === 'sale' && eff > 0 && num(p.cons) > 0 && eff / num(p.cons) >= cfg.saleHighX)
        push('warn', 'sdev', `سعر بيع (${r2(eff)}) أعلى بكتير من سعر المستهلك (${r2(p.cons)}) للصنف «${nm}» — راجع صفر زيادة`, Object.assign({ val: eff, ref: num(p.cons) }, lx));
      if (t === 'purchase' && price > 0 && num(p.cost) > 0) {
        const x = price / num(p.cost);
        if (x >= cfg.purDevX || x <= 1 / cfg.purDevX)
          push('warn', 'pdev', `سعر شراء (${r2(price)}) بعيد عن آخر تكلفة (${r2(p.cost)}) للصنف «${nm}» (×${r2(x)})`, Object.assign({ val: price, ref: num(p.cost) }, lx));
      }
    });

    const tt = totals(inv);
    const disc = num(inv.discount), paid = num(inv.paid);
    if (disc < 0) push('err', 'discneg', `خصم الفاتورة سالب (${r2(disc)})`, { val: disc });
    else if (disc > tt.sub && tt.sub > 0) push('warn', 'discbig', `خصم الفاتورة (${r2(disc)}) أكبر من الإجمالي (${r2(tt.sub)})`, { val: disc, ref: tt.sub });
    if (paid < 0) push('err', 'paidneg', `المدفوع سالب (${r2(paid)})`, { val: paid });
    else if (isSale && paid > tt.total + 0.5 && tt.total > 0) push('warn', 'overpaid', `المدفوع (${r2(paid)}) أكبر من إجمالي الفاتورة (${r2(tt.total)})`, { val: paid, ref: tt.total });
    if (t === 'sale' && tt.costTot > 0 && tt.after < tt.costTot) push('warn', 'invloss', `إجمالي البيع (${r2(tt.after)}) أقل من إجمالي التكلفة (${r2(tt.costTot)}) — الفاتورة خسرانة`, { val: tt.after, ref: tt.costTot });
    if (cfg.minMarginPct != null && t === 'sale' && tt.costTot > 0 && tt.after > 0) {
      const margin = (tt.after - tt.costTot) / tt.costTot * 100;
      if (margin < cfg.minMarginPct) push('warn', 'lowmargin', `هامش ربح منخفض (${r2(margin)}%) — أقل من الحد (${cfg.minMarginPct}%)`, { val: r2(margin), ref: cfg.minMarginPct });
    }
    return out;
  }

  function scanCash(cash, id, ctx) {
    const cfg = Object.assign({}, DEF, (ctx && ctx.cfg) || {});
    const out = [];
    if (!cash) return out;
    const amt = num(cash.amount);
    const base = { refType: 'cash', refId: id, no: '', party: cash.partyId || '', date: cash.date || '', safe: cash.safe || '', cashKind: cash.kind || '' };
    const push = (sev, code, msg, ex) => out.push(Object.assign({ sev, code, msg }, base, ex || {}));
    const det = (cash.category ? ' — ' + cash.category : '') + (cash.note ? ' — ' + cash.note : '');
    if (amt <= 0) push('err', 'cash0', `مبلغ حركة الخزينة غير صالح (${r2(amt)})${det}`, { val: amt });
    else if (amt > cfg.cashMax) push('warn', 'cashbig', `مبلغ حركة خزينة ضخم (${r2(amt)})${det}`, { val: amt });
    if (cash.kind === 'xfer' && cash.from && cash.to && cash.from === cash.to) push('err', 'xferself', `تحويل من الخزينة لنفسها`, {});
    return out;
  }

  // يفحص خريطة items (invId/cashId -> كائن) ويرجّع كل الشواذ
  function scanItems(col, items, ctx) {
    const out = [];
    if (!items || typeof items !== 'object') return out;
    const fn = col === 'x_cash' ? scanCash : (col === 'x_invoices' ? scanInvoice : null);
    if (!fn) return out;
    for (const [id, v] of Object.entries(items)) {
      if (!v || typeof v !== 'object') continue;
      for (const a of fn(v, id, ctx)) out.push(a);
    }
    return out;
  }

  return { DEF, START, startOf, dayOf, scanInvoice, scanCash, scanItems, REVIEWED };
});
