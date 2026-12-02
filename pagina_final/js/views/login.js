/* ===== Login (usuario de prueba, sin servidor) ===== */
(function () {
  $("#form-login").addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = $("#login-btn"), err = $("#login-error");
    err.textContent = ""; btn.disabled = true; btn.textContent = "Verificando…";
    try {
      await Auth.login($("#login-user").value, $("#login-pass").value);
      $("#login-pass").value = "";
      refreshHeaderPatient();
      Router.go("paciente");
    } catch (ex) {
      err.textContent = ex.message;
    }
    btn.disabled = false; btn.textContent = "Ingresar";
  });
  Router.register("login", { onEnter: () => setTimeout(() => $("#login-user").focus(), 0) });
})();
