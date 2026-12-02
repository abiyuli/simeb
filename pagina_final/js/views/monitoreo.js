/* ===== Pantalla 3: Monitoreo en vivo ===== */
(function () {
  // ---------- Gráficas ----------
  const chEcg = new StripChart($("#ch-ecg"), { color: getCss("--ecg"), min: -0.5, max: 1.5, fs: 125, seconds: 5, yLabel: "ECG", unit: "mV", xMinor: 0.2 });
  const chEmg = new StripChart($("#ch-emg"), { color: getCss("--emg"), autoscale: true, floor: 0, minSpan: 200, fs: 50, seconds: 10, yLabel: "Envolvente", unit: "mV" });
  const chCodo = new StripChart($("#ch-codo"), { color: getCss("--imu"), min: 0, max: 150, fs: 50, seconds: 15, yLabel: "Ángulo", unit: "°" });
  $("#g-codo-svg").innerHTML = angleGaugeSVG("g-codo", "var(--imu)");

  // ---------- Estado de la sesión (solo en memoria) ----------
  let running = false, tStart = 0, timerId = null, uiId = null, watchId = null, tick = 0;
  let S = null, muted = false, repPhase = "flex";
  const REP_EXT = 20, REP_FLEX = 60;          // ° — umbrales para contar una extensión completa

  const newAcc = () => ({
    hr: [], emg: [], codoSeries: [],
    codo: { min: Infinity, max: -Infinity, sum: 0, n: 0 },
    velExt: 0, velFlex: 0, reps: 0, alerts: [], active: {}
  });
  const acc = (o, v) => { o.min = Math.min(o.min, v); o.max = Math.max(o.max, v); o.sum += v; o.n++; };

  // ---------- Datos entrantes ----------
  DataSource.on("ecg", (d) => { chEcg.autoscale = d.real === true; chEcg.setUnit(d.unit === "adc" ? "cuentas ADC" : "mV"); chEcg.pushMany(d.samples); });
  DataSource.on("emgEnv", (d) => chEmg.pushMany(d.samples));
  DataSource.on("codo", (d) => {
    chCodo.push(d.angle);
    if (!running) return;
    acc(S.codo, d.angle);
    S.velExt = Math.min(S.velExt, d.vel); S.velFlex = Math.max(S.velFlex, d.vel);
    if (repPhase === "flex" && d.angle < REP_EXT) { repPhase = "ext"; S.reps++; $("#reps").textContent = S.reps; }
    else if (repPhase === "ext" && d.angle > REP_FLEX) repPhase = "flex";
  });
  DataSource.on("status", () => { paintDevices(); paintStart(); });
  DataSource.on("linkLost", (d) => {
    if (running) raise("ble-" + d.device, `Pérdida de conexión BLE: ${DEVICES[d.device].name}`);
  });

  // ---------- Alertas (exigencia 6: visual y sonora en ≤ 2 s) ----------
  function raise(key, msg) {
    if (S.active[key]) return;
    S.active[key] = msg;
    S.alerts.push({ t: (performance.now() - tStart) / 1000, msg });
    muted = false;
    if (State.get().thresholds.soundOn) beep();
    paintAlerts();
  }
  function clear(key) { if (S.active[key]) { delete S.active[key]; paintAlerts(); } }

  function watchdog() {                         // cada 500 ms
    if (!running) return;
    const s = State.get(), th = s.thresholds, ch = Live.channelStatus();
    // conexión BLE y batería por dispositivo
    for (const id of DEVICE_IDS) {
      const d = s.devices[id];
      if (!d.connected) raise("ble-" + id, `Pérdida de conexión BLE: ${DEVICES[id].name}`); else clear("ble-" + id);
      if (d.connected && d.battery != null && d.battery < th.batLow) raise("bat-" + id, `Batería baja: ${DEVICES[id].name} (${d.battery} %)`);
      else clear("bat-" + id);
    }
    // sensores sin datos o con falla reportada por el nodo
    const bad = [];
    for (const [k, st] of Object.entries(ch)) {
      const dev = DEVICE_IDS.find((id) => DEVICES[id].channels.includes(k));
      if (!s.devices[dev].connected) { clear("sen-" + k); continue; }   // ya cubierto por la alerta de BLE
      if (st !== "ok") { raise("sen-" + k, `Sensor desconectado: ${CHANNEL_NAMES[k]}`); bad.push(CHANNEL_NAMES[k]); }
      else clear("sen-" + k);
    }
    $("#m-sensors").textContent = bad.length ? "Sin datos: " + bad.join(", ") : "Todos recibiendo ✓";
    // FC
    const hr = Live.hr;
    if (hr != null && s.devices.hp.connected) {
      const L = computeHrLimits(s);
      if (hr > L.effective) {
        const why = L.source === "relativo" ? `reposo ${fmt(s.calib.hrRest)} + ${th.fcRestMargin}` : `${th.fcMaxPct} % de FCmáx ${fmt(L.fcMaxEst)}`;
        raise("fc-high", `FC alta: ${fmt(hr)} lpm (límite ${fmt(L.effective)} = ${why})`);
      } else clear("fc-high");
      if (hr < th.fcMin) raise("fc-low", `FC baja: ${fmt(hr)} lpm (umbral ${th.fcMin})`); else clear("fc-low");
    }
    // sonido mientras haya alertas activas (cada 1 s)
    tick++;
    if (Object.keys(S.active).length && !muted && th.soundOn && tick % 2 === 0) beep();
  }

  function paintAlerts() {
    const list = $("#alert-list"), activeKeys = Object.keys(S.active);
    list.innerHTML = S.alerts.length
      ? [...S.alerts].reverse().map((a) => `<li><span class="time">${fmtTime(a.t)}</span><span>${a.msg}</span></li>`).join("")
      : `<li class="empty">Sin alertas</li>`;
    const cnt = $("#alert-count");
    cnt.textContent = S.alerts.length; cnt.className = "pill " + (S.alerts.length ? "danger" : "off");
    $("#alert-banner").classList.toggle("show", activeKeys.length > 0);
    if (activeKeys.length) {
      const msgs = activeKeys.map((k) => S.active[k]);
      $("#alert-text").textContent = msgs.length > 1 ? `${msgs.length} alertas activas · ${msgs[msgs.length - 1]}` : msgs[0];
    }
  }

  // ---------- Valores numéricos (cada refreshMs) ----------
  function paintValues() {
    const s = State.get(), th = s.thresholds, hr = Live.hr, amp = Live.emgAmp, c = Live.codo;
    $("#v-hr").textContent = fmt(hr);
    const L = computeHrLimits(s);
    $("#v-hr-sub").textContent = `Límite: ${fmt(L.effective)} lpm (${L.source})` + (s.calib.hrRest != null ? ` · reposo ${fmt(s.calib.hrRest)}` : "");
    $("#tile-hr").classList.toggle("alert", hr != null && (hr > L.effective || hr < th.fcMin));
    $("#v-emg").textContent = fmt(amp);
    const rest = s.calib.emgRest;
    $("#v-emg-sub").textContent = !rest ? "Reposo: sin calibrar"
      : amp == null ? `Reposo: ${fmt(rest, 1)} mV · sin datos` : `Reposo: ${fmt(rest, 1)} mV · ×${fmt(amp / rest, 1)} del reposo`;
    $("#v-codo").textContent = fmt(c.angle);
    $("#g-codo-v").textContent = fmt(c.angle) + "°"; setGauge("g-codo", (c.angle || 0) * 180 / 150);
    if (running && S.codo.n) $("#v-codo-rom").textContent = `ROM: ${fmt(S.codo.min)}–${fmt(S.codo.max)}° (${fmt(S.codo.max - S.codo.min)}°)`;
    $("#v-vel").textContent = c.vel == null ? "--" : fmt(Math.abs(c.vel));
    $("#v-vel-sub").textContent = c.vel == null ? "--"
      : (Math.abs(c.vel) < 5 ? "Quieto" : c.vel < 0 ? "Extendiendo" : "Flexionando") +
        (running ? ` · máx ext ${fmt(-S.velExt)} °/s` : "");
    if (running) {
      if (hr != null) S.hr.push(hr);
      if (amp != null) S.emg.push(amp);
      if (c.angle != null) S.codoSeries.push(c.angle);
    }
  }

  function paintDevices() {
    const s = State.get();
    $("#m-devices").innerHTML = DEVICE_IDS.map((id) => `<div class="device-row"><span>${DEVICES[id].name}</span><span>${
      s.devices[id].connected ? batteryHTML(s.devices[id].battery) : '<span class="pill off">Desconectado</span>'}</span></div>`).join("");
  }

  // Exigencia 8: inicio bloqueado hasta conectar todo y completar la calibración
  function paintStart() {
    if (running) return;
    const r = readiness();
    $("#btn-start").disabled = !r.ok;
    $("#start-hint").textContent = r.ok ? "" : "Para iniciar falta " + r.missing.join("; ");
  }

  function restartUiTimer() { clearInterval(uiId); uiId = setInterval(paintValues, State.get().thresholds.refreshMs); }

  // ---------- Iniciar / detener ----------
  function start() {
    if (!readiness().ok) return paintStart();
    if (!State.get().patient && !confirm("No hay ficha de paciente. ¿Iniciar de todos modos?")) return;
    S = newAcc(); running = true; muted = false; repPhase = "flex"; tick = 0;
    tStart = performance.now();
    $("#reps").textContent = "0";
    $("#v-codo-rom").textContent = "ROM: --";
    $("#start-hint").textContent = "";
    DataSource.setSessionActive(true);
    $("#btn-start").disabled = true; $("#btn-stop").disabled = false;
    const ss = $("#session-status"); ss.className = "pill ok"; ss.textContent = "En curso";
    timerId = setInterval(() => ($("#timer").textContent = fmtTime((performance.now() - tStart) / 1000)), 250);
    watchId = setInterval(watchdog, 500);
    restartUiTimer();
    paintAlerts();
  }

  function stop() {
    running = false;
    DataSource.setSessionActive(false);
    clearInterval(timerId); clearInterval(watchId);
    $("#btn-stop").disabled = true;
    const ss = $("#session-status"); ss.className = "pill off"; ss.textContent = "Detenida";
    $("#alert-banner").classList.remove("show");
    const stat = (o) => (o.n ? { min: o.min, avg: o.sum / o.n, max: o.max } : null);
    const arr = (a) => (a.length ? { min: Math.min(...a), avg: mean(a), max: Math.max(...a) } : null);
    State.update((st) => {
      st.summary = {
        endedAt: Date.now(),
        durationSec: (performance.now() - tStart) / 1000,
        reps: S.reps,
        hr: arr(S.hr), emg: arr(S.emg), codo: stat(S.codo),
        velExt: -S.velExt, velFlex: S.velFlex,
        hrSeries: S.hr, emgSeries: S.emg, codoSeries: S.codoSeries,
        patient: st.patient,
        emgRest: st.calib.emgRest, hrRest: st.calib.hrRest, hrLimit: computeHrLimits(st),
        gonioRef: st.calib.gonioRef, validation: st.calib.validation,
        alerts: S.alerts
      };
    });
    paintStart();
    Router.go("resumen");
  }

  $("#btn-start").addEventListener("click", start);
  $("#btn-stop").addEventListener("click", stop);
  $("#alert-ack").addEventListener("click", () => { muted = true; });

  Router.register("monitoreo", {
    onEnter() { $("#mon-patient").textContent = patientLabel() || "sin ficha"; paintDevices(); paintValues(); paintStart(); restartUiTimer(); },
    onLeave() { if (!running) clearInterval(uiId); }
  });
})();
