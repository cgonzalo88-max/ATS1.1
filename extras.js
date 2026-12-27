// Ingreso, permisos de trabajo, preguntas y revisión del supervisor
(() => {
  const $ = (id) => document.getElementById(id);
  const url = (window.APP_CONFIG || {}).APPS_SCRIPT_URL;
  const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  let user = null;
  try { user = JSON.parse(localStorage.getItem("ats_user")); } catch {}

  // Agrega la sesión a cada envío al servidor
  const realFetch = window.fetch.bind(window);
  window.fetch = (u, o) => {
    if (user && url && u === url && o && o.method === "POST") o = { ...o, body: JSON.stringify({ ...JSON.parse(o.body), token: user.token }) };
    return realFetch(u, o);
  };
  const post = async (data) => {
    const json = await (await window.fetch(url, { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: JSON.stringify(data) })).json();
    if (!json.ok) throw new Error(json.error);
    return json;
  };
  const logout = () => { localStorage.removeItem("ats_user"); location.reload(); };

  function showSession() {
    if (!url) return;
    if (!user) {
      $("loginBox").style.display = "flex";
      $("btnLogin").onclick = async () => {
        try {
          const r = await post({ action: "login", legajo: $("lLegajo").value.trim(), pin: $("lPin").value.trim() });
          localStorage.setItem("ats_user", JSON.stringify(r.user));
          location.reload();
        } catch (e) { $("loginError").textContent = e.message || "Sin conexión."; }
      };
      return;
    }
    $("userBar").innerHTML = `${esc(user.nombre)}${user.rol === "SUPERVISOR" ? " (Supervisor)" : ""} <button type="button" class="btn-icon">Salir de sesión</button>`;
    $("userBar").querySelector("button").onclick = logout;
    $("pNombre").value = user.nombre;
    $("pLegajo").value = user.legajo;
    $("pNombre").readOnly = $("pLegajo").readOnly = true;
  }

  function renderPermits(ats, canEdit) {
    const box = $("permitsBox");
    const open = [...box.querySelectorAll("details[open]")].map((d) => d.dataset.id);
    ats.permiso = ats.permiso || {};
    box.innerHTML = window.PERMISOS.map((b) => `
      <details data-id="${b.id}" ${open.includes(b.id) ? "open" : ""}>
        <summary>${esc(b.titulo)} <small>${b.items.filter((_, i) => ats.permiso[b.id + "_" + i]).length}/${b.items.length}</small></summary>
        ${b.items.map((q, i) => `<div class="permit-row"><span>${esc(q)}</span><select data-k="${b.id}_${i}" ${canEdit ? "" : "disabled"}>
          ${["", "SI", "NO", "N/A"].map((o) => `<option value="${o}" ${(ats.permiso[b.id + "_" + i] || "") === o ? "selected" : ""}>${o || "—"}</option>`).join("")}
        </select></div>`).join("")}
      </details>`).join("");
    box.onchange = (e) => {
      ats.permiso[e.target.dataset.k] = e.target.value;
      const d = e.target.closest("details");
      d.querySelector("small").textContent = `${[...d.querySelectorAll("select")].filter((s) => s.value).length}/${d.querySelectorAll("select").length}`;
    };
  }

  // Devuelve un mensaje si los permisos impiden cerrar
  function permitError(ats) {
    for (const b of window.PERMISOS) {
      const v = b.items.map((_, i) => (ats.permiso || {})[b.id + "_" + i]);
      if (!v.some(Boolean)) continue;
      if (v.some((x) => !x)) return `Completá: ${b.titulo}`;
      if (v.some((x, i) => x === "NO" && !b.items[i].includes("requerirá"))) return `Hay un NO en ${b.titulo}. No se puede cerrar.`;
    }
    return "";
  }

  function live(ats) {
    $("answersBody").innerHTML = (ats.respuestas || []).map((r) => `<tr><td>${esc(r.nombre)}</td><td>${esc(r.pregunta)}</td><td>${esc(r.respuesta) || "<i>Pendiente</i>"}</td></tr>`).join("");
    const rev = ats.revision;
    $("reviewStatus").textContent = rev ? `${rev.resultado === "APROBADO" ? "🟢 APROBADO" : "🟡 CORREGIR"} · ${rev.nombre} · ${new Date(rev.fecha).toLocaleString("es-AR")}${rev.obs ? " · " + rev.obs : ""}` : "Sin revisión del supervisor.";
    $("supervisorBox").style.display = user && user.rol === "SUPERVISOR" && ats.estado === "CERRADO" ? "block" : "none";
    if ($("quizBox").dataset.ats !== ats.nAts) { $("quizBox").innerHTML = ""; $("quizBox").dataset.ats = ats.nAts; }
  }

  async function loadQuestions() {
    const { ats } = window.ATS;
    try {
      const { preguntas } = await post({ action: "getQuestions", nAts: ats.nAts });
      $("quizBox").innerHTML = preguntas.map((p, i) => `<label>${i + 1}. ${esc(p.pregunta)}</label><textarea data-q="${esc(p.pregunta)}">${esc(p.respuesta)}</textarea>`).join("") + `<button type="button" class="btn btn-secondary">Enviar respuestas</button>`;
      $("quizBox").querySelector("button").onclick = async () => {
        const respuestas = [...$("quizBox").querySelectorAll("textarea")].map((t) => ({ pregunta: t.dataset.q, respuesta: t.value.trim() }));
        if (respuestas.some((r) => !r.respuesta)) return alert("Respondé todas las preguntas.");
        try { await post({ action: "saveAnswers", nAts: ats.nAts, respuestas }); alert("Respuestas guardadas."); window.ATS.refresh(); }
        catch (e) { alert(e.message); }
      };
    } catch (e) { alert(e.message || "Sin conexión."); }
  }

  async function review(resultado) {
    const obs = $("reviewObs").value.trim();
    if (resultado === "CORREGIR" && !obs) return alert("Indicá qué hay que corregir.");
    try { await post({ action: "review", nAts: window.ATS.ats.nAts, resultado, obs }); $("reviewObs").value = ""; window.ATS.refresh(); }
    catch (e) { alert(e.message); }
  }

  window.Extras = { render: (ats, canEdit) => { renderPermits(ats, canEdit); live(ats); }, live, permitError };
  document.addEventListener("DOMContentLoaded", () => {
    showSession();
    $("btnQuestions").onclick = loadQuestions;
    $("btnApprove").onclick = () => review("APROBADO");
    $("btnCorrect").onclick = () => review("CORREGIR");
    window.addEventListener("beforeprint", () => document.querySelectorAll("#permitsBox details").forEach((d) => (d.open = true)));
  });
})();
