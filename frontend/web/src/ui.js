// ui.js —— 极简 toast / confirm / progress 浮层 / 格式化

const ROOT = document.getElementById('uiRoot');

// ---------- Toast ----------

let toastEl = null;

function ensureToast() {
  if (toastEl) return toastEl;
  toastEl = document.createElement('div');
  Object.assign(toastEl.style, {
    position: 'absolute', top: '64px', right: '16px', zIndex: 9999,
    display: 'flex', flexDirection: 'column', gap: '8px',
    pointerEvents: 'none',
  });
  ROOT.appendChild(toastEl);
  return toastEl;
}

export function toast(message, type = 'info', duration = 2800) {
  const container = ensureToast();
  const el = document.createElement('div');
  const colorMap = { info: '#4FB3D9', success: '#3FBF7F', error: '#F2555A', warn: '#E9A23B' };
  Object.assign(el.style, {
    padding: '10px 14px', background: 'rgba(13,19,26,0.95)',
    border: `1px solid ${colorMap[type] || colorMap.info}`, color: '#D9E2EC',
    borderRadius: '4px', fontSize: '13px', maxWidth: '380px',
    boxShadow: '0 4px 12px rgba(0,0,0,0.4)', pointerEvents: 'auto',
    animation: 'fadeIn 150ms ease',
  });
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => {
    el.style.transition = 'opacity 150ms';
    el.style.opacity = '0';
    setTimeout(() => el.remove(), 160);
  }, duration);
}

// ---------- Confirm ----------

export function confirmDialog(title, body, confirmText = '确定', cancelText = '取消') {
  return new Promise((resolve) => {
    const mask = document.createElement('div');
    mask.dataset.dialog = 'confirm';
    Object.assign(mask.style, {
      position: 'absolute', inset: 0, zIndex: 9998,
      background: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center',
    });
    const box = document.createElement('div');
    Object.assign(box.style, {
      minWidth: '320px', background: '#0D131A', border: '1px solid #22303D',
      borderRadius: '6px', padding: '20px', boxShadow: '0 12px 32px rgba(0,0,0,0.5)',
      pointerEvents: 'auto',
    });
    const t = document.createElement('div');
    t.textContent = title;
    Object.assign(t.style, { fontSize: '14px', fontWeight: 600, color: '#D9E2EC', marginBottom: '10px' });
    const b = document.createElement('div');
    b.innerHTML = body;
    Object.assign(b.style, { fontSize: '13px', color: '#7C8B99', marginBottom: '20px', lineHeight: 1.6 });
    const actions = document.createElement('div');
    Object.assign(actions.style, { display: 'flex', justifyContent: 'flex-end', gap: '10px' });

    const mkBtn = (text, primary, onClick) => {
      const btn = document.createElement('button');
      btn.textContent = text;
      btn.dataset.action = primary ? 'confirm' : 'cancel';
      Object.assign(btn.style, {
        padding: '6px 14px', border: primary ? '1px solid #E9A23B' : '1px solid #22303D',
        background: primary ? 'rgba(233,162,59,0.15)' : '#141A22', color: '#D9E2EC',
        borderRadius: '4px', cursor: 'pointer', fontSize: '13px',
      });
      btn.addEventListener('click', () => { mask.remove(); resolve(primary); });
      actions.appendChild(btn);
      return btn;
    };

    mkBtn(cancelText, false);
    mkBtn(confirmText, true);

    box.appendChild(t); box.appendChild(b); box.appendChild(actions);
    mask.appendChild(box);
    ROOT.appendChild(mask);
  });
}

// ---------- 进度浮层 ----------

export function openProgressPanel() {
  const mask = document.createElement('div');
  mask.dataset.dialog = 'progress';
  Object.assign(mask.style, {
    position: 'absolute', inset: 0, zIndex: 9997,
    background: 'rgba(0,0,0,0.45)', display: 'flex', alignItems: 'center', justifyContent: 'center',
  });
  const box = document.createElement('div');
  Object.assign(box.style, {
    width: '480px', background: '#0D131A', border: '1px solid #22303D',
    borderRadius: '6px', padding: '22px', boxShadow: '0 12px 32px rgba(0,0,0,0.5)',
  });
  mask.appendChild(box);
  ROOT.appendChild(mask);
  return { mask, box };
}

// ---------- 格式化 ----------

export function fmtSize(n) {
  if (!isFinite(n)) return '-';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}

export function fmtDate(iso) {
  if (!iso) return '-';
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function fmtKm(v) { return v == null ? '-' : `${v.toFixed(2)} km`; }
export function fmtSqKm(v) { return v == null ? '-' : `${v.toFixed(1)} km²`; }
