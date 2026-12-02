/* =========================================================
   app.js — arranque: conecta eventos globales y el router
   ========================================================= */
(function init() {
  // Al recargar la página, las conexiones BLE se pierden: lo reflejamos en el estado.
  State.update((s) => DEVICE_IDS.forEach((id) => (s.devices[id].connected = false)));

  $("#btn-logout").addEventListener("click", () => {
    if (confirm("¿Cerrar sesión? Se borrarán la ficha del paciente, la calibración y el resumen.")) Auth.logout();
  });

  refreshHeaderPills();
  refreshHeaderPatient();
  Router.init();
})();
