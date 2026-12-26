// Khảo sát hài lòng: hiện một lần cho mỗi đơn, ngay sau khi thanh toán thành công.
import { html, useState, Icon, Sheet, Spinner } from '/shared/lib.js';
import { api, local } from './store.js';

// Phải khớp với AGE_GROUPS ở server/services/feedback.js.
export const AGES = [['10-24', '10–24'], ['25-39', '25–39'], ['40-54', '40–54'], ['55-65', '55–65'], ['65+', 'Trên 65']];
const MAX = 500;
const ASKED = 'brg.c.surveyed'; // mã các đơn đã trả lời hoặc đã bỏ qua trên máy này
const asked = (id) => (local.get(ASKED, []) || []).includes(id);
const markAsked = (id) => { if (!asked(id)) local.set(ASKED, [...(local.get(ASKED, []) || []), id].slice(-50)); };

export function Survey({ tx, storeName }) {
  const [step, setStep] = useState(() => (tx.hasFeedback || asked(tx.id) ? 'closed' : 'ask'));
  const [satisfied, setSatisfied] = useState(null);
  const [age, setAge] = useState('');
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const close = () => { markAsked(tx.id); setStep('closed'); };
  const send = async () => {
    if (busy || satisfied === null) return;
    setBusy(true); setErr('');
    try {
      await api.post(`/transactions/${encodeURIComponent(tx.id)}/feedback`, { satisfied, ageGroup: age || undefined, comment: satisfied ? undefined : comment.trim() || undefined });
      markAsked(tx.id); setStep('thanks');
    } catch (e) { setErr(e.status === 0 ? 'Đang mất mạng nên chưa gửi được. Hãy thử lại hoặc bấm Bỏ qua.' : e.message); }
    finally { setBusy(false); }
  };
  if (step === 'closed') return null;
  if (step === 'thanks') return html`<${Sheet} onClose=${close}><div class="stack center" id="survey-thanks" style="align-items:center">
    <div class="ico-tile green lg"><${Icon} name="check"/></div><h2>Cảm ơn bạn đã góp ý</h2>
    <p class="muted">${satisfied ? `${storeName} rất vui được phục vụ bạn.` : `${storeName} sẽ xem nhận xét của bạn để phục vụ tốt hơn.`}</p>
    <button class="btn primary" onClick=${close}>Đóng</button></div><//>`;
  const face = (v, tone, icon, label) => html`<button type="button" class=${`face ${tone} ${satisfied === v ? 'on' : ''}`} aria-pressed=${satisfied === v} onClick=${() => setSatisfied(v)}><${Icon} name=${icon} size=${40}/>${label}</button>`;
  // Không đóng khi chạm ra ngoài: tránh mất nhận xét đang gõ. Khách không muốn trả lời thì bấm Bỏ qua.
  return html`<${Sheet}><div class="stack" id="survey" style="gap:14px">
    <h2 class="center">Bạn có hài lòng với cách phục vụ của <span style="color:var(--orange-ink)">${storeName}</span>?</h2>
    <div class="grid2">${face(true, 'ok', 'smile', 'Hài lòng')}${face(false, 'no', 'frown', 'Chưa hài lòng')}</div>
    ${satisfied === false && html`<div class="field"><label for="survey-comment">Siêu thị cần cải thiện điều gì? (không bắt buộc)</label>
      <textarea id="survey-comment" class="input" rows="3" maxlength=${MAX} value=${comment} onInput=${(e) => setComment(e.target.value)}></textarea>
      <div class="hint num" style="text-align:right">${comment.length}/${MAX}</div></div>`}
    <div class="field"><span class="label">Nhóm tuổi của bạn (không bắt buộc)</span>
      <div class="ages">${AGES.map(([id, label]) => html`<button type="button" key=${id} class=${`chip ${age === id ? 'on' : ''}`} aria-pressed=${age === id} onClick=${() => setAge(age === id ? '' : id)}>${label}</button>`)}</div></div>
    ${err && html`<div class="errtext" role="alert">${err}</div>`}
    <div class="stack" style="gap:4px"><button class="btn primary" disabled=${busy || satisfied === null} onClick=${send}>${busy ? html`<${Spinner} sm/>` : 'Gửi đánh giá'}</button>
      <button class="btn txt" disabled=${busy} onClick=${close}>Bỏ qua</button></div></div><//>`;
}
