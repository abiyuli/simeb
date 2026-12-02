/* ===== Ajustes de umbrales ===== */
(function () {
  const numFields = ["edad", "fcRestMargin", "fcMaxPct", "fcMin", "batLow", "disconnectSec", "refreshMs"];

  // Vista previa de los límites con los valores del formulario (sin guardar aún)
  function preview() {
    const s = State.get();
    Object.assign(s.thresholds, Object.fromEntries(numFields.map((k) => [k, Number($("#" + k).value)])), { betabloq: $("#betabloq").checked });
    const L = computeHrLimits(s);
    $("#hr-limits").innerHTML = `
      <tr><td>FCmáx estimada (${L.formula})</td><td class="num">${fmt(L.fcMaxEst)} lpm</td></tr>
      <tr><td>Límite absoluto (${s.thresholds.fcMaxPct} %)</td><td class="num">${fmt(L.absolute)} lpm</td></tr>
      <tr><td>Límite relativo (reposo ${s.calib.hrRest != null ? fmt(s.calib.hrRest) : "--"} + ${s.thresholds.fcRestMargin})</td>
          <td class="num">${L.relative != null ? fmt(L.relative) + " lpm" : '<span class="muted">calibrar FC de reposo</span>'}</td></tr>
      <tr><td><b>Límite que se aplicará</b></td><td class="num"><b>${fmt(L.effective)} lpm</b> (${L.source})</td></tr>`;
  }
  $("#form-ajustes").addEventListener("input", preview);

  function load() {
    const th = State.get().thresholds;
    numFields.forEach((k) => ($("#" + k).value = th[k]));
    $("#soundOn").checked = th.soundOn;
    $("#betabloq").checked = th.betabloq;
    $("#invertCodo").checked = th.invertCodo;
    $("#ecgFilter").checked = th.ecgFilter !== false;
    $("#saved-msg").textContent = "";
    preview();
  }

  $("#form-ajustes").addEventListener("submit", (e) => {
    e.preventDefault();
    const vals = Object.fromEntries(numFields.map((k) => [k, Number($("#" + k).value)]));
    State.update((s) => { if (s.patient) s.patient.edad = vals.edad; Object.assign(s.thresholds, vals, { soundOn: $("#soundOn").checked, betabloq: $("#betabloq").checked, invertCodo: $("#invertCodo").checked, ecgFilter: $("#ecgFilter").checked }); });
    Live.refreshCalib();
    if (vals.fcMin >= computeHrLimits().effective) alert("Atención: la FC mínima es mayor o igual al límite de FC alta.");
    refreshHeaderPatient();
    $("#saved-msg").textContent = "✓ Guardado (válido mientras la página esté abierta)";
  });

  $("#reset-ajustes").addEventListener("click", () => {
    State.update((s) => { s.thresholds = { ...DEFAULT_THRESHOLDS, edad: s.patient?.edad || DEFAULT_THRESHOLDS.edad }; });
    load();
    $("#saved-msg").textContent = "Valores por defecto restaurados";
  });

  $("#test-sound").addEventListener("click", () => beep());
  Router.register("ajustes", { onEnter: load });
})();
