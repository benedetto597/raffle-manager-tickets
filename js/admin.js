import { rpc } from './api.js?v=11';
import { $, el, pad, money, fmtDate, fmtDateSec, dayKey, waLink, toast, confirmDialog, reasonDialog } from './util.js?v=11';
import { drawWheel, spinTo, downloadWinner } from './wheel.js?v=11';
import { refreshPublic, loadWhatsapp } from './buy.js?v=11';
import { settings, loadSettings } from './settings.js?v=11';
import { downloadCsv } from './csv.js?v=11';

const LABEL = { disponible: 'Disponible', por_verificar: 'Por verificar', vendido: 'Vendido' };
const FILTERS = [['all', 'Todos'], ['por_verificar', 'Por verificar'], ['vendido', 'Vendidos'], ['disponible', 'Disponibles']];
const state = { pin: null, tickets: [], draws: [], filter: 'por_verificar', q: '', tab: 'list' };

const fmtPhone = (t) => (t?.length === 8 ? `${t.slice(0, 4)}-${t.slice(4)}` : t ?? '');
const waNumber = (t) => (t.length === 8 ? `504${t}` : t);
const activeDraws = () => state.draws.filter((d) => !d.anulado_at);
const isDrawn = () => state.draws.length > 0;

// ---------- Sesión ----------
function setView(admin) {
  $('#buyView').hidden = admin;
  $('#adminView').hidden = !admin;
  $('#adminBtn').hidden = admin;
  $('#logoutBtn').hidden = !admin;
  window.scrollTo(0, 0);
}

async function load() {
  const [data] = await Promise.all([rpc('admin_list', { p_pin: state.pin }), loadSettings()]);
  state.tickets = data.tickets;
  state.draws = data.draws ?? [];
  settings.total = data.tickets.length;
  render();
}

function logout() {
  state.pin = null;
  state.tickets = [];
  state.draws = [];
  $('#rows').replaceChildren();
  setView(false);
  refreshPublic();
}

async function guarded(fn) {
  try { await fn(); } catch (e) {
    toast(e.message, 'error');
    if (e.code === 'pin' || e.code === 'locked') logout();
  }
}

// ---------- Render ----------
function renderHeader() {
  const drawn = isDrawn();
  $('#saleBtn').disabled = drawn;
  const salesBtn = $('#salesBtn');
  if (drawn) {
    salesBtn.textContent = '🔒 Venta cerrada';
    salesBtn.disabled = true;
  } else {
    salesBtn.textContent = settings.sales_open === false ? '🔓 Abrir venta' : '🔒 Cerrar venta';
    salesBtn.disabled = settings.sales_open === null;
  }
}

function render() {
  renderHeader();
  renderChips();
  renderRows();
  if (state.tab === 'dash') renderDash();
  if (state.tab === 'draw') renderDraw();
}

function counts() {
  const c = { all: state.tickets.length, disponible: 0, por_verificar: 0, vendido: 0 };
  for (const t of state.tickets) c[t.status]++;
  return c;
}

function renderChips() {
  const c = counts();
  $('#chips').replaceChildren(...FILTERS.map(([key, label]) => el('button', {
    class: 'chip', type: 'button', 'aria-pressed': String(state.filter === key),
    text: `${label} (${c[key]})`,
    onclick: () => { state.filter = key; renderChips(); renderRows(); },
  })));
}

function actionBtn(label, cls, n, status, confirm) {
  return el('button', {
    class: `btn btn--xs ${cls}`, type: 'button', text: label,
    onclick: (ev) => guarded(async () => {
      const btn = ev.currentTarget;
      if (confirm && !(await confirmDialog(...confirm))) return;
      btn.disabled = true;
      await rpc('admin_set_status', { p_pin: state.pin, p_n: n, p_status: status });
      toast(`Boleto #${pad(n)} → ${LABEL[status]}`, 'ok');
      await load();
    }),
  });
}

function renderRows() {
  const q = state.q.toLowerCase();
  const qDigits = q.replace(/\D/g, '');
  const list = state.tickets.filter((t) =>
    (state.filter === 'all' || t.status === state.filter) &&
    (!q || String(t.n) === q.replace(/^#?0*/, '') || t.nombre?.toLowerCase().includes(q) ||
      t.cuenta_pago?.toLowerCase().includes(q) ||
      (qDigits.length >= 3 && t.telefono?.includes(qDigits))));

  const drawn = isDrawn();
  const frag = document.createDocumentFragment();
  for (const t of list) {
    const acts = el('div', { class: 'acts' });
    if (t.status === 'por_verificar') {
      if (!drawn) {
        acts.append(el('button', { class: 'btn btn--xs btn--primary', type: 'button', text: '✓ Verificar pago', onclick: () => openVerify(t) }));
      }
      const who = t.nombre ? `de ${t.nombre}` : 'del comprador';
      acts.append(actionBtn('Liberar', 'btn--ghost', t.n, 'disponible',
        [`Liberar boleto #${pad(t.n)}`, `El boleto volverá a estar disponible y se borrarán los datos ${who}.`, 'Liberar']));
    } else if (t.status === 'vendido') {
      if (!drawn) {
        acts.append(el('button', {
          class: 'btn btn--xs btn--ghost', type: 'button', text: '↩ Por verificar',
          onclick: (ev) => guarded(async () => {
            const btn = ev.currentTarget;
            const motivo = await reasonDialog(
              `Revertir boleto #${pad(t.n)}`,
              'El boleto volverá a "Por verificar" y el motivo quedará registrado.',
              'Revertir',
            );
            if (!motivo) return;
            btn.disabled = true;
            await rpc('admin_set_status', { p_pin: state.pin, p_n: t.n, p_status: 'por_verificar', p_motivo: motivo });
            toast(`Boleto #${pad(t.n)} → ${LABEL.por_verificar}`, 'ok');
            await load();
          }),
        }));
      }
    } else if (!drawn) {
      acts.append(el('button', { class: 'btn btn--xs btn--ghost', type: 'button', text: '➕ Vender', onclick: () => openSale(t.n) }));
    }
    const phone = t.telefono
      ? el('a', {
        href: waLink(waNumber(t.telefono), `Hola${t.nombre ? ` ${t.nombre}` : ''}, te escribo por tu boleto #${pad(t.n)} de la Rifa Solidaria.`),
        target: '_blank', rel: 'noopener noreferrer', text: fmtPhone(t.telefono),
      })
      : '—';
    const empty = (v) => (v ? null : 'is-empty'); // en móvil se ocultan campos vacíos
    frag.append(el('tr', {},
      el('td', { text: `#${pad(t.n)}` }),
      el('td', {}, el('span', { class: `badge badge--${t.status}`, text: LABEL[t.status] })),
      el('td', { 'data-label': 'Nombre', class: empty(t.nombre), text: t.nombre ?? '—' }),
      el('td', { 'data-label': 'Teléfono', class: empty(t.telefono) }, phone),
      el('td', { 'data-label': 'Apartado', class: empty(t.reservado_at), text: fmtDate(t.reservado_at) }),
      el('td', { 'data-label': 'Vendido', class: empty(t.vendido_at), text: fmtDate(t.vendido_at) }),
      el('td', { 'data-label': 'Cuenta de pago', class: empty(t.cuenta_pago), text: t.cuenta_pago ?? '—' }),
      el('td', { class: acts.childElementCount ? null : 'is-empty' }, acts),
    ));
  }
  $('#rows').replaceChildren(frag);
  $('#emptyRows').hidden = list.length > 0;
}

function renderDash() {
  const c = counts();
  const kpi = (label, value, sub, cls = '') =>
    el('div', { class: `kpi ${cls}` }, el('small', { text: label }), el('strong', { text: value }), el('span', { class: 'muted', text: sub }));
  $('#kpis').replaceChildren(
    kpi('Vendidos', c.vendido, money(c.vendido * settings.price), 'kpi--ok'),
    kpi('Por verificar', c.por_verificar, money(c.por_verificar * settings.price), 'kpi--warn'),
    kpi('Disponibles', c.disponible, `de ${settings.total}`),
    kpi('Total apartado', c.vendido + c.por_verificar, `${Math.round(((c.vendido + c.por_verificar) / settings.total) * 100)}% de los boletos`),
  );
  const got = c.vendido * settings.price;
  $('#goalBar').style.width = `${Math.min(100, (got / settings.goal) * 100)}%`;
  $('#goalTxt').textContent = `${money(got)} verificados de ${money(settings.goal)} (${Math.round((got / settings.goal) * 100)}%) · ${money(c.por_verificar * settings.price)} por verificar`;

  const byDay = new Map();
  for (const t of state.tickets) if (t.reservado_at) { const k = dayKey(t.reservado_at); byDay.set(k, (byDay.get(k) ?? 0) + 1); }
  const days = [...byDay].sort(([a], [b]) => a.localeCompare(b));
  const max = Math.max(1, ...byDay.values());
  const dayFmt = new Intl.DateTimeFormat('es-HN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
  $('#daysChart').replaceChildren(...(days.length ? days.map(([k, v]) => el('div', { class: `day ${v === max ? 'day--top' : ''}` },
    el('span', { text: dayFmt.format(new Date(`${k}T12:00:00Z`)) }),
    el('div', { class: 'day__bar', style: `width:${(v / max) * 100}%` }),
    el('b', { text: v }),
  )) : [el('p', { class: 'muted', text: 'Aún no hay ventas registradas.' })]));

  const recent = state.tickets.filter((t) => t.reservado_at).sort((a, b) => b.reservado_at.localeCompare(a.reservado_at)).slice(0, 8);
  $('#recent').replaceChildren(...(recent.length ? recent.map((t) => el('li', {},
    el('span', { text: `#${pad(t.n)} · ${t.nombre ?? '—'}` }),
    el('span', { class: `badge badge--${t.status}`, text: `${LABEL[t.status]} · ${fmtDate(t.reservado_at)}` }),
  )) : [el('li', { class: 'muted', text: 'Sin movimientos.' })]));
}

const soldNums = () => state.tickets.filter((t) => t.status === 'vendido').map((t) => t.n);

function showWinner(d) {
  $('#winnerBox').hidden = !d;
  if (!d) return;
  $('#winNum').textContent = pad(d.n);
  $('#winName').textContent = d.nombre ?? '—';
  $('#winPhone').textContent = d.telefono ? fmtPhone(d.telefono) : '—';
  $('#winDate').textContent = `Sorteo realizado: ${fmtDate(d.drawn_at)}`;
}

function renderDrawHistory(active) {
  const box = $('#drawHistory');
  box.hidden = state.draws.length === 0;
  if (box.hidden) {
    $('#drawHistoryList').replaceChildren();
    return;
  }
  const unresolved = active.length > 1;
  const items = [...state.draws].reverse().map((d) => {
    const badge = d.anulado_at
      ? el('span', { class: 'badge badge--anulado', text: 'Anulado' })
      : unresolved
        ? el('span', { class: 'badge badge--pendiente', text: 'Sin resolver' })
        : el('span', { class: 'badge badge--vigente', text: 'Vigente' });
    const parts = [fmtDateSec(d.drawn_at)];
    if (d.participantes != null) parts.push(`${d.participantes} participantes`);
    const children = [
      el('div', { class: 'history__top' },
        el('strong', { text: `#${pad(d.n)} · ${d.nombre ?? '—'}` }),
        badge,
      ),
      el('p', { class: 'history__meta', text: parts.join(' · ') }),
    ];
    if (d.anulado_at) {
      children.push(el('p', { class: 'history__reason', text: `Motivo: ${d.anulado_motivo ?? '—'}` }));
    } else if (unresolved) {
      children.push(el('div', { class: 'acts' }, el('button', {
        class: 'btn btn--xs btn--ghost',
        type: 'button',
        text: 'Anular',
        onclick: (ev) => guarded(async () => {
          const btn = ev.currentTarget;
          const motivo = await reasonDialog(
            `Anular sorteo #${pad(d.n)}`,
            'Este sorteo quedará anulado en el historial y el motivo se guardará.',
            'Anular sorteo',
          );
          if (!motivo) return;
          btn.disabled = true;
          await rpc('admin_void_draw', { p_pin: state.pin, p_id: d.id, p_motivo: motivo });
          toast(`Sorteo #${pad(d.n)} anulado.`, 'ok');
          await load();
        }),
      })));
    }
    return el('li', { class: 'history__item' }, ...children);
  });
  $('#drawHistoryList').replaceChildren(...items);
}

function renderDraw() {
  const nums = soldNums();
  const drawn = isDrawn();
  const active = activeDraws();
  drawWheel($('#wheel'), nums);
  $('#drawInfo').textContent = `${nums.length} boleto(s) vendido(s) participan.`;

  const spinBtn = $('#spinBtn');
  spinBtn.textContent = drawn ? '🔁 Repetir sorteo' : '🎡 Girar ruleta';
  spinBtn.classList.toggle('btn--ghost', drawn);
  spinBtn.classList.toggle('btn--primary', !drawn);
  spinBtn.disabled = nums.length === 0;

  const warn = $('#drawWarn');
  if (active.length > 1) {
    warn.hidden = false;
    warn.textContent = `Hay ${active.length} sorteos sin anular. Decide cuál vale y anula los demás con su motivo.`;
    showWinner(null);
  } else {
    warn.hidden = true;
    showWinner(active[0] ?? null);
  }
  renderDrawHistory(active);
}

async function spin() {
  const drawn = isDrawn();
  let motivo = null;
  if (drawn) {
    motivo = await reasonDialog(
      'Repetir sorteo',
      'El sorteo vigente quedará anulado y el motivo se guardará en el historial.',
      'Repetir sorteo',
    );
    if (!motivo) return;
  } else {
    const c = counts();
    const extra = c.por_verificar ? ` Quedan fuera ${c.por_verificar} por verificar.` : '';
    const ok = await confirmDialog(
      'Realizar sorteo',
      `Solo se sortea una vez y la venta se cierra. Participan ${c.vendido} boletos vendidos.${extra}`,
      'Girar ruleta',
    );
    if (!ok) return;
  }

  const btn = $('#spinBtn');
  btn.disabled = true;
  $('#winnerBox').hidden = true;
  let ok = false;
  await guarded(async () => {
    const args = motivo ? { p_pin: state.pin, p_motivo: motivo } : { p_pin: state.pin };
    let r;
    try {
      r = await rpc('admin_draw', args);
    } catch (e) {
      if (!drawn && e.code === 'MOTIVO') {
        toast('Ya hay un sorteo registrado. Revisa el historial antes de repetirlo.', 'error');
        await load();
        ok = true;
        return;
      }
      throw e;
    }
    await spinTo($('#wheel'), r.pool, r.n);
    await load();
    ok = true;
    if (!$('#winnerBox').hidden) $('#winnerBox').scrollIntoView({ behavior: 'smooth', block: 'center' });
  });
  if (!ok && state.pin) renderDraw();
}

function selectTab(tab) {
  state.tab = tab;
  for (const b of document.querySelectorAll('.tab')) b.setAttribute('aria-selected', String(b.dataset.tab === tab));
  for (const t of ['list', 'dash', 'draw']) $(`#tab-${t}`).hidden = t !== tab;
  render();
}

// ---------- Diálogos ----------
function bindDialog(dlg) {
  dlg.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => dlg.close()));
}

async function onLogin(ev) {
  ev.preventDefault();
  const pin = $('#pinInput').value.trim();
  const msg = $('#pinMsg');
  if (!/^\d{6}$/.test(pin)) { msg.textContent = 'El PIN debe tener 6 dígitos.'; return; }
  const btn = ev.currentTarget.querySelector('[type="submit"]');
  btn.disabled = true;
  try {
    state.pin = pin;
    await load();
    $('#pinDlg').close();
    setView(true);
    selectTab('list');
  } catch (e) {
    state.pin = null;
    msg.textContent = e.message;
  } finally {
    btn.disabled = false;
    $('#pinInput').value = '';
  }
}

async function onChangePin(ev) {
  ev.preventDefault();
  const f = ev.currentTarget;
  const p1 = f.elements.p1.value, p2 = f.elements.p2.value;
  const msg = $('#changePinMsg');
  if (!/^\d{6}$/.test(p1)) { msg.textContent = 'El PIN debe tener exactamente 6 dígitos.'; return; }
  if (p1 !== p2) { msg.textContent = 'Los PIN no coinciden.'; return; }
  try {
    await rpc('admin_change_pin', { p_pin: state.pin, p_new: p1 });
    state.pin = p1;
    f.reset();
    $('#changePinDlg').close();
    toast('PIN actualizado correctamente.', 'ok');
  } catch (e) {
    msg.textContent = e.message;
    if (e.code === 'pin' || e.code === 'locked') { $('#changePinDlg').close(); logout(); }
  }
}

async function onSaveWhatsapp(ev) {
  ev.preventDefault();
  const f = ev.currentTarget;
  const v = f.elements.wa.value.replace(/\D/g, '');
  const msg = $('#waMsg');
  if (v.length < 8 || v.length > 15) { msg.textContent = 'Número inválido (8 a 15 dígitos, con código de país).'; return; }
  try {
    await rpc('admin_set_whatsapp', { p_pin: state.pin, p_whatsapp: v });
    await loadWhatsapp();
    $('#waDlg').close();
    toast('WhatsApp actualizado.', 'ok');
  } catch (e) {
    msg.textContent = e.message;
    if (e.code === 'pin' || e.code === 'locked') { $('#waDlg').close(); logout(); }
  }
}

async function onToggleSales() {
  if (isDrawn()) return;
  const nextOpen = settings.sales_open === false;
  const ok = await confirmDialog(
    nextOpen ? 'Abrir venta' : 'Cerrar venta',
    nextOpen
      ? 'La página pública volverá a permitir obtener boletos al azar.'
      : 'Ya no se podrán obtener boletos nuevos desde la página pública. Aún podrás verificar pagos y registrar ventas manuales.',
    nextOpen ? 'Abrir venta' : 'Cerrar venta',
  );
  if (!ok) return;
  $('#salesBtn').disabled = true;
  await guarded(async () => {
    await rpc('admin_set_sales', { p_pin: state.pin, p_open: nextOpen });
    toast(nextOpen ? 'Venta abierta.' : 'Venta cerrada.', 'ok');
    await load();
  });
  if (state.pin) renderHeader();
}

async function onSaveInfo(ev) {
  ev.preventDefault();
  const f = ev.currentTarget;
  const msg = $('#infoMsg');
  const prize = f.elements.prize.value.trim();
  const drawDate = f.elements.draw_date.value.trim();
  const avisoRaw = f.elements.aviso.value.trim();
  const aviso = avisoRaw === '' ? null : avisoRaw;

  if (prize.length < 3 || prize.length > 80) { msg.textContent = 'El premio debe tener entre 3 y 80 caracteres.'; return; }
  if (!drawDate) { msg.textContent = 'Escribe la fecha del sorteo.'; return; }
  if (aviso && aviso.length > 500) { msg.textContent = 'El aviso admite hasta 500 caracteres.'; return; }

  const btn = f.querySelector('[type="submit"]');
  btn.disabled = true;
  msg.textContent = '';
  try {
    await rpc('admin_set_info', { p_pin: state.pin, p_prize: prize, p_draw_date: drawDate, p_aviso: aviso });
    await loadSettings();
    $('#infoDlg').close();
    toast('Datos de la rifa actualizados.', 'ok');
  } catch (e) {
    msg.textContent = e.message;
    if (e.code === 'pin' || e.code === 'locked') { $('#infoDlg').close(); logout(); }
  } finally {
    btn.disabled = false;
  }
}

function goalPreview() {
  const v = Number($('#goalForm').elements.goal.value);
  const ok = Number.isInteger(v) && v > 0 && v % settings.price === 0;
  $('#goalPreview').textContent = ok
    ? `${money(v)} = ${v / settings.price} boletos de ${money(settings.price)}`
    : `Debe ser múltiplo de ${money(settings.price)}.`;
  return ok ? v : null;
}

// ---------- Verificar pago ----------
const CUENTA_RE = /^[\p{L}\p{N} .#/-]{4,40}$/u;
const cleanCuenta = (v) => v.trim().replace(/\s+/g, ' ');
let verifying = null;

function openVerify(t) {
  verifying = t;
  const f = $('#verifyForm');
  f.reset();
  $('#verifyTitle').textContent = `Verificar pago · boleto #${pad(t.n)}`;
  $('#verifyInfo').textContent = `${t.nombre ?? '—'} · ${fmtPhone(t.telefono) || '—'} · ${money(settings.price)}`;
  $('#verifyMsg').textContent = '';
  $('#verifyDlg').showModal();
  f.elements.cuenta.focus();
}

async function onVerify(ev) {
  ev.preventDefault();
  const f = ev.currentTarget;
  const cuenta = cleanCuenta(f.elements.cuenta.value);
  const msg = $('#verifyMsg');
  if (!CUENTA_RE.test(cuenta)) { msg.textContent = 'Escribe el número de cuenta de origen del pago (4 a 40 caracteres: letras, números, espacios o - . # /).'; return; }
  const btn = f.querySelector('[type="submit"]');
  btn.disabled = true;
  try {
    await rpc('admin_set_status', { p_pin: state.pin, p_n: verifying.n, p_status: 'vendido', p_cuenta: cuenta });
    $('#verifyDlg').close();
    toast(`Boleto #${pad(verifying.n)} verificado como vendido.`, 'ok');
    await load();
  } catch (e) {
    msg.textContent = e.message;
    if (e.code === 'pin' || e.code === 'locked') { $('#verifyDlg').close(); logout(); }
  } finally { btn.disabled = false; }
}

// ---------- Venta manual ----------
function openSale(n = null) {
  if (isDrawn()) return;
  const f = $('#saleForm');
  f.reset();
  f.elements.n.value = n ?? '';
  f.elements.n.max = settings.total;
  $('#saleMsg').textContent = '';
  $('#saleDlg').showModal();
  (n ? f.elements.nombre : f.elements.n).focus();
}

async function onSaveSale(ev) {
  ev.preventDefault();
  const f = ev.currentTarget;
  const msg = $('#saleMsg');
  const raw = f.elements.n.value.trim().replace(/^#/, '');
  const n = raw === '' ? null : Number(raw);
  const nombre = f.elements.nombre.value.trim().replace(/\s+/g, ' ');
  const tel = f.elements.telefono.value.replace(/\D/g, '');
  if (n !== null && (!Number.isInteger(n) || n < 1 || n > settings.total)) { msg.textContent = `El número debe estar entre 1 y ${settings.total}, o déjalo vacío para asignar uno al azar.`; return; }
  if (nombre.length < 2) { msg.textContent = 'Escribe el nombre completo del comprador.'; return; }
  if (tel.length < 8 || tel.length > 15) { msg.textContent = 'Escribe un teléfono válido (8 a 15 dígitos).'; return; }
  const cuenta = cleanCuenta(f.elements.cuenta.value);
  if (!CUENTA_RE.test(cuenta)) { msg.textContent = 'Escribe la cuenta de origen del pago, o "Efectivo" si te pagaron en efectivo.'; return; }
  const btn = f.querySelector('[type="submit"]');
  btn.disabled = true;
  msg.textContent = '';
  try {
    const r = await rpc('admin_add_sale', { p_pin: state.pin, p_n: n, p_nombre: nombre, p_tel: tel, p_cuenta: cuenta });
    $('#saleDlg').close();
    await load();
    refreshPublic();
    toast(`Boleto #${pad(r.n)} registrado como vendido a ${nombre}.`, 'ok');
  } catch (e) {
    msg.textContent = e.message;
    if (e.code === 'pin' || e.code === 'locked') { $('#saleDlg').close(); logout(); }
  } finally { btn.disabled = false; }
}

async function onSaveGoal(ev) {
  ev.preventDefault();
  const msg = $('#goalMsg');
  const v = goalPreview();
  if (!v) { msg.textContent = `La meta debe ser un múltiplo de ${money(settings.price)}.`; return; }
  const btn = ev.currentTarget.querySelector('[type="submit"]');
  btn.disabled = true;
  try {
    const r = await rpc('admin_set_goal', { p_pin: state.pin, p_goal: v });
    await load();
    refreshPublic();
    $('#goalDlg').close();
    toast(`Meta actualizada: ${money(v)} (${r.total} boletos).`, 'ok');
  } catch (e) {
    msg.textContent = e.message;
    if (e.code === 'pin' || e.code === 'locked') { $('#goalDlg').close(); logout(); }
  } finally { btn.disabled = false; }
}

function exportTicketsCsv() {
  downloadCsv(
    `rifa-boletos-${dayKey(new Date())}.csv`,
    ['numero', 'estado', 'nombre', 'telefono', 'cuenta_pago', 'apartado', 'vendido'],
    state.tickets.map((t) => [t.n, t.status, t.nombre, t.telefono, t.cuenta_pago, t.reservado_at, t.vendido_at]),
  );
  toast('CSV de boletos descargado. Contiene datos personales: guárdalo en un lugar privado.', 'ok');
}

function exportDrawsCsv() {
  downloadCsv(
    `rifa-sorteos-${dayKey(new Date())}.csv`,
    ['id', 'numero', 'nombre', 'telefono', 'fecha', 'participantes', 'anulado', 'motivo_anulacion'],
    state.draws.map((d) => [d.id, d.n, d.nombre, d.telefono, d.drawn_at, d.participantes, d.anulado_at, d.anulado_motivo]),
  );
  toast('CSV de sorteos descargado. Contiene datos personales: guárdalo en un lugar privado.', 'ok');
}

export function initAdmin() {
  const pinDlg = $('#pinDlg'), cpDlg = $('#changePinDlg'), waDlg = $('#waDlg'), goalDlg = $('#goalDlg'), infoDlg = $('#infoDlg');
  bindDialog(pinDlg); bindDialog(cpDlg); bindDialog(waDlg); bindDialog(goalDlg); bindDialog(infoDlg);
  bindDialog($('#saleDlg')); bindDialog($('#verifyDlg'));
  $('#verifyForm').addEventListener('submit', onVerify);
  $('#saleBtn').addEventListener('click', () => openSale());
  $('#saleForm').addEventListener('submit', onSaveSale);
  $('#salesBtn').addEventListener('click', onToggleSales);
  $('#infoBtn').addEventListener('click', async () => {
    $('#infoMsg').textContent = '';
    await loadSettings();
    const f = $('#infoForm');
    f.elements.prize.value = settings.prize ?? '';
    f.elements.draw_date.value = settings.draw_date ?? '';
    f.elements.aviso.value = settings.aviso ?? '';
    infoDlg.showModal();
    f.elements.prize.focus();
  });
  $('#infoForm').addEventListener('submit', onSaveInfo);
  $('#goalBtn').addEventListener('click', async () => {
    $('#goalMsg').textContent = '';
    await loadSettings();
    const input = $('#goalForm').elements.goal;
    input.value = settings.goal;
    input.step = settings.price;
    goalPreview();
    goalDlg.showModal();
  });
  $('#goalForm').elements.goal.addEventListener('input', goalPreview);
  $('#goalForm').addEventListener('submit', onSaveGoal);
  $('#waCfgBtn').addEventListener('click', async () => {
    $('#waMsg').textContent = '';
    $('#waForm').elements.wa.value = (await loadWhatsapp()) ?? '';
    waDlg.showModal();
  });
  $('#waForm').addEventListener('submit', onSaveWhatsapp);
  $('#adminBtn').addEventListener('click', () => { $('#pinMsg').textContent = ''; pinDlg.showModal(); $('#pinInput').focus(); });
  $('#pinForm').addEventListener('submit', onLogin);
  $('#changePinBtn').addEventListener('click', () => { $('#changePinMsg').textContent = ''; cpDlg.showModal(); });
  $('#changePinForm').addEventListener('submit', onChangePin);
  $('#logoutBtn').addEventListener('click', logout);
  $('#refreshBtn').addEventListener('click', () => guarded(async () => { await load(); toast('Datos actualizados.'); }));
  $('#search').addEventListener('input', (e) => { state.q = e.target.value.trim(); renderRows(); });
  $('#exportTickets').addEventListener('click', exportTicketsCsv);
  $('#exportDraws').addEventListener('click', exportDrawsCsv);
  document.querySelectorAll('.tab').forEach((b) => b.addEventListener('click', () => selectTab(b.dataset.tab)));
  $('#spinBtn').addEventListener('click', spin);
  $('#dlPng').addEventListener('click', () => { const w = activeDraws(); if (w.length === 1) downloadWinner(w[0], 'image/png'); });
  $('#dlJpg').addEventListener('click', () => { const w = activeDraws(); if (w.length === 1) downloadWinner(w[0], 'image/jpeg'); });
  for (const i of document.querySelectorAll('.pin')) i.addEventListener('input', () => { i.value = i.value.replace(/\D/g, '').slice(0, 6); });
}
