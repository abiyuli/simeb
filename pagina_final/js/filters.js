/* =========================================================
   filters.js — filtros digitales de la página (Grupo 3)
   ---------------------------------------------------------
   Biquad de 2.º orden (fórmulas de R. Bristow-Johnson,
   "Audio EQ Cookbook"), forma directa I:
     y[n] = b0·x[n] + b1·x[n-1] + b2·x[n-2] − a1·y[n-1] − a2·y[n-2]

   Cadena para el ECG del HealthyPi 5 (fs = 125 Hz):
     1) Pasa altos 0,5 Hz  → quita la deriva de la línea base (respiración, movimiento)
     2) Notch 60 Hz        → quita el ruido de la red eléctrica (en Perú es 60 Hz)
     3) Pasa bajos 40 Hz   → quita ruido muscular y de alta frecuencia
   ========================================================= */

function createBiquad(type, f0, fs, Q = Math.SQRT1_2) {
  const w0 = 2 * Math.PI * f0 / fs;
  const cos = Math.cos(w0), alpha = Math.sin(w0) / (2 * Q);
  let b0, b1, b2, a0, a1, a2;
  if (type === "lowpass") {
    b0 = (1 - cos) / 2; b1 = 1 - cos; b2 = (1 - cos) / 2;
  } else if (type === "highpass") {
    b0 = (1 + cos) / 2; b1 = -(1 + cos); b2 = (1 + cos) / 2;
  } else if (type === "notch") {
    b0 = 1; b1 = -2 * cos; b2 = 1;
  } else {
    throw new Error("Tipo de filtro desconocido: " + type);
  }
  a0 = 1 + alpha; a1 = -2 * cos; a2 = 1 - alpha;
  // normalizar para que a0 = 1
  b0 /= a0; b1 /= a0; b2 /= a0; a1 /= a0; a2 /= a0;

  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  return {
    process(x) {
      const y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
      x2 = x1; x1 = x; y2 = y1; y1 = y;
      return y;
    },
    reset() { x1 = x2 = y1 = y2 = 0; }
  };
}

/* Cadena completa del ECG. Se crea una por conexión al HealthyPi 5. */
function createEcgFilter(fs = 125, mains = 60) {
  const hp = createBiquad("highpass", 0.5, fs);
  const notch = createBiquad("notch", mains, fs, 10);   // Q = 10 → ancho de banda ≈ 6 Hz
  const lp = createBiquad("lowpass", 40, fs);
  let offset = null;                                    // primera muestra: evita el salto inicial del pasa altos
  return {
    process(x) {
      if (offset === null) offset = x;
      return lp.process(notch.process(hp.process(x - offset)));
    },
    reset() { hp.reset(); notch.reset(); lp.reset(); offset = null; }
  };
}

/* Promedio móvil exponencial (para suavizar valores que se muestran como número). */
function createEma(k = 0.25) {
  let y = null;
  return { process(x) { y = y === null ? x : (1 - k) * y + k * x; return y; }, reset() { y = null; } };
}

if (typeof module !== "undefined") module.exports = { createBiquad, createEcgFilter, createEma };
