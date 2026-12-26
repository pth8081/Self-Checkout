// Trang quản trị "Đánh giá khách hàng": kết quả khảo sát hài lòng sau thanh toán.
import { html, useState, useAsync, go, fmt, todayStr, saveBlob } from '/shared/lib.js';
import { api, PageHead, Tabs, Fold, Tile, Async, Empty, Icon, addDays, useBusy } from '/a/common.js';

const FIRST = 5; // số nhận xét hiện sẵn
const meter = (r) => html`<div class="meter" aria-hidden="true"><i style=${`width:${r.rate * 100}%`}></i></div>`;

export function Feedback({ me, stores }) {
  const chain = me.role === 'chain_admin';
  const [to, setTo] = useState(todayStr());
  const [from, setFrom] = useState(addDays(todayStr(), -6));
  const [sid, setSid] = useState('all');
  const [age, setAge] = useState('all');
  const [all, setAll] = useState(false);
  const qs = `from=${from}&to=${to}&age=${encodeURIComponent(age)}${chain ? `&storeId=${encodeURIComponent(sid)}` : ''}`;
  const st = useAsync(() => api.get(`/feedback?${qs}`), [qs]);
  const [busy, run] = useBusy();
  const quick = (n) => { setTo(todayStr()); setFrom(addDays(todayStr(), -(n - 1))); };
  const days = Math.round((new Date(to) - new Date(from)) / 86400_000) + 1;
  const exp = () => run(async () => { saveBlob(await api.download(`/feedback.csv?${qs}`), `danh-gia-${from}-${to}.csv`); }, 'Đã tải file đánh giá');
  const ages = st.data?.ages || [];
  return html`<div class="stack-lg"><${PageHead} title="Đánh giá khách hàng" sub=${chain ? 'Kết quả khảo sát sau thanh toán, toàn chuỗi hoặc từng chi nhánh' : 'Kết quả khảo sát sau thanh toán của chi nhánh'}>
      <button class="btn sm primary" disabled=${busy || !st.data?.totals.count} onClick=${exp}><${Icon} name="download" size=${18}/>Xuất Excel</button><//>
    <div class="card tight"><div class="toolbar">
      <div class="field"><label for="f-from">Từ ngày</label><input id="f-from" class="input" type="date" value=${from} max=${to} onChange=${(e) => e.target.value && setFrom(e.target.value)}/></div>
      <div class="field"><label for="f-to">Đến ngày</label><input id="f-to" class="input" type="date" value=${to} min=${from} onChange=${(e) => e.target.value && setTo(e.target.value)}/></div>
      <div class="chips"><button class=${`chip ${days === 7 && to === todayStr() ? 'on' : ''}`} onClick=${() => quick(7)}>7 ngày</button><button class=${`chip ${days === 30 && to === todayStr() ? 'on' : ''}`} onClick=${() => quick(30)}>30 ngày</button></div>
      ${chain && html`<div class="field"><label for="f-store">Chi nhánh</label><select id="f-store" class="input" value=${sid} onChange=${(e) => setSid(e.target.value)}><option value="all">Toàn chuỗi</option>${stores.map((s) => html`<option value=${s.id} key=${s.id}>${s.name}</option>`)}</select></div>`}
      <div class="field"><label for="f-age">Nhóm tuổi</label><select id="f-age" class="input" value=${age} onChange=${(e) => setAge(e.target.value)}><option value="all">Tất cả</option>${ages.map((a) => html`<option value=${a.id} key=${a.id}>${a.label}</option>`)}</select></div>
    </div></div>
    <${Async} state=${st}>${(d) => {
      if (!d.totals.count) return html`<div class="card"><${Empty} icon="smile" title="Chưa có đánh giá">Không có đánh giá nào khớp với bộ lọc đang chọn.<//></div>`;
      const shown = all ? d.comments : d.comments.slice(0, FIRST);
      return html`
      <div class="tiles"><${Tile} k="Tỷ lệ hài lòng" v=${fmt.pct(d.totals.rate)}/><${Tile} k="Lượt đánh giá" v=${fmt.num(d.totals.count)}/><${Tile} k="Chưa hài lòng" v=${fmt.num(d.totals.unsatisfied)}/><${Tile} k="Có nhận xét" v=${fmt.num(d.totals.comments)}/>
        ${d.totals.responseRate !== null && html`<${Tile} k="Đơn có đánh giá" v=${fmt.pct(d.totals.responseRate)}/>`}</div>
      <${Tabs} label="Đánh giá khách hàng" tabs=${[{ id: 'tong-hop', label: 'Tổng hợp', body: html`<div class=${chain ? 'two wide-l' : 'stack-lg'}>
        ${chain && html`<div class="card"><h2>Theo chi nhánh</h2><div class="tblwrap"><table class="tbl" id="fb-stores"><thead><tr><th>Chi nhánh</th><th class="r">Đánh giá</th><th class="r">Chưa hài lòng</th><th class="r">Tỷ lệ hài lòng</th></tr></thead>
          <tbody>${d.byStore.map((r) => html`<tr class="fold" key=${r.storeId}><td class="wrap"><b>${r.name}</b><${Fold} name=${r.name} sum=${html`<b>${fmt.pct(r.rate)}</b><span>${fmt.num(r.count)} đánh giá</span>`}/></td><td class="r">${fmt.num(r.count)}</td><td class="r">${fmt.num(r.unsatisfied)}</td><td class="r"><div class="meterrow">${meter(r)}<b>${fmt.pct(r.rate)}</b></div></td></tr>`)}</tbody>
          ${d.byStore.length > 1 && html`<tfoot class="desk-only"><tr><td>Toàn chuỗi</td><td class="r">${fmt.num(d.totals.count)}</td><td class="r">${fmt.num(d.totals.unsatisfied)}</td><td class="r">${fmt.pct(d.totals.rate)}</td></tr></tfoot>`}</table></div></div>`}
        <div class="card"><h2>Tỷ lệ hài lòng theo nhóm tuổi</h2><div class="agerows num" id="fb-ages">${d.byAge.map((r) => html`<div key=${r.id}><span>${r.label}</span>${meter(r)}<b>${fmt.pct(r.rate)}</b><span class="muted">${fmt.num(r.count)} lượt</span></div>`)}</div></div></div>` },
      { id: 'nhan-xet', label: 'Nhận xét', count: d.totals.comments, body: html`<div class="card"><div class="cardhead"><h2>Nhận xét của khách chưa hài lòng</h2>${d.totals.comments > shown.length && html`<span class="small muted">${fmt.num(shown.length)} mới nhất trong ${fmt.num(d.totals.comments)} nhận xét</span>`}</div>
        ${shown.length ? html`<div class="tblwrap"><table class="tbl" id="fb-comments"><thead><tr><th>Thời gian</th>${chain && html`<th>Chi nhánh</th>`}<th>Nhóm tuổi</th><th class="wrap">Nhận xét</th><th></th></tr></thead>
          <tbody>${shown.map((c) => html`<tr key=${c.transactionId}><td>${fmt.dateTime(c.at)}</td>${chain && html`<td>${c.storeName}</td>`}<td>${c.ageGroup}</td><td class="wrap" style="white-space:pre-line;overflow-wrap:anywhere">${c.comment}</td><td class="r"><button class="btn sm line" onClick=${() => go(`/transactions/${encodeURIComponent(c.transactionId)}`)}>Xem đơn</button></td></tr>`)}</tbody></table></div>` : html`<p class="muted small">Chưa có nhận xét nào.</p>`}
        ${d.comments.length > FIRST && html`<button class="btn txt" onClick=${() => setAll(!all)}>${all ? 'Thu gọn' : 'Xem thêm nhận xét'}</button>`}
        ${all && d.totals.comments > d.comments.length && html`<div class="hint center">Trang chỉ hiện ${d.comments.length} nhận xét mới nhất. Bấm Xuất Excel để xem đủ.</div>`}</div>` }]}/>`;
    }}<//></div>`;
}
