/* =========================================================
   common.js — configuración, estado compartido, router y utilidades
   El estado vive en sessionStorage SOLO para pasar datos entre
   pantallas durante la sesión abierta (no hay almacenamiento real).
   ========================================================= */

/* ---------- Dispositivos del sistema (Avance 6) ----------
   HealthyPi 5 (ECG + FC) y tres nodos ESP32-C3 SuperMini, uno por IMU.
   Cada uno es una conexión BLE independiente con la página web.
   El MyoWare 2.0 se lee en el nodo central (Avance 5, punto c). */
const DEVICES = {
  hp: {
    name: "HealthyPi 5", short: "HealthyPi",
    detail: "ECG (MAX30001, 3 electrodos) · FC por intervalo R-R",
    channels: ["ecg"]
  },
  pecho: {
    name: "Nodo central (pecho)", short: "Pecho",
    detail: "ESP32-C3 · IMU de pecho · MyoWare 2.0 (bíceps, por cable) · buzzer · LED · LiPo 2500 mAh",
    channels: ["imu-pecho", "emg"]
  },
  brazo: {
    name: "Brazalete de brazo", short: "Brazo",
    detail: "ESP32-C3 · IMU de brazo · LiPo 500 mAh",
    channels: ["imu-brazo"]
  },
  antebrazo: {
    name: "Brazalete de antebrazo", short: "Antebrazo",
    detail: "ESP32-C3 · IMU de antebrazo · LiPo 500 mAh",
    channels: ["imu-antebrazo"]
  }
};
const DEVICE_IDS = Object.keys(DEVICES);
const CHANNEL_NAMES = {
  "ecg": "ECG (HealthyPi 5)",
  "emg": "sEMG bíceps (nodo central)",
  "imu-pecho": "IMU de pecho",
  "imu-brazo": "IMU de brazo",
  "imu-antebrazo": "IMU de antebrazo"
};

const DEFAULT_THRESHOLDS = {
  // --- Alarma de FC alta (Billinger et al., Stroke 2014 — AHA/ASA) ---
  edad: 55,            // años — para estimar FCmáx
  betabloq: false,     // si toma betabloqueadores: FCmáx = 164 − 0,7·edad (ACSM)
  fcRestMargin: 20,    // lpm — límite relativo = FC de reposo + 20
  fcMaxPct: 80,        // % — límite absoluto = 80 % de FCmáx estimada
  fcMin: 50,           // lpm — alerta si FC cae debajo
  batLow: 20,          // % — alerta batería baja (exigencia 6: < 20 %)
  disconnectSec: 3,    // s sin datos => sensor desconectado / pérdida de BLE (exigencia 6: > 3 s)
  soundOn: true,       // alerta sonora en la web
  invertCodo: false,
  ecgFilter: true,     // filtro digital del ECG (desactivar para pruebas con simulador de paciente)   // invertir el sentido del ángulo si al flexionar el valor baja (depende del montaje y del lado)
  refreshMs: 500       // refresco de valores numéricos (≤ 1 s, exigencia 1)
};

const emptyCalib = () => ({
  imuDone: false, emgDone: false, hrDone: false,
  gonioRef: null,      // ángulo del codo medido con goniómetro en la calibración (°)
  relRef: null,        // pitch(antebrazo) − pitch(brazo) en ese momento (°)
  pechoRef: null,      // inclinación del pecho de referencia (°)
  emgRest: null,       // amplitud de la envolvente en reposo (mV)
  hrRest: null,
  validation: { 0: null, 45: null, 90: null },  // comparación con goniómetro (exigencia 5)
  at: null
});

const DEFAULT_STATE = {
  devices: Object.fromEntries(DEVICE_IDS.map((id) => [id, { connected: false, battery: null, rssi: null, real: false }])),
  calib: emptyCalib(),
  thresholds: { ...DEFAULT_THRESHOLDS },
  patient: null,        // ficha básica (solo durante la sesión abierta)
  summary: null
};

const State = {
  _key: "monitor_state_v2",
  get() {
    try {
      const raw = sessionStorage.getItem(this._key);
      if (!raw) return structuredClone(DEFAULT_STATE);
      const s = JSON.parse(raw);
      const base = structuredClone(DEFAULT_STATE);
      return {
        ...base, ...s,
        devices: { ...base.devices, ...(s.devices || {}) },
        calib: { ...base.calib, ...(s.calib || {}) },
        thresholds: { ...DEFAULT_THRESHOLDS, ...(s.thresholds || {}) }
      };
    } catch { return structuredClone(DEFAULT_STATE); }
  },
  set(s) { try { sessionStorage.setItem(this._key, JSON.stringify(s)); } catch {} },
  update(fn) { const s = this.get(); fn(s); this.set(s); return s; },
  reset() { try { sessionStorage.removeItem(this._key); } catch {} }
};

/* ---------- Login con usuario de prueba (sin servidor) ----------
   No hay backend todavía: el usuario de prueba está escrito aquí.
   BACKEND: reemplazar Auth.login() por una llamada al servidor (p. ej. POST /api/login)
   que devuelva un token. NUNCA dejar credenciales en el código en la versión real. */
const DEMO_USERS = [
  { user: "fisio", pass: "1234", name: "Lic. Fisioterapeuta", role: "Fisioterapeuta" }
];
const Auth = {
  _key: "monitor_auth_v1",
  current() { try { return JSON.parse(sessionStorage.getItem(this._key)); } catch { return null; } },
  async login(user, pass) {
    await new Promise((r) => setTimeout(r, 400)); // simula espera del servidor
    const u = DEMO_USERS.find((d) => d.user === user.trim().toLowerCase() && d.pass === pass);
    if (!u) throw new Error("Usuario o contraseña incorrectos");
    const session = { user: u.user, name: u.name, role: u.role, at: Date.now() };
    try { sessionStorage.setItem(this._key, JSON.stringify(session)); } catch {}
    return session;
  },
  logout() {
    try { sessionStorage.removeItem(this._key); } catch {}
    State.reset();                       // borra ficha, calibración y resumen
    location.hash = "login";
    location.reload();                   // corta también las conexiones BLE
  }
};

/* ---------- Router (una sola página, el BLE no se desconecta) ---------- */
const Router = {
  views: {},                       // id -> { onEnter, onLeave }
  current: null,
  register(id, hooks) { this.views[id] = hooks; },
  go(id) { location.hash = id; },
  _show() {
    let id = (location.hash || "#paciente").slice(1);
    const logged = !!Auth.current();
    document.body.classList.toggle("logged-out", !logged);
    if (!logged && id !== "login") return this.go("login");      // protege todas las pantallas
    if (logged && id === "login") return this.go("paciente");
    if (!document.getElementById("view-" + id)) return this.go("paciente");
    if (this.current && this.views[this.current]?.onLeave) this.views[this.current].onLeave();
    $$(".view").forEach((v) => (v.hidden = v.id !== "view-" + id));
    $$(".steps a").forEach((a) => a.classList.toggle("active", a.getAttribute("href") === "#" + id));
    this.current = id;
    if (this.views[id]?.onEnter) this.views[id].onEnter();
    window.scrollTo(0, 0);
  },
  init() { window.addEventListener("hashchange", () => this._show()); this._show(); }
};

/* Pastillas de conexión del header */
function refreshHeaderPills() {
  const s = State.get();
  for (const id of DEVICE_IDS) {
    const el = document.getElementById("pill-" + id);
    if (el) el.className = "pill " + (s.devices[id].connected ? "ok" : "off");
  }
}

/* ---------- Límites de FC ----------
   Alerta si FC > (FC reposo + margen) o FC > (% de FCmáx estimada),
   lo que ocurra primero (= el menor de los dos).
   FCmáx: 220 − edad; con betabloqueadores 164 − 0,7·edad (ACSM).          */
function computeHrLimits(s = State.get()) {
  const th = s.thresholds;
  const fcMaxEst = th.betabloq ? 164 - 0.7 * th.edad : 220 - th.edad;
  const absolute = (fcMaxEst * th.fcMaxPct) / 100;
  const relative = s.calib.hrRest != null ? s.calib.hrRest + th.fcRestMargin : null;
  const effective = relative != null ? Math.min(relative, absolute) : absolute;
  const source = relative != null && relative <= absolute ? "relativo" : "absoluto";
  return { fcMaxEst, absolute, relative, effective, source, formula: th.betabloq ? "164 − 0,7·edad" : "220 − edad" };
}

/* ---------- Ángulo del codo a partir de los IMU de brazo y antebrazo ----------
   Cada nodo envía la inclinación de su segmento en el plano sagital (pitch, °)
   y su velocidad angular (gyro, °/s). Convención del proyecto (exigencia 5):
   0° = extensión completa, valores positivos = flexión (hasta 150°).
   Con calibración: ángulo = (rel − relRef) + gonioRef, donde rel = pitch_ante − pitch_brazo
   y gonioRef es la lectura del goniómetro en la postura de calibración.            */
const wrap180 = (a) => ((((a + 180) % 360) + 360) % 360) - 180;
function elbowAngle(pitchBrazo, pitchAnte, calib = State.get().calib, invert = false) {
  const rel = wrap180(pitchAnte - pitchBrazo);          // evita saltos de 360° al pasar por ±180°
  if (calib.relRef != null && calib.gonioRef != null) {
    const d = wrap180(rel - calib.relRef);
    return calib.gonioRef + (invert ? -d : d);
  }
  return Math.abs(rel);                     // sin calibrar: ángulo relativo crudo
}

/* ---------- Utilidades ---------- */
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const fmt = (v, d = 0) => (v == null || Number.isNaN(v) || !Number.isFinite(v) ? "--" : Number(v).toFixed(d));
const fmtTime = (sec) => {
  const m = Math.floor(sec / 60), s = Math.floor(sec % 60);
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
};
const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
const std = (a) => { const m = mean(a); return a.length ? Math.sqrt(mean(a.map((v) => (v - m) ** 2))) : null; };

function batteryHTML(pct) {
  if (pct == null) return `<span class="muted">--</span>`;
  const color = pct < State.get().thresholds.batLow ? "var(--danger)" : pct < 50 ? "var(--warn)" : "var(--ok)";
  return `<span class="battery"><span class="battery-bar"><span class="battery-fill" style="width:${pct}%;background:${color};display:block"></span></span>${pct}%</span>`;
}

/* ---------- Alerta sonora (Web Audio) ---------- */
let _audioCtx = null;
function beep(freq = 880, ms = 250) {
  try {
    _audioCtx = _audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    const o = _audioCtx.createOscillator(), g = _audioCtx.createGain();
    o.frequency.value = freq; o.type = "square";
    g.gain.value = 0.08;
    o.connect(g); g.connect(_audioCtx.destination);
    o.start(); setTimeout(() => o.stop(), ms);
  } catch {}
}

const getCss = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

/* Texto corto del paciente activo, para el header y otras pantallas */
function patientLabel(p = State.get().patient) {
  if (!p) return null;
  const nombre = p.nombre || p.codigo || "Paciente";
  return `${nombre}${p.edad ? " · " + p.edad + " a" : ""}${p.lado ? " · lado " + p.lado : ""}`;
}
function refreshHeaderPatient() {
  const el = document.getElementById("hdr-patient");
  if (!el) return;
  const lbl = patientLabel();
  el.textContent = lbl ? "👤 " + lbl : "Sin paciente";
  el.className = "pill " + (lbl ? "ok" : "warn");
  const u = Auth.current();
  const uel = document.getElementById("hdr-user");
  if (uel) uel.textContent = u ? u.name : "";
}

/* ¿Todo listo para iniciar? (exigencia 8: inicio bloqueado hasta completar la calibración) */
function readiness(s = State.get()) {
  const missing = [];
  const off = DEVICE_IDS.filter((id) => !s.devices[id].connected).map((id) => DEVICES[id].short);
  if (off.length) missing.push("conectar: " + off.join(", "));
  const c = s.calib, pend = [];
  if (!c.imuDone) pend.push("IMU y postura");
  if (!c.emgDone) pend.push("sEMG en reposo");
  if (!c.hrDone) pend.push("FC de reposo");
  if (pend.length) missing.push("calibrar: " + pend.join(", "));
  return { ok: missing.length === 0, missing };
}
