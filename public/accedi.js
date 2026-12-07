/* Configuratore voli — pagina di accesso: Microsoft (Entra ID), Keycloak e/o email e password. */
(function () {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const next = new URLSearchParams(location.search).get("next") || "/";
  const login = $("login-form");
  const register = $("register-form");
  let options = { entra: false, keycloak: false, password: false, signup: false };

  // ── mostra/nascondi password ──
  document.querySelectorAll(".reveal").forEach((b) =>
    b.addEventListener("click", () => {
      const input = b.previousElementSibling;
      const show = input.type === "password";
      input.type = show ? "text" : "password";
      b.textContent = show ? "Nascondi" : "Mostra";
      b.setAttribute("aria-label", show ? "Nascondi la password" : "Mostra la password");
    }),
  );

  // ── errori accanto ai campi ──
  function clearErrors(form) {
    form.querySelector(".field-err").hidden = true;
    form.querySelectorAll("[aria-invalid]").forEach((i) => i.removeAttribute("aria-invalid"));
  }
  function showError(form, message, fields = []) {
    const box = form.querySelector(".field-err");
    box.textContent = message;
    box.hidden = false;
    let first = null;
    for (const f of fields) {
      const input = form.elements[f.path];
      if (input) {
        input.setAttribute("aria-invalid", "true");
        first ??= input;
      }
    }
    // senza un campo preciso (es. password sbagliata) si riparte dalla password, già selezionata
    const target = first || form.elements.password || form.querySelector("input");
    target.focus();
    if (!first && target.select) target.select();
  }
  /** Controllo nella pagina prima di inviare: il server ricontrolla comunque tutto. */
  function check(form, rules) {
    for (const [name, test, message] of rules) {
      if (!test(form.elements[name].value)) {
        showError(form, message, [{ path: name }]);
        return false;
      }
    }
    return true;
  }
  const isEmail = (v) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.trim());

  async function submit(form, url, body, button) {
    const label = button.textContent;
    button.disabled = true;
    button.textContent = "Un momento…";
    try {
      const res = await UI.api(url, { method: "POST", body: { ...body, next } });
      location.href = res.redirect || "/";
    } catch (err) {
      const fields = (err.data && err.data.errors) || [];
      showError(form, fields.length === 1 ? fields[0].message : err.message, fields);
      button.disabled = false;
      button.textContent = label;
    }
  }

  login.addEventListener("submit", (e) => {
    e.preventDefault();
    clearErrors(login);
    if (!check(login, [["email", isEmail, "Scrivi un indirizzo email valido."], ["password", (v) => v.length > 0, "Scrivi la password."]])) return;
    submit(login, "/auth/password/login", { email: login.elements.email.value, password: login.elements.password.value }, login.querySelector("[type=submit]"));
  });

  register.addEventListener("submit", (e) => {
    e.preventDefault();
    clearErrors(register);
    const ok = check(register, [
      ["name", (v) => v.trim().length > 0, "Scrivi il tuo nome."],
      ["email", isEmail, "Scrivi un indirizzo email valido."],
      ["password", (v) => v.length >= 10, "La password deve avere almeno 10 caratteri."],
    ]);
    if (!ok) return;
    const f = register.elements;
    submit(register, "/auth/password/register", { name: f.name.value, email: f.email.value, password: f.password.value }, register.querySelector("[type=submit]"));
  });

  // ── accesso / registrazione ──
  function mode(which) {
    const signup = which === "register";
    login.hidden = signup || !options.password;
    register.hidden = !signup;
    $("title").textContent = signup ? "Crea un account" : "Accedi";
    $("entra").hidden = signup || !options.entra;
    $("keycloak").hidden = signup || !options.keycloak;
    $("or").hidden = signup || !((options.entra || options.keycloak) && options.password);
    const sw = $("switch");
    sw.hidden = !options.signup;
    sw.innerHTML = signup ? 'Hai già un account? <a href="#" data-mode="login">Accedi</a>' : 'Non hai un account? <a href="#" data-mode="register">Creane uno</a>';
    (signup ? register : login).querySelector("input")?.focus();
  }
  $("switch").addEventListener("click", (e) => {
    const a = e.target.closest("[data-mode]");
    if (!a) return;
    e.preventDefault();
    mode(a.dataset.mode);
  });

  (async () => {
    try {
      options = await UI.api("/auth/options");
    } catch {
      /* resta tutto nascosto: messaggio sotto */
    }
    $("entra").href = `/auth/entra?next=${encodeURIComponent(next)}`;
    $("keycloak").href = `/auth/keycloak?next=${encodeURIComponent(next)}`;
    $("none").hidden = options.entra || options.keycloak || options.password;
    mode(location.hash === "#registrati" && options.signup ? "register" : "login");
  })();
})();
