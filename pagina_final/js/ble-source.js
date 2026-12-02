/* =========================================================
   ble-source.js — FUENTE DE DATOS REAL (Web Bluetooth)
   ---------------------------------------------------------
   Emite los eventos que usa data-source.js.
   Requisitos: Google Chrome o Edge, y la página abierta con
   https:// o http://localhost (Web Bluetooth no funciona en Safari/Firefox).

   HealthyPi 5 (firmware original). UUID tomados de ProtoCentral OpenView
   (licencia MIT, lib/boards/descriptors/healthypi.dart):
     ECG  servicio 0x1122 · característica 0x1424 → N muestras int32 little-endian, 125 Hz (cuentas del ADC)
          La página las filtra antes de graficarlas (js/filters.js).
     FC   servicio Heart Rate 0x180D · característica 0x2A37 → FC en el byte 1 (estándar Bluetooth SIG)
     Batería (si el firmware la expone): servicio 0x180F · característica 0x2A19

   Nodos ESP32-C3 (CONTRATO PROPUESTO, el firmware debe respetarlo):
     Nombre BLE: FISIO-PECHO, FISIO-BRAZO, FISIO-ANTEBRAZO
     Servicio  NODE_SVC  · característica NODE_DATA (notify)
     Cada notificación lleva 1 o más paquetes de 8 bytes, little-endian:
       [0]    uint8  número de secuencia
       [1]    uint8  flags: bit0 = IMU OK, bit1 = MyoWare OK, bit2 = batería baja
       [2..3] int16  inclinación del segmento en el plano sagital × 100 (0,01°)
       [4..5] int16  velocidad angular en el plano sagital × 10 (0,1 °/s)
       [6..7] uint16 envolvente sEMG en mV (0xFFFF si el nodo no tiene MyoWare; solo PECHO la envía)
     A 50 Hz: el ESP32-C3 lee la salida ENV a ≥1 kHz y envía el promedio cada 20 ms.
     Batería: servicio estándar 0x180F · 0x2A19 (porcentaje).
   ========================================================= */

const HP_BLE = {
  svcEcg:  "00001122-0000-1000-8000-00805f9b34fb",
  charEcg: "00001424-0000-1000-8000-00805f9b34fb",
  svcHr:   "heart_rate",                 // 0x180D
  charHr:  "heart_rate_measurement"      // 0x2A37
};
const NODE_BLE = {
  svc:  "edc935ae-0ca3-4cab-8871-14f9cf71d908",
  data: "b82b6049-dd55-441f-a1ca-6e06d60a89f3",
  names: { pecho: "FISIO-PECHO", brazo: "FISIO-BRAZO", antebrazo: "FISIO-ANTEBRAZO" }
};

function createBleSource(emit) {
  const conns = {};   // id -> { device, userClosed, battery }

  const available = () => !!(navigator.bluetooth && window.isSecureContext);
  function whyUnavailable() {
    if (!navigator.bluetooth) return "Este navegador no tiene Web Bluetooth. Abre la página en Google Chrome o Microsoft Edge (en Android o en la laptop).";
    if (!window.isSecureContext) return "Web Bluetooth necesita abrir la página con https:// o http://localhost (ver README).";
    return null;
  }

  const status = (id, connected) =>
    emit("status", { device: id, connected, battery: conns[id]?.battery ?? null, rssi: null, real: true });

  async function setupBattery(id, server) {
    try {
      const svc = await server.getPrimaryService("battery_service");
      const ch = await svc.getCharacteristic("battery_level");
      const read = (v) => { conns[id].battery = v.getUint8(0); status(id, true); };
      read(await ch.readValue());
      ch.addEventListener("characteristicvaluechanged", (e) => read(e.target.value));
      await ch.startNotifications().catch(() => {});
    } catch { /* el dispositivo no publica batería: se muestra "--" */ }
  }

  /* Conversión de cuentas del ADC del MAX30001 a mV (hoja de datos del MAX30001):
       V_ECG (mV) = ADC × V_REF / (2^17 × G_ECG),  V_REF = 1000 mV, ADC de 18 bits con signo.
     G_ECG = ganancia del canal ECG (20, 40, 80 o 160 V/V) configurada en el firmware del HealthyPi 5
     (registro CNFG_ECG, bits ECG_GAIN[1:0]). VERIFICAR el valor en el firmware antes de usarlo.
     Si se deja en null, la gráfica muestra "cuentas ADC" en vez de mV. */
  const ECG_VREF_MV = 1000;
  const ECG_GAIN = null;   // p. ej. 20, 40, 80 o 160
  const adcToMv = (c) => (c * ECG_VREF_MV) / (131072 * ECG_GAIN);

  async function connect(id) {
    const why = whyUnavailable();
    if (why) throw new Error(why);
    // requestDevice debe ser lo primero: Chrome exige que venga directo del clic del usuario
    const device = await navigator.bluetooth.requestDevice(id === "hp"
      ? { filters: [{ namePrefix: "healthypi" }, { namePrefix: "HealthyPi" }, { services: [HP_BLE.svcEcg] }],
          optionalServices: [HP_BLE.svcEcg, HP_BLE.svcHr, "battery_service"] }
      : { filters: [{ name: NODE_BLE.names[id] }],
          optionalServices: [NODE_BLE.svc, "battery_service"] });

    const c = (conns[id] = { device, userClosed: false, battery: null });
    device.addEventListener("gattserverdisconnected", () => {
      const byUser = c.userClosed;
      status(id, false);
      delete conns[id];
      if (!byUser) emit("linkLost", { device: id });
    });

    const server = await device.gatt.connect();
    if (id === "hp") {
      const ecgCh = await (await server.getPrimaryService(HP_BLE.svcEcg)).getCharacteristic(HP_BLE.charEcg);
      const ecgFiltro = createEcgFilter(125, 60);     // js/filters.js: pasa altos 0,5 Hz + notch 60 Hz + pasa bajos 40 Hz
      let filtroPrevio = null;
      ecgCh.addEventListener("characteristicvaluechanged", (e) => {
        const v = e.target.value, n = v.byteLength >> 2, s = new Array(n);
        const filtrar = State.get().thresholds.ecgFilter !== false;   // Ajustes → "Filtrar el ECG"
        if (filtrar !== filtroPrevio) { ecgFiltro.reset(); filtroPrevio = filtrar; }
        for (let i = 0; i < n; i++) { const x = v.getInt32(i * 4, true); s[i] = filtrar ? ecgFiltro.process(x) : x; }
        if (ECG_GAIN) emit("ecg", { device: "hp", samples: s.map(adcToMv), fs: 125, unit: "mV", real: true });
        else emit("ecg", { device: "hp", samples: s, fs: 125, unit: "adc", real: true });
      });
      await ecgCh.startNotifications();
      try {
        const hrCh = await (await server.getPrimaryService(HP_BLE.svcHr)).getCharacteristic(HP_BLE.charHr);
        hrCh.addEventListener("characteristicvaluechanged", (e) => {
          const v = e.target.value, flags = v.getUint8(0);
          const bpm = flags & 0x01 ? v.getUint16(1, true) : v.getUint8(1);
          if (bpm > 0) emit("hr", { device: "hp", bpm });
        });
        await hrCh.startNotifications();
      } catch (err) { console.warn("[BLE] HealthyPi 5 sin servicio de FC:", err); }
    } else {
      const ch = await (await server.getPrimaryService(NODE_BLE.svc)).getCharacteristic(NODE_BLE.data);
      ch.addEventListener("characteristicvaluechanged", (e) => parseNode(id, e.target.value));
      await ch.startNotifications();
    }
    await setupBattery(id, server);
    status(id, true);
    return true;
  }

  function parseNode(id, v) {
    const env = [];
    for (let off = 0; off + 8 <= v.byteLength; off += 8) {
      const flags = v.getUint8(off + 1);
      emit("seg", {
        device: id, seg: id,
        pitch: v.getInt16(off + 2, true) / 100,
        gyro: v.getInt16(off + 4, true) / 10,
        flags: { imuOk: !!(flags & 1), ...(id === "pecho" ? { emgOk: !!(flags & 2) } : {}), batLow: !!(flags & 4) }
      });
      const e = v.getUint16(off + 6, true);
      if (e !== 0xffff) env.push(e);
    }
    if (env.length) emit("emgEnv", { device: id, samples: env, fs: 50 });
  }

  function disconnect(id) {
    const c = conns[id];
    if (!c) return status(id, false);
    c.userClosed = true;
    try { c.device.gatt.disconnect(); } catch {}
  }

  return { connect, disconnect, available, whyUnavailable };
}
