import { rpc } from './api.js?v=11';
import { $, pad, money, fmtDay, waLink, sleep, prefersReducedMotion } from './util.js?v=11';
import { settings, loadSettings, onSettings } from './settings.js?v=11';

const HOLD_MS = 9.8 * 60 * 1000; // margen bajo los 10 min del servidor
const STEPS = ['stepPick', 'stepClosed', 'stepForm', 'stepDone'];
let hold = null; // { n, token }
let timerId = 0;
let lastLeft = null;
let currentStep = 'stepPick';
let picking = false;

export async function loadWhatsapp() {
  return (await loadSettings()).whatsapp;
}

const showStep = (id) => {
  currentStep = id;
  for (const s of STEPS) $(`#${s}`).hidden = s !== id;
};

function syncPickButton() {
  $('#pickBtn').disabled = picking || settings.sales_open !== true || !lastLeft;
}

function renderSettings() {
  $('#factPrize').textContent = settings.prize ?? '—';
  $('#factDate').textContent = fmtDay(settings.draw_date);
  $('#factPrice').textContent = money(settings.price);
  $('#donePrice').textContent = money(settings.price);

  const hasAviso = Boolean(settings.aviso);
  $('#aviso').hidden = !hasAviso;
  $('#avisoText').textContent = hasAviso ? settings.aviso : '';

  if (settings.sales_open === false) {
    if (currentStep === 'stepPick') showStep('stepClosed');
    $('#pubLeft').textContent = 'Venta cerrada';
  } else if (settings.sales_open === true && currentStep === 'stepClosed') {
    showStep('stepPick');
  }

  if (lastLeft != null) updateProgress(lastLeft);
  else syncPickButton();
}

function updateProgress(left) {
  lastLeft = left;
  const total = Math.max(settings.total, left);
  $('#pubBar').style.width = `${((total - left) / total) * 100}%`;
  if (settings.sales_open === false) {
    $('#pubLeft').textContent = 'Venta cerrada';
  } else {
    $('#pubLeft').textContent = left
      ? `Quedan ${left} de ${total} boletos disponibles`
      : '¡Boletos agotados! Gracias por tu apoyo.';
  }
  syncPickButton();
}

export async function refreshPublic() {
  try {
    const [nums] = await Promise.all([rpc('available_numbers'), loadSettings()]);
    updateProgress(nums.length);
    return nums;
  } catch (e) {
    if (settings.sales_open !== false) $('#pubLeft').textContent = e.message;
    syncPickButton();
    return [];
  }
}

/** Muestra números al azar del pool y desacelera hasta detenerse en `final`. */
async function roll(pool, final) {
  const num = $('#slotNum');
  if (prefersReducedMotion() || pool.length < 2) { num.textContent = pad(final); return; }
  num.parentElement.classList.add('rolling');
  for (let delay = 40; delay < 330; delay *= 1.12) {
    num.textContent = pad(pool[(Math.random() * pool.length) | 0]);
    await sleep(delay);
  }
  num.parentElement.classList.remove('rolling');
  num.textContent = pad(final);
}

function startTimer() {
  const deadline = Date.now() + HOLD_MS;
  const tick = () => {
    const left = deadline - Date.now();
    if (left <= 0) {
      clearInterval(timerId);
      hold = null;
      resetPick('Tu número apartado venció. Vuelve a intentarlo para obtener otro.');
      return;
    }
    const s = Math.ceil(left / 1000);
    $('#holdTimer').textContent = `${String((s / 60) | 0).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
  };
  clearInterval(timerId);
  tick();
  timerId = setInterval(tick, 1000);
}

function showClosed() {
  clearInterval(timerId);
  hold = null;
  settings.sales_open = false;
  $('#buyForm').reset();
  $('#formMsg').textContent = '';
  $('#pickMsg').textContent = '';
  $('#pubLeft').textContent = 'Venta cerrada';
  showStep('stepClosed');
  syncPickButton();
}

function resetPick(msg = '') {
  clearInterval(timerId);
  hold = null;
  $('#slotNum').textContent = '???';
  $('#pickMsg').textContent = msg;
  $('#buyForm').reset();
  $('#formMsg').textContent = '';
  showStep(settings.sales_open === false ? 'stepClosed' : 'stepPick');
  refreshPublic();
}

async function onPick() {
  picking = true;
  syncPickButton();
  $('#pickMsg').textContent = '';
  try {
    const [pool, h] = await Promise.all([rpc('available_numbers'), rpc('hold_ticket')]);
    await roll(pool, h.n);
    hold = { n: h.n, token: h.token };
    await sleep(700);
    $('#formNum').textContent = pad(h.n);
    showStep('stepForm');
    startTimer();
    $('#buyForm').elements.nombre.focus();
  } catch (e) {
    $('#slotNum').textContent = '???';
    if (e.code === 'CERRADA') showClosed();
    else $('#pickMsg').textContent = e.message;
  } finally {
    picking = false;
    syncPickButton();
    refreshPublic();
  }
}

function buildMessage(n, nombre, tel) {
  return [
    '🎗️ *Rifa Solidaria*',
    `Hola, quiero comprar el boleto *#${pad(n)}*.`,
    `👤 Nombre: ${nombre}`,
    `📱 Teléfono: ${tel}`,
    `💵 Monto: ${money(settings.price)}`,
    '',
    'Por favor indícame cómo enviarte el comprobante de pago. ¡Gracias!',
  ].join('\n');
}

async function onSubmit(ev) {
  ev.preventDefault();
  const form = ev.currentTarget;
  const nombre = form.elements.nombre.value.trim().replace(/\s+/g, ' ');
  const tel = form.elements.telefono.value.replace(/\D/g, '');
  const msg = $('#formMsg');
  if (nombre.length < 2) { msg.textContent = 'Escribe tu nombre completo.'; return; }
  if (tel.length < 8 || tel.length > 15) { msg.textContent = 'Escribe un teléfono válido (8 a 15 dígitos).'; return; }
  if (!hold) { resetPick('Tu número apartado venció. Vuelve a intentarlo.'); return; }

  const submit = form.querySelector('[type="submit"]');
  submit.disabled = true;
  msg.textContent = '';
  try {
    const n = await rpc('confirm_ticket', { p_token: hold.token, p_nombre: nombre, p_tel: tel });
    clearInterval(timerId);
    hold = null;
    const to = settings.whatsapp ?? (await loadWhatsapp()) ?? '';
    const url = waLink(to, buildMessage(n, nombre, tel));
    $('#doneNum').textContent = pad(n);
    $('#waLink').href = url;
    showStep('stepDone');
    window.open(url, '_blank', 'noopener'); // si el navegador lo bloquea, queda el botón
  } catch (e) {
    if (e.code === 'CERRADA') {
      showClosed();
      refreshPublic();
    } else {
      msg.textContent = e.message;
      if (e.code === 'EXPIRADO') { clearInterval(timerId); hold = null; setTimeout(() => resetPick(e.message), 1500); }
    }
  } finally {
    submit.disabled = false;
  }
}

export function initBuy() {
  renderSettings();
  onSettings(renderSettings);
  $('#pickBtn').addEventListener('click', onPick);
  $('#buyForm').addEventListener('submit', onSubmit);
  $('#againBtn').addEventListener('click', () => resetPick());
  refreshPublic();
}
