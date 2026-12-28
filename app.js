(() => {
  const PHOTO_CHECKS = [
    {
      key: "tacos",
      title: "1. VERIFICAR TACOS COLOCADOS",
      hint: "Tomá foto de la zona inferior de la rueda para confirmar que el taco está apoyado contra el neumático."
    },
    {
      key: "eslinga_colocada",
      title: "2. VERIFICAR ESLINGA COLOCADA",
      hint: "Tomá foto donde se vea la eslinga de acero conectada entre la tolva y el chasis mediante el perno."
    },
    {
      key: "eslinga_estado",
      title: "3. VERIFICAR ESTADO DE ESLINGA",
      hint: "Tomá foto de cerca del cable metálico para verificar si tiene hilos cortados."
    }
  ];

  const LOCAL_DB_KEY = "ats_mvp_v4_records";
  const DEVICE_ID_KEY = "ats_mvp_v4_device_id";
  const JOINED_MAP_KEY = "ats_mvp_v4_joined";

  const OWNER_KEYS_KEY = "ats_mvp_v4_owner_keys";

  let currentAts = null;
  let currentRole = "owner"; // "owner" | "participant"
  let refreshTimer = null;
  let saveTimer = null;
  let inflight = null; // guardado en curso
  let lastSaved = "";
  let refreshing = false;

  const $ = (id) => document.getElementById(id);

  function getDeviceId() {
    let id = localStorage.getItem(DEVICE_ID_KEY);
    if (!id) {
      id = "dev-" + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
      localStorage.setItem(DEVICE_ID_KEY, id);
    }
    return id;
  }

  function hasJoinedOnDevice(atsCode) {
    try {
      const map = JSON.parse(localStorage.getItem(JOINED_MAP_KEY) || "{}");
      return Boolean(map[atsCode]);
    } catch {
      return false;
    }
  }

  function markJoinedOnDevice(atsCode) {
    const map = JSON.parse(localStorage.getItem(JOINED_MAP_KEY) || "{}");
    map[atsCode] = true;
    localStorage.setItem(JOINED_MAP_KEY, JSON.stringify(map));
  }

  // Clave secreta que solo tiene el dispositivo que creó el ATS
  function getOwnerKey(code) {
    try {
      return JSON.parse(localStorage.getItem(OWNER_KEYS_KEY) || "{}")[code] || "";
    } catch {
      return "";
    }
  }

  function createOwnerKey(code) {
    const map = JSON.parse(localStorage.getItem(OWNER_KEYS_KEY) || "{}");
    map[code] = Array.from(crypto.getRandomValues(new Uint32Array(4)), (n) => n.toString(36)).join("");
    localStorage.setItem(OWNER_KEYS_KEY, JSON.stringify(map));
  }

  const roleFor = (code, creador) => (getOwnerKey(code) && window.Extras.isMine(creador) ? "owner" : "participant");
  const fmt = (d) => new Date(d).toLocaleString("es-AR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });

  // Acepta "14", "0014", "ats 14" o "ATS-0014"
  function normalizeCode(raw) {
    const m = String(raw).trim().match(/^(?:ATS[-\s]*)?(\d{1,4})$/i);
    return m ? `ATS-${m[1].padStart(4, "0")}` : "";
  }

  function isRemoteConfigured() {
    return Boolean(window.APP_CONFIG && window.APP_CONFIG.APPS_SCRIPT_URL && window.APP_CONFIG.APPS_SCRIPT_URL.trim());
  }

  function showToast(msg) {
    const el = $("toast");
    el.textContent = msg;
    el.style.display = "block";
    clearTimeout(showToast._t);
    showToast._t = setTimeout(() => { el.style.display = "none"; }, 2600);
  }

  function nowLocalInput() {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function loadLocalDb() {
    try {
      return JSON.parse(localStorage.getItem(LOCAL_DB_KEY) || "{}");
    } catch {
      return {};
    }
  }

  function saveLocalDb(db) {
    localStorage.setItem(LOCAL_DB_KEY, JSON.stringify(db));
  }

  function generateAtsCode() {
    const num = Math.floor(1000 + Math.random() * 9000);
    return `ATS-${num}`;
  }

  function emptyAts(code) {
    return {
      nAts: code || generateAtsCode(),
      estado: "BORRADOR",
      trabajo: "",
      sector: "",
      fechaHora: nowLocalInput(),
      supervisor: "",
      lider: "",
      equipo: "",
      existeProcedimiento: "",
      fotos: {
        tacos: { estado: "", motivo: "", url: "", preview: "" },
        eslinga_colocada: { estado: "", motivo: "", url: "", preview: "" },
        eslinga_estado: { estado: "", motivo: "", url: "", preview: "" }
      },
      pasos: [
        {
          pasoN: 1,
          descripcion: "",
          peligro: "",
          riesgos: "",
          riesgoInicial: "Medio",
          medidas: "",
          riesgoFinal: "Bajo"
        }
      ],
      participantes: []
    };
  }

  function showModeBanner() {
    const banner = $("modeBanner");
    if (!isRemoteConfigured()) {
      banner.style.display = "block";
      banner.textContent = "MODO PRUEBA LOCAL: No hay URL de Google Apps Script en config.js. Los datos se guardan en este navegador (localStorage) y las fotos permiten simular Check / Equis / Advertencia.";
    } else {
      banner.style.display = "none";
    }
  }

  async function goHome() {
    stopAutoRefresh();
    await inflight?.catch(() => {});
    await autoSave();
    $("viewHome").style.display = "grid";
    $("viewAts").style.display = "none";
    $("headerAtsBadge").style.display = "none";
    $("topbarActions").style.display = "none";
    renderSavedList();
  }

  function openAtsView(ats, role) {
    currentAts = ats;
    currentRole = role;
    lastSaved = "";
    $("viewHome").style.display = "none";
    $("viewAts").style.display = "block";
    $("headerAtsBadge").style.display = "inline-flex";
    $("topbarActions").style.display = "flex";
    $("headerAtsCode").textContent = ats.nAts;
    $("atsNumberBig").textContent = ats.nAts;
    $("roleLabel").textContent = role === "owner" ? "Encargado / Puntero" : "Técnico participante (solo lectura + registro propio)";
    renderAts();
    startAutoRefreshIfNeeded();
  }

  function startAutoRefreshIfNeeded() {
    stopAutoRefresh();
    $("autoRefreshLabel").textContent = "";
    if (!currentAts || currentAts.estado !== "BORRADOR") return;
    const secs = (window.APP_CONFIG && window.APP_CONFIG.AUTO_REFRESH_SECONDS) || 5;
    refreshTimer = setInterval(() => refreshCurrentAts(true), secs * 1000);
    if (currentRole === "owner") saveTimer = setInterval(autoSave, 1500);
    else $("autoRefreshLabel").textContent = ` · En vivo, cada ${secs} s`;
  }

  function stopAutoRefresh() {
    clearInterval(refreshTimer);
    clearInterval(saveTimer);
  }

  // Todo lo que edita el encargado (sin participantes ni vistas previas)
  function snapshot(ats) {
    const fotos = {};
    Object.entries(ats.fotos).forEach(([k, f]) => {
      fotos[k] = { estado: f.estado, motivo: f.motivo, url: f.url };
    });
    const { participantes, ...rest } = ats;
    return JSON.stringify({ ...rest, fotos });
  }

  const PEND = "ats_pendientes";
  const pending = () => { try { return JSON.parse(localStorage.getItem(PEND)) || {}; } catch { return {}; } };
  function setPending(code, value) {
    const all = pending();
    if (value) all[code] = value; else delete all[code];
    localStorage.setItem(PEND, JSON.stringify(all));
  }

  async function flushPending() {
    if (inflight) return;
    for (const [code, ats] of Object.entries(pending())) {
      try {
        await send(ats);
        if (!pending()[code]) showToast(`${code} enviado`);
      } catch (e) { showToast(`${code}: ${e.message}`); }
    }
  }

  async function send(ats) {
    if (!isRemoteConfigured()) {
      const db = loadLocalDb();
      db[ats.nAts] = { ...ats, participantes: db[ats.nAts]?.participantes || ats.participantes };
      saveLocalDb(db);
      return;
    }
    let res;
    try {
      res = await fetch(window.APP_CONFIG.APPS_SCRIPT_URL, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify({ action: "saveDraftOrClose", ownerKey: getOwnerKey(ats.nAts), ats: JSON.parse(snapshot(ats)) })
      });
    } catch {
      // Sin señal: queda en el equipo y se envía después
      setPending(ats.nAts, { ...JSON.parse(snapshot(ats)), participantes: ats.participantes || [] });
      $("autoRefreshLabel").textContent = " · Guardado en este equipo, falta enviar";
      return "pendiente";
    }
    const json = await res.json();
    if (!json.ok) throw new Error(json.error || "Error al guardar.");
    setPending(ats.nAts, null);
  }

  async function autoSave() {
    if (inflight || !currentAts || currentRole !== "owner" || currentAts.estado !== "BORRADOR") return;
    collectHeaderFromForm();
    const data = snapshot(currentAts);
    if (data === lastSaved) return;
    $("autoRefreshLabel").textContent = " · Guardando…";
    inflight = send(currentAts);
    try {
      const result = await inflight;
      lastSaved = data;
      if (result !== "pendiente") $("autoRefreshLabel").textContent = " · Guardado";
    } catch {
      $("autoRefreshLabel").textContent = " · Sin guardar, reintentando…";
    }
    inflight = null;
  }

  function collectHeaderFromForm() {
    currentAts.cantidad = $("fCantidad").value;
    if (!currentAts) return;
    currentAts.trabajo = $("fTrabajo").value.trim();
    currentAts.sector = $("fSector").value.trim();
    currentAts.fechaHora = $("fFechaHora").value;
    currentAts.supervisor = $("fSupervisor").value.trim();
    currentAts.lider = $("fLider").value.trim();
    currentAts.equipo = $("fEquipo").value.trim();
  }

  function renderAts() {
    window.Extras.render(currentAts, currentRole === "owner" && currentAts.estado !== "CERRADO");
    $("fCantidad").value = currentAts.cantidad || "";
    $("fCantidad").disabled = currentRole !== "owner" || currentAts.estado === "CERRADO";
    const canEdit = currentRole === "owner" && currentAts.estado !== "CERRADO";
    const pill = $("statusPill");
    pill.textContent = currentAts.estado;
    pill.classList.toggle("closed", currentAts.estado === "CERRADO");

    $("fTrabajo").value = currentAts.trabajo || "";
    $("fSector").value = currentAts.sector || "";
    $("fFechaHora").value = currentAts.fechaHora || nowLocalInput();
    $("fSupervisor").value = currentAts.supervisor || "";
    $("fLider").value = currentAts.lider || "";
    $("fEquipo").value = currentAts.equipo || "";

    ["fTrabajo", "fSector", "fFechaHora", "fSupervisor", "fLider", "fEquipo"].forEach((id) => {
      $(id).disabled = !canEdit;
    });

    document.querySelectorAll("#procGroup .seg-btn").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.val === currentAts.existeProcedimiento);
      btn.disabled = !canEdit;
    });

    $("btnAddStep").style.display = canEdit ? "inline-block" : "none";
    $("ownerActions").style.display = currentRole === "owner" ? "flex" : "none";
    $("btnCloseAts").disabled = !canEdit;

    renderPhotos(canEdit);
    renderSteps(canEdit);
    renderParticipants();
  }

  function statusBadgeHtml(f) {
    if (!f || !f.estado) return `<div class="muted">Sin foto cargada</div>`;
    if (f.estado === "OK") return `<div class="photo-status ok">✓ Aprobado ${f.motivo ? "— " + f.motivo : ""}</div>`;
    if (f.estado === "NO_OK") return `<div class="photo-status no_ok">✕ No cumple ${f.motivo ? "— " + f.motivo : ""}</div>`;
    return `<div class="photo-status warn">⚠ Advertencia (podés repetir o seguir): ${f.motivo || "No se ve con claridad"}</div>`;
  }

  function renderPhotos(canEdit) {
    const grid = $("photoGrid");
    grid.innerHTML = "";
    PHOTO_CHECKS.forEach((cfg) => {
      const f = (currentAts.fotos && currentAts.fotos[cfg.key]) || { estado: "", motivo: "", preview: "", url: "" };
      const card = document.createElement("div");
      card.className = "photo-card";
      card.innerHTML = `
        <h3>${cfg.title}</h3>
        <p class="muted">${cfg.hint}</p>
        ${f.preview || f.url ? `<img class="photo-preview" src="${f.preview || f.url.replace(/.*\/d\/([^/]+).*/, "https://drive.google.com/thumbnail?id=$1&sz=w800")}" alt="${cfg.title}" />` : `<div class="photo-preview" style="display:flex;align-items:center;justify-content:center;color:#64748b;font-size:.85rem;">Sin imagen</div>`}
        ${statusBadgeHtml(f)}
      `;
      if (canEdit) {
        const input = document.createElement("input");
        input.type = "file";
        input.accept = "image/*";
        input.capture = "environment";
        input.addEventListener("change", (ev) => handlePhotoSelected(ev, cfg.key));
        card.appendChild(input);

        if (!isRemoteConfigured()) {
          const sim = document.createElement("div");
          sim.style.display = "flex";
          sim.style.gap = "6px";
          sim.style.flexWrap = "wrap";
          sim.innerHTML = `
            <button type="button" class="btn btn-sm btn-primary" data-sim="OK">Simular ✓</button>
            <button type="button" class="btn btn-sm btn-danger" data-sim="NO_OK">Simular ✕</button>
            <button type="button" class="btn btn-sm btn-outline" data-sim="ADVERTENCIA">Simular ⚠</button>
          `;
          sim.querySelectorAll("button").forEach((b) => {
            b.addEventListener("click", () => {
              currentAts.fotos[cfg.key].estado = b.dataset.sim;
              currentAts.fotos[cfg.key].motivo =
                b.dataset.sim === "OK"
                  ? "Verificación simulada correcta"
                  : b.dataset.sim === "NO_OK"
                    ? "Elemento ausente o dañado (simulado)"
                    : "Imagen poco clara / contraluz (simulado)";
              renderPhotos(canEdit);
            });
          });
          card.appendChild(sim);
        }
      }
      grid.appendChild(card);
    });
  }

  function compressImage(file, maxWidth = 1024, quality = 0.75) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = reject;
      reader.onload = () => {
        const img = new Image();
        img.onerror = reject;
        img.onload = () => {
          const scale = Math.min(1, maxWidth / img.width);
          const canvas = document.createElement("canvas");
          canvas.width = Math.round(img.width * scale);
          canvas.height = Math.round(img.height * scale);
          const ctx = canvas.getContext("2d");
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          const dataUrl = canvas.toDataURL("image/jpeg", quality);
          resolve(dataUrl);
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  async function handlePhotoSelected(ev, key) {
    const file = ev.target.files && ev.target.files[0];
    if (!file) return;
    try {
      showToast("Procesando foto...");
      const dataUrl = await compressImage(file);
      currentAts.fotos[key].preview = dataUrl;

      if (!isRemoteConfigured()) {
        currentAts.fotos[key].estado = "ADVERTENCIA";
        currentAts.fotos[key].motivo = "Modo prueba local: elegí ✓, ✕ o ⚠ para simular el análisis.";
        renderPhotos(true);
        return;
      }

      const base64 = dataUrl.split(",")[1];
      const res = await fetch(window.APP_CONFIG.APPS_SCRIPT_URL, {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify({
          action: "analyzePhoto",
          nAts: currentAts.nAts,
          checkType: key,
          mimeType: "image/jpeg",
          imageBase64: base64
        })
      });
      const json = await res.json();
      if (json.ok) {
        currentAts.fotos[key].estado = json.estado || "ADVERTENCIA";
        currentAts.fotos[key].motivo = json.motivo || "";
        currentAts.fotos[key].url = json.url || "";
        showToast("Foto analizada");
      } else {
        currentAts.fotos[key].estado = "ADVERTENCIA";
        currentAts.fotos[key].motivo = json.error || "No se pudo analizar la foto.";
      }
      renderPhotos(true);
    } catch (err) {
      currentAts.fotos[key].estado = "ADVERTENCIA";
      currentAts.fotos[key].motivo = "Error de cámara o conexión. Podés repetirla o continuar.";
      renderPhotos(true);
    }
  }

  const riskLevel = (n) => (n >= 7 ? "alto" : n >= 4 ? "medio" : "bajo");
  const hasRisk = (v) => /^[1-9]$/.test(String(v));

  function riskBtn(p, key, canEdit) {
    const v = p[key];
    return `<button type="button" data-risk="${key}" ${canEdit ? "" : "disabled"} class="risk-btn ${hasRisk(v) ? "risk-" + riskLevel(+v) : ""}">${hasRisk(v) ? v + " · " + riskLevel(+v).toUpperCase() : "Elegir"}</button>`;
  }

  // Filas: probabilidad. Columnas: consecuencia Baja, Media, Alta
  function openMatrix(step, key) {
    const rows = [["Probable", 4, 7, 9], ["Posible", 2, 5, 8], ["Poco probable", 1, 3, 6]];
    const dlg = $("riskDialog");
    $("riskGrid").innerHTML = "<span></span><b>Bajo</b><b>Medio</b><b>Alto</b>" + rows.map(([name, ...vals]) =>
      `<b>${name}</b>` + vals.map((n) => `<button type="button" class="risk-${riskLevel(n)}" data-n="${n}">${n}</button>`).join("")).join("");
    $("riskGrid").onclick = (e) => {
      if (!e.target.dataset.n) return;
      step[key] = e.target.dataset.n;
      dlg.close();
      renderSteps(true);
    };
    dlg.showModal();
  }

  function renderSteps(canEdit) {
    const tbody = $("stepsBody");
    tbody.innerHTML = "";
    const levels = ["Bajo", "Medio", "Alto", "Crítico"];

    (currentAts.pasos || []).forEach((p, idx) => {
      p.pasoN = idx + 1;
      const tr = document.createElement("tr");
      const riskClass = (v) => "risk-" + String(v || "Bajo").toLowerCase().replace("í", "i");

      tr.innerHTML = `
        <td><strong>${p.pasoN}</strong></td>
        <td><textarea ${canEdit ? "" : "disabled"} data-k="descripcion">${p.descripcion || ""}</textarea></td>
        <td><textarea ${canEdit ? "" : "disabled"} data-k="peligro">${p.peligro || ""}</textarea></td>
        <td><textarea ${canEdit ? "" : "disabled"} data-k="riesgos">${p.riesgos || ""}</textarea></td>
        <td>
          ${riskBtn(p, "riesgoInicial", canEdit)}
        </td>
        <td><textarea ${canEdit ? "" : "disabled"} data-k="medidas">${p.medidas || ""}</textarea></td>
        <td>
          ${riskBtn(p, "riesgoFinal", canEdit)}
        </td>
        <td class="col-action">
          ${canEdit ? `<button type="button" class="btn btn-sm btn-danger" data-del="${idx}">✕</button>` : "-"}
        </td>
      `;

      if (canEdit) {
        tr.querySelectorAll("textarea").forEach((el) => {
          el.addEventListener("input", () => {
            p[el.dataset.k] = el.value;
          });
        });
        tr.querySelectorAll("[data-risk]").forEach((b) => b.addEventListener("click", () => openMatrix(p, b.dataset.risk)));
        const delBtn = tr.querySelector("[data-del]");
        if (delBtn) {
          delBtn.addEventListener("click", () => {
            if (currentAts.pasos.length <= 1) {
              showToast("Debe quedar al menos 1 paso.");
              return;
            }
            currentAts.pasos.splice(idx, 1);
            renderSteps(canEdit);
          });
        }
      }
      tbody.appendChild(tr);
    });
  }

  function renderParticipants() {
    window.Extras.live(currentAts);
    const total = Number(currentAts.cantidad) || 0;
    const done = (currentAts.participantes || []).length;
    $("partCounter").textContent = total ? `Registrados: ${done} de ${total} · Faltan: ${Math.max(total - done, 0)}` : "Falta indicar la cantidad de participantes (sección A).";
    const tbody = $("participantsBody");
    tbody.innerHTML = "";
    const list = currentAts.participantes || [];

    if (list.length === 0) {
      tbody.innerHTML = `<tr><td colspan="3" class="muted">Todavía no se registró ningún participante.</td></tr>`;
    } else {
      list.forEach((item, idx) => {
        const tr = document.createElement("tr");
        tr.innerHTML = `
          <td><strong>${idx + 1}</strong></td>
          <td>${item.nombre || ""}</td>
          <td>${item.legajo || ""}</td>
        `;
        tbody.appendChild(tr);
      });
    }

    const alreadyJoined = hasJoinedOnDevice(currentAts.nAts);
    $("participantFormWrap").style.display = alreadyJoined ? "none" : "flex";
    $("participantDoneMsg").style.display = alreadyJoined ? "block" : "none";
  }

  async function closeAts() {
    collectHeaderFromForm();
    if (!currentAts.trabajo || !currentAts.sector || !currentAts.supervisor || !currentAts.lider || !currentAts.equipo || !currentAts.existeProcedimiento) {
      showToast("Completá todos los campos obligatorios de la Sección A.");
      return;
    }
    if (!currentAts.pasos.some((p) => p.descripcion.trim())) {
      showToast("Cargá al menos 1 paso con descripción.");
      return;
    }
    if (!currentAts.pasos.every((p) => hasRisk(p.riesgoInicial) && hasRisk(p.riesgoFinal))) {
      showToast("Ponderá el riesgo inicial y final de cada paso.");
      return;
    }
    const total = Number(currentAts.cantidad) || 0;
    if (!total || currentAts.participantes.length < total) {
      showToast(total ? `Faltan ${total - currentAts.participantes.length} participantes.` : "Indicá la cantidad de participantes.");
      return;
    }
    const blocked = window.Extras.permitError(currentAts);
    if (blocked) return showToast(blocked);
    stopAutoRefresh();
    try {
      await inflight?.catch(() => {});
      currentAts.estado = "CERRADO";
      currentAts.cerrado = new Date().toISOString();
      const result = await send(currentAts);
      showToast(result === "pendiente" ? "ATS cerrado. Se enviará cuando haya señal." : "ATS cerrado y enviado");
      $("autoRefreshLabel").textContent = "";
      renderAts();
    } catch (err) {
      currentAts.estado = "BORRADOR";
      showToast("No se pudo cerrar. Probá de nuevo.");
      startAutoRefreshIfNeeded();
    }
  }

  async function addMyParticipation() {
    const nombre = $("pNombre").value.trim();
    const legajo = $("pLegajo").value.trim();
    if (!nombre || !legajo) {
      showToast("Completá tu apellido, nombre y legajo/DNI.");
      return;
    }
    if (hasJoinedOnDevice(currentAts.nAts)) {
      showToast("Ya cargaste tus datos en este ATS desde este dispositivo.");
      return;
    }

    const deviceId = getDeviceId();
    const entry = {
      n: (currentAts.participantes?.length || 0) + 1,
      nombre,
      legajo
    };

    if (!isRemoteConfigured()) {
      currentAts.participantes.push(entry);
      const db = loadLocalDb();
      db[currentAts.nAts] = currentAts;
      saveLocalDb(db);
      markJoinedOnDevice(currentAts.nAts);
      $("pNombre").value = "";
      $("pLegajo").value = "";
      showToast("Participación registrada (local)");
      renderParticipants();
      return;
    }

    try {
      const res = await fetch(window.APP_CONFIG.APPS_SCRIPT_URL, {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify({
          action: "addParticipant",
          nAts: currentAts.nAts,
          nombre,
          legajo,
          deviceId
        })
      });
      const json = await res.json();
      if (json.ok) {
        currentAts.participantes.push(entry);
        markJoinedOnDevice(currentAts.nAts);
        $("pNombre").value = "";
        $("pLegajo").value = "";
        showToast("Participación registrada");
        renderParticipants();
      } else {
        showToast(json.error || "No se pudo registrar.");
      }
    } catch {
      showToast("Error de conexión al registrar participación.");
    }
  }

  async function fetchAtsByCode(code) {
    const clean = code.trim().toUpperCase();
    if (!clean) return null;

    if (!isRemoteConfigured()) {
      const db = loadLocalDb();
      return db[clean] || null;
    }

    if (pending()[clean]) return pending()[clean];
    try {
      const res = await fetch(`${window.APP_CONFIG.APPS_SCRIPT_URL}?ats=${encodeURIComponent(clean)}`);
      const json = await res.json();
      return json.ok ? json.ats : null;
    } catch {
      return null;
    }
  }

  async function refreshCurrentAts(silent = false) {
    if (!currentAts || refreshing) return;
    refreshing = true;
    const code = currentAts.nAts;
    try {
      const latest = await fetchAtsByCode(code);
      // Ignorar respuestas de un ATS que ya no está abierto
      if (latest && currentAts.nAts === code) {
        if (currentRole === "owner" && currentAts.estado !== "CERRADO") {
          // Solo participantes, para no pisar lo que se está escribiendo
          currentAts.participantes = latest.participantes;
          currentAts.respuestas = latest.respuestas;
          renderParticipants();
        } else if (JSON.stringify(latest) !== JSON.stringify(currentAts)) {
          const changed = latest.estado !== currentAts.estado;
          currentAts = latest;
          renderAts();
          if (changed) startAutoRefreshIfNeeded();
        }
        if (!silent) showToast("ATS actualizado");
      }
    } catch {
      if (!silent) showToast("No se pudo actualizar.");
    }
    refreshing = false;
  }

  async function renderSavedList() {
    const wrap = $("savedList");
    let items = [];
    if (!isRemoteConfigured()) {
      items = Object.values(loadLocalDb());
    } else {
      try {
        const res = await fetch(window.APP_CONFIG.APPS_SCRIPT_URL);
        const json = await res.json();
        items = json.ok ? (json.items || []) : [];
      } catch {
        items = [];
      }
      const queued = Object.values(pending());
      items = [...queued.map((q) => ({ ...q, pendiente: true })), ...items.filter((i) => !queued.some((q) => q.nAts === i.nAts))];
    }

    if (!items.length) {
      wrap.innerHTML = `<p class="muted">No hay ATS cargados todavía.</p>`;
      return;
    }

    const text = $("searchText").value.trim().toLowerCase();
    const date = $("searchDate").value;
    items = items.filter((it) => (!text || [it.nAts, it.equipo, it.lider].join(" ").toLowerCase().includes(text)) && (!date || String(it.fechaHora || "").startsWith(date)));

    wrap.innerHTML = items.length ? "" : `<p class="muted">Sin resultados.</p>`;
    items.forEach((it) => {
      const div = document.createElement("div");
      div.className = "saved-item";
      div.innerHTML = `
        <div>
          <strong>${it.nAts}</strong> ${it.revision ? `<span class="badge-${it.revision}">${it.revision}</span>` : ""}${it.pendiente ? " ⏳ Falta enviar" : ""}${it.cerrado ? `<div class="muted">Finalizado: ${fmt(it.cerrado)}${it.enviado ? " · Enviado: " + fmt(it.enviado) : ""}</div>` : ""} — ${it.trabajo || "Sin título"}
          <div class="muted">Equipo: ${it.equipo || "-"} · Puntero: ${it.lider || "-"} · ${String(it.fechaHora || "").slice(0, 10)} · ${it.sector || "-"} · Estado: ${it.estado || "BORRADOR"}</div>
        </div>
        <div style="display:flex;gap:6px;">
          <button type="button" class="btn btn-sm btn-outline" data-open="${it.nAts}">${window.Extras.isSupervisor() ? "Revisar ATS" : getOwnerKey(it.nAts) && window.Extras.isMine(it.creador) ? "Abrir mi ATS" : "Abrir ATS"}</button>
        </div>
      `;
      div.querySelector("[data-open]").addEventListener("click", async () => {
        const ats = await fetchAtsByCode(it.nAts);
        if (ats) openAtsView(ats, roleFor(ats.nAts, ats.creador));
      });
      wrap.appendChild(div);
    });
  }

  function init() {
    window.addEventListener("online", flushPending);
    setInterval(flushPending, 20000);
    if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js");
    window.ATS = { get ats() { return currentAts; }, refresh: () => refreshCurrentAts(true) };
    $("searchText").addEventListener("input", renderSavedList);
    $("searchDate").addEventListener("change", renderSavedList);
    document.querySelectorAll("[data-print]").forEach((b) => b.addEventListener("click", () => window.print()));
    window.addEventListener("beforeprint", () => document.querySelectorAll("textarea").forEach((t) => (t.style.height = t.scrollHeight + "px")));
    showModeBanner();
    renderSavedList();

    $("btnCreateAts").addEventListener("click", async () => {
      let ats = emptyAts();
      try {
        while (await fetchAtsByCode(ats.nAts)) ats = emptyAts();
      } catch {
        showToast("Sin conexión. Probá de nuevo.");
        return;
      }
      createOwnerKey(ats.nAts);
      openAtsView(ats, "owner");
      autoSave(); // queda disponible para los técnicos de inmediato
    });

    $("btnJoinAts").addEventListener("click", async () => {
      const code = normalizeCode($("joinAtsInput").value);
      if (!code) {
        showToast("Ingresá un N° de ATS.");
        return;
      }
      const ats = await fetchAtsByCode(code);
      if (!ats) {
        showToast("No se encontró ese N° de ATS.");
        return;
      }
      openAtsView(ats, roleFor(ats.nAts, ats.creador));
    });

    $("btnCopyAts").addEventListener("click", () => {
      if (!currentAts) return;
      navigator.clipboard?.writeText(currentAts.nAts);
      showToast(`Copiado: ${currentAts.nAts}`);
    });

    $("btnRefreshNow").addEventListener("click", () => refreshCurrentAts(false));
    $("btnGoHome").addEventListener("click", goHome);
    $("btnRefreshList").addEventListener("click", renderSavedList);

    document.querySelectorAll("#procGroup .seg-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (!currentAts || currentRole !== "owner" || currentAts.estado === "CERRADO") return;
        currentAts.existeProcedimiento = btn.dataset.val;
        document.querySelectorAll("#procGroup .seg-btn").forEach((b) => b.classList.toggle("active", b === btn));
      });
    });

    $("btnAddStep").addEventListener("click", () => {
      currentAts.pasos.push({
        pasoN: currentAts.pasos.length + 1,
        descripcion: "",
        peligro: "",
        riesgos: "",
        riesgoInicial: "Medio",
        medidas: "",
        riesgoFinal: "Bajo"
      });
      renderSteps(true);
    });

    $("btnAddParticipant").addEventListener("click", addMyParticipation);
    $("btnCloseAts").addEventListener("click", closeAts);
  }

  document.addEventListener("DOMContentLoaded", init);
})();
