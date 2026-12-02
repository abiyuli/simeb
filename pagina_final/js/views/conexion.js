/* ===== Pantalla 1: Conexión (HealthyPi 5 + 3 nodos ESP32-C3) ===== */
(function () {
  // ---- Tarjetas de dispositivos, generadas desde DEVICES (common.js) ----
  $("#device-grid").innerHTML = DEVICE_IDS.map((id) => {
    const d = DEVICES[id];
    return `
    <div class="card device" data-device="${id}">
      <div class="card-head">
        <div><h2>${d.name}</h2><span class="muted small">${d.detail}</span></div>
        <span class="pill off" data-role="status">Desconectado</span>
      </div>
      <div>
        <div class="device-row"><span class="muted">Batería</span><span data-role="battery">--</span></div>
        <div class="device-row"><span class="muted">Señal (RSSI)</span><span data-role="rssi">--</span></div>
        <div class="device-row"><span class="muted">Sensores</span><span data-role="sensors" class="chips"></span></div>
      </div>
      <div class="actions">
        <button class="btn primary" data-role="connect">Conectar</button>
        <button class="btn" data-role="disconnect" disabled>Desconectar</button>
      </div>
    </div>`;
  }).join("");

  // ---- Vista previa ----
  const prevEcg = new StripChart($("#prev-ecg"), { color: getCss("--ecg"), min: -0.5, max: 1.5, fs: 125, seconds: 4, yLabel: "ECG", unit: "mV", xMinor: 0.2 });
  const prevEmg = new StripChart($("#prev-emg"), { color: getCss("--emg"), autoscale: true, floor: 0, minSpan: 200, fs: 50, seconds: 6, yLabel: "Envolvente", unit: "mV" });
  DataSource.on("ecg", (d) => { prevEcg.autoscale = d.real === true; prevEcg.setUnit(d.unit === "adc" ? "cuentas ADC" : "mV"); prevEcg.pushMany(d.samples); });
  DataSource.on("emgEnv", (d) => prevEmg.pushMany(d.samples));

  const SHORT = { "ecg": "ECG", "emg": "sEMG", "imu-pecho": "IMU", "imu-brazo": "IMU", "imu-antebrazo": "IMU" };

  function paintSensors() {
    if (Router.current !== "conexion") return;
    const s = State.get(), ch = Live.channelStatus();
    $$("#view-conexion .device").forEach((card) => {
      const id = card.dataset.device, on = s.devices[id].connected;
      $("[data-role=sensors]", card).innerHTML = DEVICES[id].channels.map((k) => {
        const st = on ? ch[k] : "off";
        const cls = st === "ok" ? "ok" : st === "off" ? "off" : "danger";
        const tip = st === "ok" ? "recibiendo" : st === "off" ? "desconectado" : st === "falla" ? "el nodo reporta falla" : "sin datos";
        return `<span class="pill ${cls}" title="${CHANNEL_NAMES[k]}: ${tip}">${SHORT[k]}</span>`;
      }).join(" ");
    });
    const c = Live.codo, p = Live.seg.pecho;
    $("#prev-codo").textContent = fmt(c.angle);
    $("#prev-pecho").textContent = p ? fmt(p.pitch, 1) : "--";
  }
  setInterval(paintSensors, 500);

  function paint() {
    const s = State.get();
    $$("#view-conexion .device").forEach((card) => {
      const id = card.dataset.device, d = s.devices[id];
      const st = $("[data-role=status]", card);
      st.className = "pill " + (d.connected ? "ok" : "off");
      st.textContent = d.connected ? "Conectado (BLE)" : "Desconectado";
      $("[data-role=battery]", card).innerHTML = d.connected ? batteryHTML(d.battery) : "--";
      $("[data-role=rssi]", card).textContent = d.connected && d.rssi != null ? d.rssi + " dBm" : "--";
      $("[data-role=connect]", card).disabled = d.connected;
      $("[data-role=disconnect]", card).disabled = !d.connected;
    });
    const off = DEVICE_IDS.filter((id) => !s.devices[id].connected);
    $("#go-calib").disabled = off.length > 0;
    $("#conn-hint").textContent = off.length ? "Falta conectar: " + off.map((id) => DEVICES[id].short).join(", ") : "Todos conectados ✓";
    $("#connect-all").disabled = off.length === 0;
    // aviso si el navegador no permite Bluetooth (Firefox, Safari, página sin https/localhost)
    const why = DataSource.bleWhyUnavailable();
    $("#ble-warning").hidden = !why;
    $("#ble-warning").textContent = why ? "⚠ " + why : "";
    refreshHeaderPills();
    paintSensors();
  }

  async function connectOne(id, btn) {
    if (btn) { btn.disabled = true; btn.textContent = "Buscando…"; }
    try {
      await DataSource.connect(id);
    } catch (err) {
      // el usuario cerró la ventana de Chrome sin elegir: no es un error
      if (err && err.name !== "NotFoundError") alert(`No se pudo conectar ${DEVICES[id].name}: ${err.message}`);
    }
    if (btn) btn.textContent = "Conectar";
    paint();
  }

  $$("#view-conexion .device").forEach((card) => {
    const id = card.dataset.device;
    $("[data-role=connect]", card).addEventListener("click", (e) => connectOne(id, e.currentTarget));
    $("[data-role=disconnect]", card).addEventListener("click", () => { DataSource.disconnect(id); paint(); });
  });

  // "Conectar siguiente": Chrome exige un clic por cada equipo Bluetooth
  $("#connect-all").addEventListener("click", () => {
    const s = State.get();
    const next = DEVICE_IDS.find((id) => !s.devices[id].connected);
    if (next) connectOne(next, $(`[data-device=${next}] [data-role=connect]`));
  });

  $("#go-calib").addEventListener("click", () => Router.go("calibracion"));
  DataSource.on("status", () => { if (Router.current === "conexion") paint(); });
  Router.register("conexion", { onEnter: paint });
})();
