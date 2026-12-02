/* ===== Resumen temporal de la sesión (no se guarda) ===== */
(function () {
  // Gráfica estática de una serie, con ejes y unidades. Eje x = tiempo de la sesión.
  function drawSeries(canvas, data, color, yTitle, durationSec) {
    const r = canvas.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
    canvas.width = r.width * dpr; canvas.height = r.height * dpr;
    const ctx = canvas.getContext("2d"); ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const w = r.width, h = r.height;
    ctx.clearRect(0, 0, w, h);
    if (!data || data.length < 2) return;
    const dMin = Math.min(...data), dMax = Math.max(...data);
    let min = dMin, max = dMax;
    const m = (max - min) * 0.1 || 1; min -= m; max += m;
    const { step } = niceTicks(min, max, 3);
    min = Math.floor(min / step) * step; max = Math.ceil(max / step) * step;
    if (dMin >= 0 && min < 0) min = 0;      // FC, envolvente y ángulo no son negativos
    const inMin = durationSec >= 120, dur = inMin ? durationSec / 60 : durationSec;
    const area = { x: AXIS_M.l, y: AXIS_M.t, w: w - AXIS_M.l - AXIS_M.r, h: h - AXIS_M.t - AXIS_M.b };
    const { X, Y } = drawAxes(ctx, area, {
      xMin: 0, xMax: dur || 1, yMin: min, yMax: max, yCount: 3,
      xTitle: inMin ? "Tiempo de sesión (min)" : "Tiempo de sesión (s)", yTitle
    }, axisColors());
    ctx.strokeStyle = color; ctx.lineWidth = 1.8; ctx.lineJoin = "round"; ctx.beginPath();
    data.forEach((v, i) => { const x = X((i / (data.length - 1)) * dur), y = Y(v); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
    ctx.stroke();
  }

  const row = (name, o, unit, d = 0) => !o
    ? `<tr><td>${name}</td><td class="num">--</td><td class="num">--</td><td class="num">--</td></tr>`
    : `<tr><td>${name} <span class="muted">(${unit})</span></td><td class="num">${fmt(o.min, d)}</td><td class="num">${fmt(o.avg, d)}</td><td class="num">${fmt(o.max, d)}</td></tr>`;
  const one = (name, val) => `<tr><td>${name}</td><td></td><td class="num">${val}</td><td></td></tr>`;

  function paint() {
    const sm = State.get().summary;
    $("#resumen-empty").hidden = !!sm;
    $("#resumen-body").hidden = !sm;
    if (!sm) return;
    $("#r-patient").textContent = patientLabel(sm.patient) || "sin ficha";
    $("#r-date").textContent = new Date(sm.endedAt).toLocaleString("es-PE");
    $("#r-dur").textContent = fmtTime(sm.durationSec);
    $("#r-reps").textContent = sm.reps;
    $("#r-rom").textContent = sm.codo ? fmt(sm.codo.max - sm.codo.min) : "--";
    $("#r-alerts").textContent = sm.alerts.length;
    $("#r-table").innerHTML =
      row("Frecuencia cardiaca", sm.hr, "lpm") +
      row("Envolvente sEMG bíceps", sm.emg, "mV", 1) +
      row("Ángulo del codo", sm.codo, "°") +
      one("Velocidad angular máx. al extender", fmt(sm.velExt) + " °/s") +
      one("Velocidad angular máx. al flexionar", fmt(sm.velFlex) + " °/s") +
      one("FC de reposo (calibración)", fmt(sm.hrRest) + " lpm") +
      one("Límite de FC alta aplicado", sm.hrLimit ? `${fmt(sm.hrLimit.effective)} lpm (${sm.hrLimit.source})` : "--") +
      one("Envolvente en reposo (calibración)", fmt(sm.emgRest, 1) + " mV") +
      one("Envolvente máx. / reposo", sm.emg && sm.emgRest ? "×" + fmt(sm.emg.max / sm.emgRest, 1) : "--");
    const v = sm.validation || {}, rec = [0, 45, 90].filter((a) => v[a]);
    $("#r-valid").innerHTML = rec.length ? `
      <h3 style="margin-top:16px">Validación con goniómetro (exigencia 5)</h3>
      <table><thead><tr><th>Goniómetro</th><th class="num">IMU</th><th class="num">Error</th><th>Resultado</th></tr></thead><tbody>${
        rec.map((a) => `<tr><td>${a}°</td><td class="num">${fmt(v[a].imu, 1)}°</td><td class="num">${fmt(v[a].err, 1)}°</td><td>${
          Math.abs(v[a].err) <= 10 ? '<span class="pill ok">Cumple</span>' : '<span class="pill danger">No cumple</span>'}</td></tr>`).join("")
      }</tbody></table>` : "";
    $("#r-alert-list").innerHTML = sm.alerts.length
      ? sm.alerts.map((a) => `<li><span class="time">${fmtTime(a.t)}</span><span>${a.msg}</span></li>`).join("")
      : `<li class="empty">No hubo alertas</li>`;
    requestAnimationFrame(() => {
      drawSeries($("#r-ch-hr"), sm.hrSeries, getCss("--ecg"), "FC (lpm)", sm.durationSec);
      drawSeries($("#r-ch-emg"), sm.emgSeries, getCss("--emg"), "Envolvente (mV)", sm.durationSec);
      drawSeries($("#r-ch-codo"), sm.codoSeries, getCss("--imu"), "Ángulo (°)", sm.durationSec);
    });
  }

  Router.register("resumen", { onEnter: paint });
})();
