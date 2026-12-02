/* =========================================================
   charts.js — gráficas tipo "monitor" (canvas), con ejes,
   marcas numéricas y unidades (criterio 1.3 de la rúbrica).
   Sin librerías externas para que funcione sin internet.
   Uso: const c = new StripChart(canvas, {color, min, max, seconds, fs,
                                          yLabel:"ECG", unit:"mV"});
        c.push(muestra)  ó  c.pushMany([..])   ·   c.setUnit("mV")
   ========================================================= */

/* ---------- utilidades de ejes (compartidas con el Resumen) ---------- */
const AXIS_M = { l: 54, r: 10, t: 10, b: 34 };     // márgenes del área de trazado (px)

// Marcas "redondas" (1, 2, 5 × 10^n) entre min y max
function niceTicks(min, max, count = 5) {
  const span = max - min;
  if (!(span > 0) || !isFinite(span)) return { ticks: [min], step: 1 };
  const raw = span / count, mag = Math.pow(10, Math.floor(Math.log10(raw))), f = raw / mag;
  const step = (f < 1.5 ? 1 : f < 3 ? 2 : f < 7 ? 5 : 10) * mag;
  const ticks = [];
  for (let v = Math.ceil(min / step - 1e-9) * step; v <= max + step * 1e-9; v += step) ticks.push(+v.toFixed(10));
  return { ticks, step };
}
const tickFmt = (v, step) => {
  const d = step >= 1 ? 0 : Math.min(3, Math.ceil(-Math.log10(step)));
  return (Math.abs(v) < step / 1e6 ? 0 : v).toFixed(d).replace(".", ",");
};

/* Dibuja cuadrícula, ejes, marcas y títulos.
   r = {x, y, w, h} área de trazado · ax = {xMin,xMax,yMin,yMax,xTitle,yTitle,xMinor?,yMinor?} */
function drawAxes(ctx, r, ax, colors) {
  const X = (v) => r.x + ((v - ax.xMin) / (ax.xMax - ax.xMin)) * r.w;
  const Y = (v) => r.y + r.h - ((v - ax.yMin) / (ax.yMax - ax.yMin)) * r.h;
  const xt = niceTicks(ax.xMin, ax.xMax, ax.xCount || 6), yt = niceTicks(ax.yMin, ax.yMax, ax.yCount || 4);

  ctx.save();
  ctx.lineWidth = 1;
  // cuadrícula menor (p. ej. papel de ECG: 0,2 s)
  if (ax.xMinor) {
    ctx.strokeStyle = colors.grid; ctx.globalAlpha = 0.45; ctx.beginPath();
    for (let v = Math.ceil(ax.xMin / ax.xMinor) * ax.xMinor; v < ax.xMax; v += ax.xMinor) { const x = Math.round(X(v)) + 0.5; ctx.moveTo(x, r.y); ctx.lineTo(x, r.y + r.h); }
    ctx.stroke(); ctx.globalAlpha = 1;
  }
  // cuadrícula mayor
  ctx.strokeStyle = colors.grid; ctx.beginPath();
  for (const v of xt.ticks) { const x = Math.round(X(v)) + 0.5; ctx.moveTo(x, r.y); ctx.lineTo(x, r.y + r.h); }
  for (const v of yt.ticks) { const y = Math.round(Y(v)) + 0.5; ctx.moveTo(r.x, y); ctx.lineTo(r.x + r.w, y); }
  ctx.stroke();
  // ejes
  ctx.strokeStyle = colors.axis; ctx.beginPath();
  ctx.moveTo(r.x + 0.5, r.y); ctx.lineTo(r.x + 0.5, r.y + r.h + 0.5); ctx.lineTo(r.x + r.w, r.y + r.h + 0.5);
  ctx.stroke();
  // marcas y números
  ctx.fillStyle = colors.text; ctx.font = "11px system-ui, sans-serif";
  ctx.textAlign = "right"; ctx.textBaseline = "middle";
  for (const v of yt.ticks) { const y = Y(v); ctx.fillRect(r.x - 4, Math.round(y), 4, 1); ctx.fillText(tickFmt(v, yt.step), r.x - 6, y); }
  ctx.textAlign = "center"; ctx.textBaseline = "top";
  for (const v of xt.ticks) { const x = X(v); ctx.fillRect(Math.round(x), r.y + r.h, 1, 4); ctx.fillText(tickFmt(v, xt.step), x, r.y + r.h + 5); }
  // títulos de los ejes
  ctx.font = "600 11px system-ui, sans-serif";
  ctx.textBaseline = "bottom";
  ctx.fillText(ax.xTitle, r.x + r.w / 2, r.y + r.h + AXIS_M.b - 1);
  ctx.translate(12, r.y + r.h / 2); ctx.rotate(-Math.PI / 2);
  ctx.textBaseline = "middle"; ctx.fillText(ax.yTitle, 0, 0);
  ctx.restore();
  return { X, Y };
}
const axisColors = () => ({
  grid: getComputedStyle(document.documentElement).getPropertyValue("--border").trim() || "#ddd",
  axis: getComputedStyle(document.documentElement).getPropertyValue("--muted").trim() || "#667085",
  text: getComputedStyle(document.documentElement).getPropertyValue("--muted").trim() || "#667085"
});

/* ---------- gráfica en tiempo real con barrido ---------- */
class StripChart {
  constructor(canvas, opts = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.color = opts.color || "#1f6feb";
    this.min = opts.min ?? -1;
    this.max = opts.max ?? 1;
    this.autoscale = opts.autoscale ?? false;
    this.floor = opts.floor ?? null;        // con autoscale: límite inferior fijo (p. ej. 0 para la envolvente)
    this.minSpan = opts.minSpan ?? 0;       // con autoscale: rango mínimo, para no agrandar el ruido
    this.fs = opts.fs || 125;               // muestras por segundo
    this.seconds = opts.seconds || 5;       // ventana visible
    this.yLabel = opts.yLabel || "Amplitud";
    this.unit = opts.unit || "";
    this.xLabel = opts.xLabel || "Tiempo (s)";
    this.xMinor = opts.xMinor || null;      // cuadrícula menor en s (ECG: 0,2 s)
    this.size = Math.round(this.fs * this.seconds);
    this.buf = new Float32Array(this.size).fill(NaN);
    this.idx = 0;
    this._resize();
    window.addEventListener("resize", () => this._resize());
    this._loop();
  }
  setUnit(u) { this.unit = u; }
  _resize() {
    const r = this.canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    this.canvas.width = r.width * dpr;
    this.canvas.height = r.height * dpr;
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.w = r.width; this.h = r.height;
  }
  push(v) { this.buf[this.idx] = v; this.idx = (this.idx + 1) % this.size; }
  pushMany(arr) { for (const v of arr) this.push(v); }
  clear() { this.buf.fill(NaN); this.idx = 0; }
  _loop() { this._draw(); requestAnimationFrame(() => this._loop()); }
  _range() {
    let min = this.min, max = this.max;
    if (this.autoscale) {
      min = Infinity; max = -Infinity;
      for (const v of this.buf) if (!Number.isNaN(v)) { if (v < min) min = v; if (v > max) max = v; }
      if (!isFinite(min)) { min = this.floor ?? 0; max = min + (this.minSpan || 1); }
      if (max - min < this.minSpan) { const c = (max + min) / 2; min = c - this.minSpan / 2; max = c + this.minSpan / 2; }
      const pad = (max - min) * 0.1 || 1; min -= pad; max += pad;
      if (this.floor != null) min = this.floor;
      // redondear a marcas "limpias" para que el eje no salte en cada cuadro
      const { step } = niceTicks(min, max, 4);
      min = Math.floor(min / step) * step; max = Math.ceil(max / step) * step;
      if (this.floor != null) min = Math.max(min, this.floor);
    }
    return { min, max };
  }
  _draw() {
    // si el canvas estaba oculto (pantalla no visible) o cambió de tamaño, re-medir
    if (this.canvas.clientWidth && Math.round(this.canvas.clientWidth) !== Math.round(this.w)) this._resize();
    if (!this.canvas.clientWidth) return;
    const { ctx, w, h, size } = this;
    ctx.clearRect(0, 0, w, h);
    const r = { x: AXIS_M.l, y: AXIS_M.t, w: w - AXIS_M.l - AXIS_M.r, h: h - AXIS_M.t - AXIS_M.b };
    const { min, max } = this._range();
    const { Y } = drawAxes(ctx, r, {
      xMin: 0, xMax: this.seconds, yMin: min, yMax: max, xMinor: this.xMinor,
      xTitle: this.xLabel, yTitle: this.unit ? `${this.yLabel} (${this.unit})` : this.yLabel
    }, axisColors());

    // barrido estilo monitor: escribe sobre la posición actual, con hueco
    ctx.save();
    ctx.beginPath(); ctx.rect(r.x + 1, r.y, r.w - 1, r.h); ctx.clip();
    ctx.strokeStyle = this.color; ctx.lineWidth = 1.6; ctx.lineJoin = "round";
    ctx.beginPath();
    let pen = false;
    const gap = Math.round(size * 0.03);
    for (let i = 0; i < size; i++) {
      const v = this.buf[i];
      const ahead = (i - this.idx + size) % size;
      if (Number.isNaN(v) || ahead < gap) { pen = false; continue; }
      const x = r.x + (i / (size - 1)) * r.w;
      if (!pen) { ctx.moveTo(x, Y(v)); pen = true; } else ctx.lineTo(x, Y(v));
    }
    ctx.stroke();
    ctx.restore();
  }
}

/* Medidor de ángulo semicircular (SVG) */
function angleGaugeSVG(id, color) {
  return `<svg width="96" height="60" viewBox="0 0 96 60" aria-hidden="true">
    <path d="M8 52 A40 40 0 0 1 88 52" fill="none" stroke="var(--surface-2)" stroke-width="10" stroke-linecap="round"/>
    <path id="${id}-arc" d="M8 52 A40 40 0 0 1 88 52" fill="none" stroke="${color}" stroke-width="10" stroke-linecap="round"
      pathLength="180" stroke-dasharray="0 180"/>
  </svg>`;
}
function setGauge(id, deg) {
  const el = document.getElementById(id + "-arc");
  if (el) el.setAttribute("stroke-dasharray", `${Math.max(0, Math.min(180, deg))} 180`);
}
