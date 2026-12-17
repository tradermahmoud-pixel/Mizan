/* ميزان — كارت «تحديث البرنامج» في الإعدادات: النسخة الشغالة وآخر تحديث نزل من GitHub (شوف deploy.js). */
(function () {
  'use strict';
  const H = { 'X-Mizan': '1', 'Content-Type': 'application/json' };
  const when = t => new Date(t).toLocaleString('ar-EG-u-nu-latn', { timeZone: 'Africa/Cairo', weekday: 'long', day: 'numeric', month: 'numeric', hour: 'numeric', minute: '2-digit' });
  const ask = async (u, o) => { const r = await fetch(u, { credentials: 'same-origin', headers: H, ...(o || {}) }); if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); };
  async function load(el) {
    let d; try { d = await ask('/api/deploy'); } catch (e) { return; }
    if (!d.on) return; // مش على السيرفر المحلي
    const bad = (d.last && !d.last.ok) || d.stopped;
    el.hidden = false;
    el.innerHTML = `<h3>🔄 تحديث البرنامج ${bad ? '<span class="tag bad">التحديث متوقف</span>' : '<span class="tag ok">تلقائي</span>'}</h3>
      <p class="small muted" style="margin-top:0">أي تعديل على ميزان بينزل هنا لوحده خلال دقيقة تقريبًا.</p>
      <div class="row small" style="gap:18px;flex-wrap:wrap"><span>النسخة: <b class="num" dir="ltr">${esc(d.sha.slice(0, 7))}</b></span>${d.at ? `<span>نزلت: <b>${esc(when(d.at))}</b></span>` : ''}<button class="btn s" id="depGo">حدّث دلوقتي</button></div>
      ${d.stopped ? `<p class="small" style="color:var(--danger);margin:10px 0 0">برنامج التحديث على السيرفر واقف من ${esc(when(d.seen))}</p>` : d.last && !d.last.ok ? `<p class="small" style="color:var(--danger);margin:10px 0 0">${esc(when(d.last.at))} — ${esc(d.last.msg)}</p>` : ''}
      ${(d.others || []).length ? `<div class="tw" style="margin-top:12px"><table class="t"><thead><tr><th>باقي البرامج على السيرفر</th><th>النسخة</th><th>نزلت</th><th></th></tr></thead><tbody>${d.others.map(o => { const b = o.last && !o.last.ok; return `<tr><td>${esc(o.title)}${b ? `<div class="small" style="color:var(--danger)">${esc(when(o.last.at))} — ${esc(o.last.msg)}</div>` : ''}</td><td class="num" dir="ltr">${esc(o.sha.slice(0, 7))}</td><td class="small">${o.at ? esc(when(o.at)) : ''}</td><td>${b ? '<span class="tag bad">متوقف</span>' : '<span class="tag ok">تلقائي</span>'}</td></tr>`; }).join('')}</tbody></table></div>` : ''}`;
    el.querySelector('#depGo').onclick = async e => {
      const b = e.currentTarget; b.disabled = true; b.textContent = 'بيدوّر على تحديث…'; const t = Date.now();
      try { await ask('/api/deploy/check', { method: 'POST', body: '{}' }); } catch (x) {}
      for (let i = 0; i < 60; i++) {
        await new Promise(r => setTimeout(r, 2000));
        try { const n = await ask('/api/deploy'); if (n.last && n.last.at > t - 2000) { toast(n.last.msg, n.last.ok ? undefined : 'err'); break; } } catch (x) { /* بيعيد التشغيل */ }
      }
      if (el.isConnected) load(el);
    };
  }
  window.MZ_DEPLOY = { settingsCard: load };
})();
