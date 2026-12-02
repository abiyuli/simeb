/* ===== Pantalla 2: Calibración ===== */
(function () {
  const IMU_SEC = 5, EMG_SEC = 5, HR_REST_SEC = 30;
  const STILL_PECHO = 1.5;     // ° — desviación estándar máxima del pecho para aceptar la postura
  const STILL_CODO = 2.0;      // ° — desviación estándar máxima del ángulo relativo del codo
  const VALID_TOL = 10;        // ° — exigencia 5
  let hrBuf = null, emgBuf = null;

  DataSource.on("hr", (d) => { if (hrBuf) hrBuf.push(d.bpm); });
  DataSource.on("emgAmp", (d) => { if (emgBuf) emgBuf.push(d.amp); });

  // lectura en vivo
  setInterval(() => {
    if (Router.current !== "calibracion") return;
    $("#cal-codo").textContent = fmt(Live.codo.angle);
    $("#cal-pecho").textContent = Live.seg.pecho ? fmt(Live.seg.pecho.pitch, 1) : "--";
    $("#cal-emg").textContent = fmt(Live.emgAmp);
    $("#cal-hr").textContent = fmt(Live.hr);
    paintValidation(false);
  }, 250);

  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  async function progress(card, seconds, onTick) {
    const bar = $("[data-role=bar]", card), steps = seconds * 10;
    for (let i = 1; i <= steps; i++) { await wait(100); bar.style.width = (i / steps) * 100 + "%"; onTick && onTick(); }
  }

  function paint() {
    const c = State.get().calib;
    const set = (sel, done, txt) => {
      const card = $(sel);
      card.classList.toggle("done", done);
      $("[data-role=result]", card).textContent = txt;
      $("[data-role=bar]", card).style.width = done ? "100%" : "0";
    };
    if (!$("#calib-imu").dataset.busy)
      set("#calib-imu", c.imuDone, c.imuDone ? `✓ Postura estable. Referencia: ${fmt(c.gonioRef)}° con goniómetro; pecho a ${fmt(c.pechoRef, 1)}°` : "Sin calibrar");
    if (!$("#calib-emg").dataset.busy)
      set("#calib-emg", c.emgDone, c.emgDone ? `✓ Envolvente en reposo: ${fmt(c.emgRest, 1)} mV` : "Sin registrar");
    if (!hrBuf)
      set("#calib-hr", c.hrDone, c.hrDone ? `✓ FC de reposo: ${fmt(c.hrRest)} lpm → límite ${fmt(computeHrLimits().effective)} lpm` : "Sin registrar");
    if (c.gonioRef != null && !$("#gonio-ref").value) $("#gonio-ref").value = c.gonioRef;
    $("#go-monitor").disabled = !(c.imuDone && c.emgDone && c.hrDone);
    paintValidation(true);
  }

  // ---- Paso 1: postura e IMU ----
  $("#calib-imu [data-role=run]").addEventListener("click", async () => {
    const s = State.get(), card = $("#calib-imu"), res = $("[data-role=result]", card);
    const off = ["pecho", "brazo", "antebrazo"].filter((id) => !s.devices[id].connected);
    if (off.length) return alert("Conecta primero: " + off.map((id) => DEVICES[id].name).join(", "));
    const g = Number($("#gonio-ref").value);
    if ($("#gonio-ref").value === "" || !(g >= 0 && g <= 150)) return alert("Ingresa el ángulo del codo medido con el goniómetro (0 a 150°).");
    const btn = $("[data-role=run]", card);
    btn.disabled = true; card.dataset.busy = "1";
    res.textContent = "Midiendo… el paciente debe quedarse quieto";
    const pecho = [], rel = [];
    await progress(card, IMU_SEC, () => {
      const P = Live.seg.pecho, B = Live.seg.brazo, A = Live.seg.antebrazo, now = performance.now();
      if (P && now - P.t < 500) pecho.push(P.pitch);
      if (B && A && now - B.t < 500 && now - A.t < 500) rel.push(wrap180(A.pitch - B.pitch));
    });
    btn.disabled = false; delete card.dataset.busy;
    if (pecho.length < IMU_SEC * 5 || rel.length < IMU_SEC * 5) {
      res.textContent = "✗ No llegaron suficientes datos de los IMU. Revisa la conexión y repite.";
      return;
    }
    const sp = std(pecho), sr = std(rel);
    if (sp > STILL_PECHO || sr > STILL_CODO) {
      res.textContent = `✗ Se detectó movimiento (pecho ±${fmt(sp, 1)}°, codo ±${fmt(sr, 1)}°). Pide al paciente que se quede quieto y repite.`;
      return;
    }
    State.update((st) => Object.assign(st.calib, {
      imuDone: true, gonioRef: g, relRef: mean(rel), pechoRef: mean(pecho),
      validation: { 0: null, 45: null, 90: null }, at: Date.now()
    }));
    Live.refreshCalib();
    paint();
  });

  // ---- Paso 2: sEMG en reposo ----
  $("#calib-emg [data-role=run]").addEventListener("click", async () => {
    if (!State.get().devices.pecho.connected) return alert("Conecta primero el nodo central (MyoWare 2.0).");
    const card = $("#calib-emg"), btn = $("[data-role=run]", card), res = $("[data-role=result]", card);
    btn.disabled = true; card.dataset.busy = "1"; emgBuf = [];
    res.textContent = "Midiendo… bíceps relajado";
    await progress(card, EMG_SEC);
    const vals = emgBuf; emgBuf = null; btn.disabled = false; delete card.dataset.busy;
    if (vals.length < 3) { res.textContent = "✗ No llegaron datos del sEMG. Revisa el MyoWare y los electrodos."; return; }
    State.update((st) => Object.assign(st.calib, { emgDone: true, emgRest: mean(vals), at: Date.now() }));
    paint();
  });

  // ---- Paso 3: FC de reposo (promedio de 30 s o manual) ----
  $("#calib-hr [data-role=run]").addEventListener("click", async () => {
    if (!State.get().devices.hp.connected) return alert("Conecta primero el HealthyPi 5.");
    const card = $("#calib-hr"), btn = $("[data-role=run]", card), res = $("[data-role=result]", card);
    btn.disabled = true; hrBuf = [];
    res.textContent = "Midiendo… paciente en reposo";
    await progress(card, HR_REST_SEC);
    const vals = hrBuf; hrBuf = null; btn.disabled = false;
    if (!vals.length) { res.textContent = "✗ No llegaron datos de FC. Revisa el HealthyPi 5 y los electrodos."; return; }
    setHrRest(mean(vals));
  });
  function setHrRest(v) {
    State.update((st) => Object.assign(st.calib, { hrRest: Math.round(v), hrDone: true, at: Date.now() }));
    paint();
  }
  $("#hr-rest-set").addEventListener("click", () => {
    const v = Number($("#hr-rest-manual").value);
    if (!(v >= 40 && v <= 120)) return alert("Ingresa una FC de reposo entre 40 y 120 lpm.");
    setHrRest(v);
  });

  // ---- Validación con goniómetro (exigencia 5) ----
  function paintValidation(full) {
    const c = State.get().calib, tb = $("#valid-table");
    if (full || !tb.children.length) {
      tb.innerHTML = [0, 45, 90].map((a) => `
        <tr data-angle="${a}"><td>${a}°</td><td class="num" data-role="imu">--</td><td class="num" data-role="err">--</td>
        <td data-role="ok">--</td><td><button type="button" class="btn small-btn" data-role="rec">Registrar</button></td></tr>`).join("");
      $$("[data-role=rec]", tb).forEach((b) => b.addEventListener("click", () => record(Number(b.closest("tr").dataset.angle))));
    }
    $$("tr", tb).forEach((tr) => {
      const a = tr.dataset.angle, v = c.validation?.[a];
      $("[data-role=rec]", tr).disabled = !c.imuDone;
      if (v) {
        $("[data-role=imu]", tr).textContent = fmt(v.imu, 1) + "°";
        $("[data-role=err]", tr).textContent = (v.err >= 0 ? "+" : "") + fmt(v.err, 1) + "°";
        $("[data-role=ok]", tr).innerHTML = Math.abs(v.err) <= VALID_TOL ? '<span class="pill ok">Cumple</span>' : '<span class="pill danger">No cumple</span>';
      } else {
        $("[data-role=imu]", tr).textContent = fmt(Live.codo.angle, 1) + (Live.codo.angle != null ? "° (en vivo)" : "");
        $("[data-role=err]", tr).textContent = "--"; $("[data-role=ok]", tr).textContent = "--";
      }
    });
  }
  function record(a) {
    const v = Live.codo.angle;
    if (v == null) return alert("No llegan datos de los IMU de brazo y antebrazo.");
    State.update((st) => { st.calib.validation = { ...st.calib.validation, [a]: { imu: v, err: v - a } }; });
    paintValidation(true);
  }

  $("#go-monitor").addEventListener("click", () => Router.go("monitoreo"));
  Router.register("calibracion", { onEnter: paint });
})();
