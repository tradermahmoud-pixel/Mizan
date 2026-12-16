/* ميزان — شاشة المراجع الآلي.
   بتفحص فواتير البيع/الشراء/المرتجعات وحركات الخزينة بقواعد reviewrules، وتعرض القيم الشاذة يوم بيوم
   من تاريخ بداية المراجعة (settings.main.review.from) — اللي قبله قديم ومابيظهرش.
   المدير يقدر يفعّل التنبيهات الحيّة (اللي بتوصل له فورًا عند أي شذوذ جديد) ويظبط الحدود من نفس الشاشة. */
(function () {
  'use strict';
  const RULES = window.MZ_RULES; if (!RULES) return;
  const AR = {
    all: null, ver: '', filter: 'all', type: 'all', q: '',
    showDone: false, day: '', // '' = النهارده، 'all' = كل الأيام من البداية
    done: (function () { try { return JSON.parse(localStorage.getItem('mz_autorev_done') || '{}'); } catch (e) { return {}; } })(),
  };
  window.MZ_AR = AR;
  const saveDone = () => { try { localStorage.setItem('mz_autorev_done', JSON.stringify(AR.done)); } catch (e) {} };

  const cfg = () => { const r = (typeof settings === 'function' && settings().review) || {}; const o = {}; for (const k of Object.keys(RULES.DEF)) o[k] = (r[k] != null && r[k] !== '') ? +r[k] : RULES.DEF[k]; return { o, from: RULES.startOf(r), live: r.live === true, off: r.off === true }; };
  const prodOf = pid => { const p = (typeof G === 'function') && G('products', pid); if (!p) return null; const cons = (typeof consOf === 'function' ? +consOf(p) : 0) || +p.consumer || +p.price || 0; return { name: p.name, cost: +p.cost || 0, cons }; };
  const akey = a => a.refType + ':' + a.refId + ':' + a.code + ':' + (a.line != null ? a.line : '');

  function scan() {
    const c = cfg(); const ctx = { cfg: c.o, prod: prodOf };
    const out = [];
    for (const inv of (typeof L === 'function' ? L('invoices') : [])) { const day = inv && RULES.dayOf(inv, c.from); if (!day) continue; for (const a of RULES.scanInvoice(inv, inv.id, ctx)) { a.day = day; out.push(a); } }
    for (const ch of (typeof L === 'function' ? L('cash') : [])) { const day = ch && RULES.dayOf(ch, c.from); if (!day) continue; for (const a of RULES.scanCash(ch, ch.id, ctx)) { a.day = day; out.push(a); } }
    const sev = { err: 0, warn: 1 };
    out.sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : 0) || (sev[a.sev] - sev[b.sev]) || String(a.no).localeCompare(String(b.no)));
    return out;
  }
  const ensure = () => { const c = cfg(); const v = (typeof calcKey === 'function' ? calcKey() : '') + '|' + c.from + '|' + JSON.stringify(c.o); if (AR.all == null || AR.ver !== v) { AR.all = scan(); AR.ver = v; } return AR.all; };

  // فتح الفاتورة على السطر الغلط بالظبط وتحديده
  const hiLine = (id, line) => {
    if (location.hash !== '#/inv/' + id) location.hash = '#/inv/' + id;
    let n = 0; const iv = setInterval(() => {
      const el = document.querySelector('input[data-i="' + line + '"][data-f="qty"]');
      if (el) { clearInterval(iv); try { const tr = el.closest('tr'); if (tr) { tr.classList.add('recv-hit'); tr.scrollIntoView({ block: 'center', behavior: 'smooth' }); } el.focus({ preventScroll: true }); el.select(); } catch (e) {} }
      else if (++n > 40) clearInterval(iv);
    }, 70);
  };
  const openRef = a => { if (a.refType === 'cash') location.hash = '#/cash/' + a.refId; else if (a.line != null) hiLine(a.refId, a.line); else location.hash = '#/inv/' + a.refId; };
  const typeLbl = a => a.refType === 'cash' ? 'خزينة' : (a.invType === 'purchase' ? 'شراء' : a.invType === 'pret' ? 'مرتجع شراء' : a.invType === 'sret' ? 'مرتجع بيع' : 'بيع');
  // سطر تفاصيل إضافي (الطرف / الخزينة)
  const ctxLine = a => { const b = []; if (a.refType === 'cash' && a.safe && typeof safeName === 'function') { const s = safeName(a.safe); if (s && s !== '—') b.push('خزينة ' + s); } if (a.party && typeof partyName === 'function') { const pn = partyName(a.party); if (pn) b.push(pn); } return b.join(' · '); };

  const dayLbl = d => { const [y, m, n] = d.split('-').map(Number); return DAYS[new Date(y, m - 1, n).getDay()] + ' ' + n + '/' + m; };

  window.vAutoRev = function () {
    setTitle('المراجعة الآلية');
    const admin = !!(typeof S !== 'undefined' && S.isAdmin);
    const c = cfg();
    const all = ensure();
    const t0 = today() < c.from ? c.from : today();
    const day = AR.day === 'all' ? 'all' : (AR.day && AR.day >= c.from ? AR.day : t0);
    const isDone = a => !!AR.done[akey(a)];
    // اللي لسه ماتراجعش في كل يوم — عشان مفيش يوم فات يتنسي
    const left = {}; let leftAll = 0;
    for (const a of all) if (!isDone(a)) { left[a.day] = (left[a.day] || 0) + 1; leftAll++; }
    const inDay = all.filter(a => day === 'all' || a.day === day);
    const doneN = inDay.filter(isDone).length;
    const shown = inDay.filter(a => isDone(a) === AR.showDone);
    const nErr = shown.filter(a => a.sev === 'err').length, nWarn = shown.length - nErr;
    const others = Object.keys(left).filter(d => d !== day && d !== t0).sort().reverse();
    const q = (AR.q || '').trim();
    const list = shown.filter(a => {
      if (AR.filter === 'err' && a.sev !== 'err') return false;
      if (AR.filter === 'warn' && a.sev !== 'warn') return false;
      if (AR.type !== 'all') { const tt = a.refType === 'cash' ? 'cash' : (a.invType === 'purchase' || a.invType === 'pret' ? 'purchase' : 'sale'); if (tt !== AR.type) return false; }
      if (q && !((a.msg || '').includes(q) || String(a.no || '').includes(q) || (a.pname || '').includes(q))) return false;
      return true;
    });
    const liveBadge = c.off ? '<span class="tag">المراجع موقوف</span>' : c.live ? '<span class="tag ok">التنبيهات الحيّة مُفعّلة</span>' : '<span class="tag">وضع صامت (مراجعة بس)</span>';

    $('#view').innerHTML = `<div class="wrap">
      <div class="card" style="padding:16px;margin-bottom:12px">
        <div class="row" style="align-items:center;gap:8px;flex-wrap:wrap"><h2 style="margin:0">🔍 المراجعة الآلية</h2>${liveBadge}<span style="flex:1"></span>${admin ? `<button class="btn s" id="arCfg">⚙ إعدادات المراجع</button>` : ''}</div>
        <p class="small muted" style="margin:8px 0 0">المراجع الآلي بيفحص فواتير البيع والشراء والمرتجعات وحركات الخزينة يوم بيوم من <b>${dayLbl(c.from)}</b>، ويطلّع القيم الشاذة أو المش منطقية (بيع تحت التكلفة، كمية/سعر غلط، تكلفة بعيدة، مبلغ شاذ…). ${c.live ? 'التنبيهات بتوصل للمدير فورًا عند أي شذوذ جديد.' : 'دلوقتي في وضع صامت: الشواذ بتتعرض هنا بس من غير تنبيهات للمدير — فعّلها من الإعدادات لما تطمّن للحدود.'}</p>
        <div class="row" style="gap:6px;margin-top:12px;flex-wrap:wrap;align-items:center">
          <button class="btn s" id="arPrev" ${day === 'all' || day <= c.from ? 'disabled' : ''}>‹ اليوم السابق</button>
          <input class="in" type="date" id="arDay" aria-label="يوم المراجعة" style="width:150px" min="${c.from}" value="${day === 'all' ? '' : day}">
          <button class="btn s" id="arNext" ${day === 'all' || day >= t0 ? 'disabled' : ''}>اليوم التالي ›</button>
          <button class="btn s ${day === t0 ? 'p' : ''}" data-arday="">النهارده (${left[t0] || 0})</button>
          <button class="btn s ${day === 'all' ? 'p' : ''}" data-arday="all">كل الأيام (${leftAll})</button>
        </div>
        ${others.length ? `<div class="row small" style="gap:6px;margin-top:8px;flex-wrap:wrap;align-items:center"><span class="muted">أيام لسه فيها ملاحظات:</span>${others.slice(0, 14).map(d => `<button class="btn s" data-arday="${d}">${dayLbl(d)} (${left[d]})</button>`).join('')}${others.length > 14 ? `<span class="muted">و${others.length - 14} يوم أقدم</span>` : ''}</div>` : ''}
        <div class="row" style="gap:10px;margin-top:12px;flex-wrap:wrap;align-items:center">
          <div class="row" style="gap:4px"><button class="btn s ${AR.filter === 'all' ? 'p' : ''}" data-arf="all">الكل (${shown.length})</button><button class="btn s ${AR.filter === 'err' ? 'p' : ''}" data-arf="err">أخطاء (${nErr})</button><button class="btn s ${AR.filter === 'warn' ? 'p' : ''}" data-arf="warn">تحذيرات (${nWarn})</button></div>
          <label class="f" style="margin:0;flex:0 1 150px">النوع<select class="in" id="arType">
            <option value="all" ${AR.type === 'all' ? 'selected' : ''}>كل الأنواع</option>
            <option value="sale" ${AR.type === 'sale' ? 'selected' : ''}>بيع ومرتجعه</option>
            <option value="purchase" ${AR.type === 'purchase' ? 'selected' : ''}>شراء ومرتجعه</option>
            <option value="cash" ${AR.type === 'cash' ? 'selected' : ''}>خزينة</option>
          </select></label>
          <label class="f" style="margin:0;flex:1 1 180px">بحث (رقم فاتورة / صنف / نص)<input class="in" id="arQ" value="${esc(q)}" placeholder="اكتب ثم Enter"></label>
          <span style="flex:1"></span>
          <button class="btn s ${AR.showDone ? 'p' : ''}" id="arShowDone">${AR.showDone ? '✓ بيعرض المُراجَع' : 'إظهار المُراجَع' + (doneN ? ' (' + doneN + ')' : '')}</button>
          <button class="btn s" id="arRescan">↻ إعادة الفحص</button>
        </div>
      </div>
      <div class="tw"><table class="t"><thead><tr><th style="width:40px"></th><th style="width:85px">النوع</th><th style="width:55px">رقم</th><th style="width:92px">التاريخ</th><th>تفاصيل الملاحظة</th><th style="width:150px"></th></tr></thead><tbody>
        ${list.length ? list.slice(0, 500).map(a => { const k = akey(a); return `<tr>
          <td style="text-align:center">${a.sev === 'err' ? '<span class="tag bad" title="خطأ">✕</span>' : '<span class="tag" style="background:var(--gold,#b8860b);color:#fff" title="تحذير">!</span>'}</td>
          <td>${typeLbl(a)}</td>
          <td class="num">${esc(a.no || '')}</td>
          <td class="small num">${esc(a.date || '')}${a.day !== a.date ? `<div class="small muted">اتسجّل ${dayLbl(a.day)}</div>` : ''}</td>
          <td>${esc(a.msg || '')}${ctxLine(a) ? `<div class="small muted">${esc(ctxLine(a))}</div>` : ''}</td>
          <td><button class="btn s" data-aropen="${esc(k)}">فتح</button> <button class="btn s" data-ardone="${esc(k)}" title="${AR.showDone ? 'رجّعه للقائمة' : 'علّمه كمراجَع واشيله'}">${AR.showDone ? '↺' : '✓ مراجَع'}</button></td>
        </tr>`; }).join('') : `<tr><td colspan="6"><div class="empty" style="padding:34px"><b>مفيش ${AR.showDone ? 'ملاحظات مُراجَعة' : 'ملاحظات'} ${day === 'all' ? 'من ' + dayLbl(c.from) : day === t0 ? 'النهارده' : 'يوم ' + dayLbl(day)}</b>${AR.showDone ? '' : doneN ? 'كل الملاحظات اتراجعت 👍' : 'الفواتير وحركات الخزينة سليمة حسب القواعد الحالية 👍'}</div></td></tr>`}
      </tbody></table></div>
      ${list.length > 500 ? `<p class="small muted">بيظهر أول 500 من ${list.length}.</p>` : ''}
    </div>`;

    $$('[data-arf]').forEach(b => b.onclick = () => { AR.filter = b.dataset.arf; window.vAutoRev(); });
    const setDay = d => { AR.day = d === t0 ? '' : d; window.vAutoRev(); };
    $$('[data-arday]').forEach(b => b.onclick = () => setDay(b.dataset.arday));
    const dy = $('#arDay'); if (dy) dy.onchange = () => setDay(dy.value && dy.value < c.from ? c.from : dy.value);
    const pv = $('#arPrev'); if (pv) pv.onclick = () => setDay(addDays(day, -1));
    const nx = $('#arNext'); if (nx) nx.onclick = () => setDay(addDays(day, 1));
    const ty = $('#arType'); if (ty) ty.onchange = () => { AR.type = ty.value; window.vAutoRev(); };
    const qi = $('#arQ'); if (qi) qi.onkeydown = e => { if (e.key === 'Enter') { AR.q = qi.value; window.vAutoRev(); } };
    const sd = $('#arShowDone'); if (sd) sd.onclick = () => { AR.showDone = !AR.showDone; window.vAutoRev(); };
    const rs = $('#arRescan'); if (rs) rs.onclick = () => { AR.all = null; window.vAutoRev(); };
    const byKey = k => all.find(a => akey(a) === k);
    $$('[data-aropen]').forEach(b => b.onclick = () => { const a = byKey(b.dataset.aropen); if (a) openRef(a); });
    $$('[data-ardone]').forEach(b => b.onclick = () => { const k = b.dataset.ardone; if (AR.showDone) delete AR.done[k]; else AR.done[k] = Date.now(); saveDone(); window.vAutoRev(); });
    const cg = $('#arCfg'); if (cg) cg.onclick = openCfg;
  };

  function openCfg() {
    if (!(typeof S !== 'undefined' && S.isAdmin)) return;
    const r = (settings().review) || {};
    const v = k => (r[k] != null && r[k] !== '') ? r[k] : RULES.DEF[k];
    modal(`<h2 style="margin:0 0 4px">إعدادات المراجع الآلي</h2>
      <p class="small muted" style="margin:0 0 12px">التنبيهات الحيّة بتوصل للمالك والمديرين وأحمد عبد الرازق (نفس مستلمي تنبيه النقدية).</p>
      <label class="row" style="gap:8px;align-items:center;margin:0 0 6px"><input type="checkbox" id="arLive" ${r.live ? 'checked' : ''}> <span>تفعيل التنبيهات الحيّة للمدير (مطفي = وضع صامت للمراجعة بس)</span></label>
      <label class="row" style="gap:8px;align-items:center;margin:0 0 14px"><input type="checkbox" id="arOff" ${r.off ? 'checked' : ''}> <span>إيقاف المراجع تمامًا</span></label>
      <label class="f" style="margin-bottom:10px">المراجعة تبدأ من يوم (اللي قبله مابيظهرش)<input class="in" type="date" id="ar_from" value="${esc(RULES.startOf(r))}"></label>
      <div class="grid g2" style="gap:10px">
        <label class="f">كمية ضخمة أكبر من<input class="in n" id="ar_qtyMax" inputmode="decimal" value="${esc(v('qtyMax'))}"></label>
        <label class="f">سعر البيع أعلى من المستهلك بـ ×<input class="in n" id="ar_saleHighX" inputmode="decimal" value="${esc(v('saleHighX'))}"></label>
        <label class="f">سعر الشراء بعيد عن التكلفة بـ ×<input class="in n" id="ar_purDevX" inputmode="decimal" value="${esc(v('purDevX'))}"></label>
        <label class="f">مبلغ خزينة ضخم أكبر من<input class="in n" id="ar_cashMax" inputmode="decimal" value="${esc(v('cashMax'))}"></label>
      </div>
      <div class="row" style="justify-content:flex-end;gap:8px;margin-top:16px"><button class="btn s" id="arCancel">إلغاء</button><button class="btn p" id="arSave">حفظ</button></div>`);
    $('#arCancel').onclick = closeModal;
    $('#arSave').onclick = async () => {
      const num = id => { const el = $(id); const n = parseFloat(String(el && el.value || '').replace(/[^\d.]/g, '')); return isFinite(n) ? n : null; };
      const rev = { ...(settings().review || {}), live: $('#arLive').checked, off: $('#arOff').checked, from: $('#ar_from').value || RULES.startOf(settings().review) };
      for (const [k, id] of [['qtyMax', '#ar_qtyMax'], ['saleHighX', '#ar_saleHighX'], ['purDevX', '#ar_purDevX'], ['cashMax', '#ar_cashMax']]) { const n = num(id); if (n != null) rev[k] = n; }
      try { await put('settings', 'main', { ...settings(), review: rev }); AR.all = null; toast('اتحفظ ✓'); closeModal(); window.vAutoRev(); }
      catch (e) { toast('تعذّر الحفظ', 'err'); }
    };
  }
})();
