// Small DOM helpers: segmented controls, ranges with live fill, toggles, toasts, persistence.

export const $ = (id) => document.getElementById(id);

export function seg(el, options, value, onChange) {
  el.innerHTML = '';
  const buttons = options.map(([val, label]) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    b.dataset.value = val;
    b.addEventListener('click', () => { set(val); onChange(val); });
    el.appendChild(b);
    return b;
  });
  function set(v) { buttons.forEach((b) => b.classList.toggle('on', b.dataset.value === String(v))); }
  set(value);
  return { set };
}

export function fillRange(input) {
  const min = +input.min || 0, max = +input.max || 1;
  input.style.setProperty('--fill', `${((+input.value - min) / (max - min)) * 100}%`);
}

export function range(input, value, onInput, out, fmt = (v) => v) {
  input.value = value;
  fillRange(input);
  if (out) out.textContent = fmt(+input.value);
  input.addEventListener('input', () => {
    fillRange(input);
    if (out) out.textContent = fmt(+input.value);
    onInput(+input.value);
  });
  return {
    set(v) { input.value = v; fillRange(input); if (out) out.textContent = fmt(+input.value); },
  };
}

export function toggle(input, value, onChange) {
  input.checked = !!value;
  input.addEventListener('change', () => onChange(input.checked));
  return { set(v) { input.checked = !!v; } };
}

export function toast(msg, { err = false, ms = 3200 } = {}) {
  const host = $('toasts');
  while (host.children.length > 2) host.firstElementChild.remove();
  const d = document.createElement('div');
  d.className = 'toast' + (err ? ' err' : '');
  d.textContent = msg;
  host.appendChild(d);
  setTimeout(() => { d.classList.add('out'); setTimeout(() => d.remove(), 420); }, ms);
}

const KEY = 'visua.settings.v1';
export function loadSettings(defaults) {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) || '{}');
    const out = { ...defaults };
    for (const k in defaults) if (k in s && typeof s[k] === typeof defaults[k]) out[k] = s[k];
    return out;
  } catch (e) { return { ...defaults }; }
}
let saveTimer = 0;
export function saveSettings(settings, skip = []) {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    const o = {};
    for (const k in settings) if (!skip.includes(k)) o[k] = settings[k];
    try { localStorage.setItem(KEY, JSON.stringify(o)); } catch (e) { /* private mode */ }
  }, 300);
}
