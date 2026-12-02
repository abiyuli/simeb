/* ===== Ficha básica del paciente (no se guarda: solo sessionStorage) ===== */
(function () {
  const F = {
    nombre: "#pac-nombre", codigo: "#pac-codigo", dni: "#pac-dni", edad: "#pac-edad", sexo: "#pac-sexo",
    dx: "#pac-dx", evolMeses: "#pac-evol", lado: "#pac-lado", peso: "#pac-peso", talla: "#pac-talla"
  };
  const NUM = ["edad", "evolMeses", "peso", "talla"];

  // Paciente ficticio para pruebas
  const DEMO = { nombre: "Paciente Demo", codigo: "HC-000123", dni: "12345678", edad: 57, sexo: "Masculino",
                 dx: "ACV isquémico", evolMeses: 8, lado: "derecho", peso: 72.5, talla: 168 };

  function imc() {
    const p = Number($(F.peso).value), t = Number($(F.talla).value) / 100;
    $("#pac-imc").textContent = p && t ? (p / (t * t)).toFixed(1) + " kg/m²" : "--";
  }

  function fill(p) {
    for (const [k, sel] of Object.entries(F)) $(sel).value = p?.[k] ?? "";
    imc();
  }

  function read() {
    const p = {};
    for (const [k, sel] of Object.entries(F)) {
      const v = $(sel).value.trim();
      p[k] = NUM.includes(k) ? (v === "" ? null : Number(v)) : v;
    }
    return p;
  }

  $("#form-paciente").addEventListener("input", imc);

  $("#form-paciente").addEventListener("submit", (e) => {
    e.preventDefault();
    const p = read();
    State.update((s) => {
      s.patient = { ...p, savedAt: Date.now() };
      if (p.edad) s.thresholds.edad = p.edad;   // la edad alimenta la alarma de FC
    });
    refreshHeaderPatient();
    Router.go("conexion");
  });

  $("#pac-demo").addEventListener("click", () => fill(DEMO));
  $("#pac-clear").addEventListener("click", () => {
    if (!confirm("¿Borrar los datos del paciente?")) return;
    State.update((s) => { s.patient = null; });
    fill(null); refreshHeaderPatient();
  });

  Router.register("paciente", {
    onEnter() {
      const s = State.get();
      fill(s.patient);
      $("#pac-msg").textContent = s.patient ? "Ficha cargada para esta sesión." : "";
    }
  });
})();
