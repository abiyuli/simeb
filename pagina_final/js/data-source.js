/* =========================================================
   data-source.js — recibe los datos reales por Bluetooth (BLE)
   y calcula las variables derivadas que usa toda la página.
   ---------------------------------------------------------
   DataSource.connect(id)  conecta por BLE el HealthyPi 5 o un
   nodo ESP32-C3 (FISIO-PECHO, FISIO-BRAZO, FISIO-ANTEBRAZO).

   Eventos derivados que emite Live:
     "codo"    { angle (°), vel (°/s) }   ángulo y velocidad angular del codo
     "emgAmp"  { amp (mV) }               amplitud de la envolvente cada 500 ms
   ========================================================= */

const DataSource = (() => {
  const listeners = {};
  const on = (ev, cb) => ((listeners[ev] ||= []).push(cb));
  const emit = (ev, data) => (listeners[ev] || []).forEach((cb) => { try { cb(data); } catch (e) { console.error(e); } });

  const Ble = createBleSource(emit);

  return {
    on, emit,
    connect(id) { return Ble.connect(id); },   // sin await antes: Chrome exige el gesto del usuario
    disconnect(id) { Ble.disconnect(id); },
    setSessionActive(on) {
      // Si el firmware lo necesitara, aquí se escribiría un comando de inicio/fin de sesión.
    },
    bleWhyUnavailable: Ble.whyUnavailable
  };
})();

/* El estado de cada dispositivo se actualiza aquí, antes que cualquier pantalla lo lea */
DataSource.on("status", (st) => {
  State.update((s) => Object.assign(s.devices[st.device], {
    connected: st.connected, battery: st.battery, rssi: st.rssi, real: !!st.real
  }));
  refreshHeaderPills();
});

const Live = (() => {
  const t = () => performance.now();
  const seg = { pecho: null, brazo: null, antebrazo: null };   // { pitch, gyro, t }
  const lastSeen = { "ecg": 0, "emg": 0, "imu-pecho": 0, "imu-brazo": 0, "imu-antebrazo": 0 };
  const sensorOk = { "ecg": true, "emg": true, "imu-pecho": true, "imu-brazo": true, "imu-antebrazo": true };
  let hr = null, emgAmp = null, envWin = [], codo = { angle: null, vel: null }, velEma = 0;
  let calib = State.get().calib, invert = State.get().thresholds.invertCodo;
  const refreshCalib = () => { const s = State.get(); calib = s.calib; invert = s.thresholds.invertCodo; };
  setInterval(refreshCalib, 1000);

  DataSource.on("ecg", () => (lastSeen.ecg = t()));
  let hrAt = 0;
  DataSource.on("hr", (d) => { hr = d.bpm; hrAt = t(); });
  DataSource.on("emgEnv", (d) => { lastSeen.emg = t(); envWin.push(...d.samples); });
  DataSource.on("seg", (d) => {
    seg[d.seg] = { pitch: d.pitch, gyro: d.gyro, t: t() };
    lastSeen["imu-" + d.seg] = t();
    if (d.flags) {
      sensorOk["imu-" + d.seg] = d.flags.imuOk !== false;
      if ("emgOk" in d.flags) sensorOk.emg = d.flags.emgOk;
    }
    // el ángulo se recalcula con cada paquete del antebrazo, si el brazo envió datos recientes
    if (d.seg === "antebrazo" && seg.brazo && t() - seg.brazo.t < 500) {
      const angle = elbowAngle(seg.brazo.pitch, seg.antebrazo.pitch, calib, invert);
      const vel = (seg.antebrazo.gyro - seg.brazo.gyro) * (invert ? -1 : 1);   // + flexión, − extensión
      velEma = 0.75 * velEma + 0.25 * vel;                      // suavizado simple
      codo = { angle, vel: velEma };
      DataSource.emit("codo", codo);
    }
  });
  DataSource.on("status", (st) => {
    if (!st.connected) {
      if (st.device === "hp") hr = null;
      if (st.device === "brazo" || st.device === "antebrazo") codo = { angle: null, vel: null };
    }
  });
  setInterval(() => {
    if (envWin.length) { emgAmp = mean(envWin); envWin = []; DataSource.emit("emgAmp", { amp: emgAmp }); }
    else if (t() - lastSeen.emg > 1000) emgAmp = null;           // sin datos: no mostrar un valor viejo
    if (t() - hrAt > 3000) hr = null;
    if (t() - Math.max(lastSeen["imu-brazo"], lastSeen["imu-antebrazo"]) > 1000 ||
        t() - Math.min(lastSeen["imu-brazo"], lastSeen["imu-antebrazo"]) > 1000) codo = { angle: null, vel: null };
  }, 500);

  return {
    seg, lastSeen, sensorOk, refreshCalib,
    get hr() { return hr; },
    get emgAmp() { return emgAmp; },
    get codo() { return codo; },
    /* ¿qué canales no están enviando datos? (para alertas y para la pantalla de conexión) */
    channelStatus(limitMs = State.get().thresholds.disconnectSec * 1000) {
      const out = {};
      for (const k of Object.keys(lastSeen)) {
        const fresh = t() - lastSeen[k] <= limitMs;
        out[k] = !fresh ? "sin-datos" : !sensorOk[k] ? "falla" : "ok";
      }
      return out;
    }
  };
})();
