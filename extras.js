// Ingreso, permisos de trabajo, preguntas y revisión del supervisor
(() => {
  const $ = (id) => document.getElementById(id);
  const url = (window.APP_CONFIG || {}).APPS_SCRIPT_URL;
  const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const plain = (s) => String(s).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();

// Letras que hay que cambiar para pasar de una palabra a otra
function distance(a, b) {
  let prev = [...Array(b.length + 1).keys()];
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = row;
  }
  return prev[b.length];
}

// ¿El texto contiene la frase, aun con errores de escritura?
function near(text, phrase) {
  const words = plain(text).split(/[^a-z0-9]+/);
  const keys = plain(phrase).split(/[^a-z0-9]+/).filter((k) => k.length > 2);
  return keys.length > 0 && keys.every((k) => words.some((w) => distance(w, k) <= (k.length >= 8 ? 2 : k.length >= 4 ? 1 : 0)));
}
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

  const FUENTES = ["Eléctrica", "Cinética", "Neumática", "Potencial", "Ionizante", "Mecánica", "Hidráulica", "Almacenada"];

  function renderPermits(ats, canEdit) {
    const box = $("permitsBox");
    const open = [...box.querySelectorAll("details[open]")].map((d) => d.dataset.id);
    ats.permiso = ats.permiso || {};
    box.innerHTML = window.PERMISOS.map((b) => `
      <details data-id="${b.id}" ${open.includes(b.id) ? "open" : ""}>
        <summary>${esc(b.titulo)} <select data-na="${b.id}" ${canEdit ? "" : "disabled"}><option value="">—</option><option value="N/A">N/A todo</option><option value="X">Limpiar</option></select> <small>${b.items.filter((_, i) => ats.permiso[b.id + "_" + i]).length}/${b.items.length}</small></summary>
        ${b.titulo.includes("AISLAMIENTO") ? `<div class="fuentes"><b>Fuentes de energía:</b>${FUENTES.map((f) => `<label><input type="checkbox" data-fuente="${f}" ${(ats.permiso.fuentes || []).includes(f) ? "checked" : ""} ${canEdit ? "" : "disabled"}> ${f}</label>`).join("")}<input type="text" data-otro placeholder="Otra" value="${esc(ats.permiso.otra)}" ${canEdit ? "" : "disabled"}></div>` : ""}
        ${b.items.map((q, i) => `<div class="permit-row"><span>${esc(q)}</span><select data-k="${b.id}_${i}" ${canEdit ? "" : "disabled"}>
          ${["", "SI", "NO", "N/A"].map((o) => `<option value="${o}" ${(ats.permiso[b.id + "_" + i] || "") === o ? "selected" : ""}>${o || "—"}</option>`).join("")}
        </select></div>`).join("")}
      </details>`).join("");
    box.onchange = (e) => {
      const t = e.target;
      if (t.dataset.fuente) {
        ats.permiso.fuentes = [...box.querySelectorAll("[data-fuente]:checked")].map((c) => c.dataset.fuente);
        return;
      }
      if (t.hasAttribute("data-otro")) { ats.permiso.otra = t.value; return; }
      if (t.dataset.na) {
        const block = t.closest("details");
        const value = t.value === "X" ? "" : "N/A";
        if (!t.value) return;
        block.querySelectorAll("select[data-k]").forEach((s) => { s.value = value; ats.permiso[s.dataset.k] = value; });
        block.open = true;
        block.querySelector("small").textContent = `${value ? block.querySelectorAll("select[data-k]").length : 0}/${block.querySelectorAll("select[data-k]").length}`;
        return;
      }
      ats.permiso[e.target.dataset.k] = e.target.value;
      const d = e.target.closest("details");
      d.querySelector("small").textContent = `${[...d.querySelectorAll("select[data-k]")].filter((s) => s.value).length}/${d.querySelectorAll("select[data-k]").length}`;
    };
  }

  // Devuelve un mensaje si los permisos impiden cerrar
  function permitError(ats) {
    for (const b of window.PERMISOS) {
      const v = b.items.map((_, i) => (ats.permiso || {})[b.id + "_" + i]);
      if (!v.some(Boolean)) continue;
      if (b.titulo.includes("AISLAMIENTO") && v.some((x) => x !== "N/A") && !(ats.permiso.fuentes || []).length && !ats.permiso.otra) return "Marcá las fuentes de energía.";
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

  window.Extras = { isSupervisor: () => user?.rol === "SUPERVISOR", isMine: (c) => !c || String(c) === user?.legajo, render: (ats, canEdit) => { renderPermits(ats, canEdit); live(ats); }, live, permitError };
  document.addEventListener("DOMContentLoaded", () => {
    showSession();
    let activities = [];
    if (url && user) post({ action: "activities" }).then((r) => (activities = r.lista)).catch(() => {});
    $("fTrabajo").addEventListener("change", (e) => {
      const hit = activities.find((a) => near(e.target.value, a));
      if (hit && !plain(e.target.value).includes(plain(hit)) && confirm(`¿Quisiste decir "${hit}"?`)) e.target.value = hit;
    });
    $("btnQuestions").onclick = loadQuestions;
    $("btnApprove").onclick = () => review("APROBADO");
    $("btnCorrect").onclick = () => review("CORREGIR");
    window.addEventListener("beforeprint", () => document.querySelectorAll("#permitsBox details").forEach((d) => (d.open = true)));
  });
})();
