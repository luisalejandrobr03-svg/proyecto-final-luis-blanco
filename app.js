(() => {
  "use strict";

  const STORAGE_KEY = "intorix-inventario-v1";
  const STATUS = {
    critico: { label: "Crítico", color: "var(--danger)" },
    reordenar: { label: "Reordenar", color: "var(--warn)" },
    optimo: { label: "Óptimo", color: "var(--accent)" },
    exceso: { label: "Exceso", color: "var(--info)" },
  };

  const $ = (sel, ctx = document) => ctx.querySelector(sel);
  const money = new Intl.NumberFormat("es-CO", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
  const num = new Intl.NumberFormat("es-CO", { maximumFractionDigits: 1 });

  const state = { products: [], query: "", category: "all", status: "all", sortKey: "estado", sortDir: "asc", editingSku: null };

  function normalizeProducts(value) {
    if (!Array.isArray(value)) return [];
    return value.filter((p) => p && typeof p === "object").map((p) => ({
      sku: String(p.sku || "").trim().toUpperCase(),
      nombre: String(p.nombre || "Producto sin nombre").trim(),
      categoria: String(p.categoria || "Sin categoría").trim(),
      proveedor: String(p.proveedor || "Sin proveedor").trim(),
      ubicacion: String(p.ubicacion || "Sin ubicación").trim().toUpperCase(),
      stock: Math.max(0, Number(p.stock) || 0),
      stockMin: Math.max(0, Number(p.stockMin) || 0),
      stockMax: Math.max(1, Number(p.stockMax) || 1),
      consumoDiario: Math.max(0, Number(p.consumoDiario) || 0),
      leadTime: Math.max(0, Number(p.leadTime) || 0),
      precio: Math.max(0, Number(p.precio) || 0),
    })).filter((p) => p.sku);
  }

  // ---------- Analítica predictiva ----------
  function analyze(p) {
    const reorderPoint = Math.ceil(p.consumoDiario * p.leadTime + p.stockMin);
    const coverage = p.consumoDiario > 0 ? p.stock / p.consumoDiario : Infinity;
    let status = "optimo";
    if (p.stock <= p.stockMin) status = "critico";
    else if (p.stock <= reorderPoint) status = "reordenar";
    else if (p.stock > p.stockMax) status = "exceso";
    const suggestedQty = status === "critico" || status === "reordenar" ? Math.max(0, Math.ceil(p.stockMax - p.stock)) : 0;
    const excessQty = status === "exceso" ? p.stock - p.stockMax : 0;
    const stockoutDate = Number.isFinite(coverage) ? new Date(Date.now() + coverage * 864e5) : null;
    return { ...p, reorderPoint, coverage, status, suggestedQty, excessQty, stockoutDate, value: p.stock * p.precio };
  }

  const STATUS_ORDER = { critico: 0, reordenar: 1, exceso: 2, optimo: 3 };

  // ---------- Datos ----------
  async function loadData() {
    let saved = null;
    try { saved = localStorage.getItem(STORAGE_KEY); } catch { /* modo sin almacenamiento persistente */ }
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) return normalizeProducts(parsed);
      } catch { /* datos corruptos: recargar semilla */ }
    }
    try {
      const res = await fetch("data.json", { cache: "no-store" });
      if (!res.ok) throw new Error(res.status);
      const data = await res.json();
      if (Array.isArray(data.productos)) return normalizeProducts(data.productos);
      throw new Error("Formato de inventario inválido");
    } catch {
      const seed = $("#seed-data");
      if (!seed) return [];
      const data = JSON.parse(seed.textContent);
      return normalizeProducts(data.productos);
    }
  }

  const persist = () => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state.products));
    } catch {
      toast("No se pudo guardar el inventario en este navegador.");
    }
  };

  // ---------- Render ----------
  function filtered() {
    const q = state.query.trim().toLowerCase();
    const list = state.products.map(analyze).filter((p) => {
      if (state.category !== "all" && p.categoria !== state.category) return false;
      if (state.status !== "all" && p.status !== state.status) return false;
      if (!q) return true;
      return [p.sku, p.nombre, p.proveedor, p.ubicacion, p.categoria].some((v) => String(v || "").toLowerCase().includes(q));
    });
    const dir = state.sortDir === "asc" ? 1 : -1;
    list.sort((a, b) => {
      const k = state.sortKey;
      let av = k === "estado" ? STATUS_ORDER[a.status] : a[k];
      let bv = k === "estado" ? STATUS_ORDER[b.status] : b[k];
      if (k === "estado" && av === bv) { av = a.coverage; bv = b.coverage; }
      if (typeof av === "string") return av.localeCompare(bv, "es") * dir;
      return (av - bv) * dir;
    });
    return list;
  }

  function renderKpis() {
    const all = state.products.map(analyze);
    const total = all.reduce((s, p) => s + p.value, 0);
    const critical = all.filter((p) => p.status === "critico").length;
    const reorder = all.filter((p) => p.status === "reordenar").length;
    const excessValue = all.reduce((s, p) => s + p.excessQty * p.precio, 0);
    const finite = all.filter((p) => Number.isFinite(p.coverage));
    const avgCoverage = finite.length ? finite.reduce((s, p) => s + p.coverage, 0) / finite.length : 0;

    $("#kpi-value").textContent = money.format(total);
    $("#kpi-value-sub").textContent = `${all.length} referencias activas`;
    $("#kpi-critical").textContent = critical;
    $("#kpi-reorder").textContent = `${reorder} por reordenar pronto`;
    $("#kpi-excess").textContent = money.format(excessValue);
    $("#kpi-coverage").textContent = `${num.format(avgCoverage)} d`;

    const counts = all.reduce((acc, p) => ((acc[p.status] = (acc[p.status] || 0) + 1), acc), {});
    document.querySelectorAll(".chip").forEach((chip) => {
      const s = chip.dataset.status;
      chip.querySelector(".count").textContent = s === "all" ? all.length : counts[s] || 0;
      chip.setAttribute("aria-pressed", String(state.status === s));
    });
  }

  function renderTable() {
    const rows = filtered();
    const tbody = $("#inventory-body");
    tbody.innerHTML = "";
    $("#empty").hidden = rows.length > 0;
    $("#result-count").textContent = `Mostrando ${rows.length} de ${state.products.length} productos`;

    const frag = document.createDocumentFragment();
    for (const p of rows) {
      const tr = document.createElement("tr");
      const pct = p.stockMax > 0 ? Math.min(100, Math.max(0, (p.stock / p.stockMax) * 100)) : 0;
      const color = STATUS[p.status].color;
      const coverageText = Number.isFinite(p.coverage) ? `${num.format(p.coverage)} días` : "Sin consumo";
      const dateText = p.stockoutDate ? p.stockoutDate.toLocaleDateString("es-CO", { day: "2-digit", month: "short" }) : "—";
      tr.innerHTML = `
        <td class="prod"><b></b><small></small></td>
        <td data-cell="cat"></td>
        <td class="stock-cell">
          <div class="top"><strong>${p.stock}</strong><span>min ${p.stockMin} · max ${p.stockMax}</span></div>
          <div class="meter" aria-hidden="true"><i style="width:${pct}%;background:${color}"></i></div>
        </td>
        <td class="num">${p.reorderPoint}</td>
        <td class="num">${coverageText}<br><small style="color:var(--muted)">quiebre: ${dateText}</small></td>
        <td class="num">${money.format(p.value)}</td>
        <td><span class="badge badge-${p.status}">${STATUS[p.status].label}</span></td>
        <td>
          <div class="actions">
            <button class="icon-btn" data-action="restock" title="Registrar entrada" aria-label="Registrar entrada de ${p.sku}">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>
            </button>
            <button class="icon-btn" data-action="consume" title="Registrar salida" aria-label="Registrar salida de ${p.sku}">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M5 12h14"/></svg>
            </button>
            <button class="icon-btn" data-action="edit" title="Editar" aria-label="Editar ${p.sku}">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>
            </button>
            <button class="icon-btn danger" data-action="delete" title="Eliminar" aria-label="Eliminar ${p.sku}">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6"/></svg>
            </button>
          </div>
        </td>`;
      tr.dataset.sku = p.sku;
      // Texto del usuario mediante textContent para evitar inyección de HTML
      tr.querySelector(".prod b").textContent = p.nombre;
      tr.querySelector(".prod small").textContent = `${p.sku} · ${p.ubicacion} · ${p.proveedor}`;
      tr.querySelector('[data-cell="cat"]').textContent = p.categoria;
      frag.appendChild(tr);
    }
    tbody.appendChild(frag);

    document.querySelectorAll("th button[data-sort]").forEach((b) => {
      if (b.dataset.sort === state.sortKey) b.dataset.dir = state.sortDir;
      else delete b.dataset.dir;
    });
  }

  function renderInsights() {
    const items = state.products.map(analyze)
      .filter((p) => p.status !== "optimo")
      .sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || a.coverage - b.coverage)
      .slice(0, 3);
    const box = $("#insights");
    box.innerHTML = "";
    if (!items.length) {
      box.innerHTML = '<p class="empty" style="grid-column:1/-1">Todo el inventario está en niveles óptimos.</p>';
      return;
    }
    for (const p of items) {
      const card = document.createElement("article");
      card.className = "insight";
      const isExcess = p.status === "exceso";
      const msg = isExcess
        ? `Hay ${p.excessQty} unidades por encima del máximo. Capital inmovilizado: ${money.format(p.excessQty * p.precio)}. Pausa compras y evalúa redistribución.`
        : `Con un consumo de ${num.format(p.consumoDiario)}/día y ${p.leadTime} días de entrega, la cobertura es de ${num.format(p.coverage)} días. Genera la orden hoy para evitar el quiebre.`;
      card.innerHTML = `
        <header><h3></h3><span class="badge badge-${p.status}">${STATUS[p.status].label}</span></header>
        <p></p>
        <div class="suggest">
          <span>${isExcess ? "Excedente" : "Orden sugerida"}: <strong>${isExcess ? p.excessQty : p.suggestedQty} u</strong></span>
          ${isExcess ? "" : '<button class="btn btn-dark btn-sm" data-order>Generar orden</button>'}
        </div>`;
      card.querySelector("h3").textContent = p.nombre;
      card.querySelector("p").textContent = msg;
      const btn = card.querySelector("[data-order]");
      if (btn) btn.addEventListener("click", () => {
        adjustStock(p.sku, p.suggestedQty);
        toast(`Orden de ${p.suggestedQty} u de ${p.sku} recibida en inventario`);
      });
      box.appendChild(card);
    }
  }

  function renderHeroCard() {
    const top = state.products.map(analyze).sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status]).slice(0, 4);
    const box = $("#hero-rows");
    box.innerHTML = "";
    for (const p of top) {
      const row = document.createElement("div");
      row.className = "mini-row";
      const pct = Math.min(100, (p.stock / p.stockMax) * 100);
      row.innerHTML = `<span></span><b>${p.stock}/${p.stockMax}</b><div class="bar"><i style="width:${pct}%;background:${STATUS[p.status].color}"></i></div>`;
      row.querySelector("span").textContent = p.nombre;
      box.appendChild(row);
    }
  }

  function renderCategories() {
    const select = $("#filter-category");
    const current = select.value;
    const cats = [...new Set(state.products.map((p) => p.categoria))].sort((a, b) => a.localeCompare(b, "es"));
    select.innerHTML = '<option value="all">Todas las categorías</option>';
    cats.forEach((c) => select.add(new Option(c, c)));
    select.value = cats.includes(current) ? current : "all";
    state.category = select.value;
    const dl = $("#category-list");
    dl.innerHTML = "";
    cats.forEach((c) => dl.appendChild(new Option(c)));
  }

  function renderAll() {
    renderCategories();
    renderKpis();
    renderTable();
    renderInsights();
    renderHeroCard();
  }

  // ---------- Acciones ----------
  function adjustStock(sku, delta) {
    const p = state.products.find((x) => x.sku === sku);
    if (!p) return;
    p.stock = Math.max(0, p.stock + delta);
    persist();
    renderAll();
  }

  let toastTimer;
  function toast(text) {
    const t = $("#toast");
    t.textContent = text;
    t.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove("show"), 2600);
  }

  // ---------- Formulario ----------
  const dialog = $("#product-dialog");
  const form = $("#product-form");

  function openForm(sku = null) {
    state.editingSku = sku;
    form.reset();
    $("#form-error").textContent = "";
    $("#dialog-title").textContent = sku ? "Editar producto" : "Registrar producto";
    $("#submit-label").textContent = sku ? "Guardar cambios" : "Registrar producto";
    form.elements.sku.readOnly = Boolean(sku);
    if (sku) {
      const p = state.products.find((x) => x.sku === sku);
      if (!p) {
        toast("El producto ya no existe.");
        return;
      }
      Object.keys(p).forEach((k) => { if (form.elements[k]) form.elements[k].value = p[k]; });
    } else {
      const next = state.products.reduce((m, p) => Math.max(m, parseInt(p.sku.replace(/\D/g, ""), 10) || 0), 1000) + 1;
      form.elements.sku.value = `IPS-${next}`;
    }
    dialog.showModal();
    form.elements[sku ? "nombre" : "nombre"].focus();
  }

  form.addEventListener("submit", (e) => {
    e.preventDefault();
    if (e.submitter && e.submitter.value === "cancel") { dialog.close(); return; }
    const fd = new FormData(form);
    const data = {
      sku: String(fd.get("sku")).trim().toUpperCase(),
      nombre: String(fd.get("nombre")).trim(),
      categoria: String(fd.get("categoria")).trim(),
      proveedor: String(fd.get("proveedor")).trim(),
      ubicacion: String(fd.get("ubicacion")).trim().toUpperCase(),
      stock: Number(fd.get("stock")),
      stockMin: Number(fd.get("stockMin")),
      stockMax: Number(fd.get("stockMax")),
      consumoDiario: Number(fd.get("consumoDiario")),
      leadTime: Number(fd.get("leadTime")),
      precio: Number(fd.get("precio")),
    };
    const err = $("#form-error");
    if (!form.checkValidity()) { err.textContent = "Revisa los campos marcados como obligatorios."; return; }
    if ([data.stock, data.stockMin, data.stockMax, data.consumoDiario, data.leadTime, data.precio].some((n) => !Number.isFinite(n) || n < 0)) {
      err.textContent = "Los valores numéricos no pueden estar vacíos ni ser negativos.";
      return;
    }
    if (!Number.isInteger(data.stock) || !Number.isInteger(data.stockMin) || !Number.isInteger(data.stockMax) || !Number.isInteger(data.leadTime)) {
      err.textContent = "Stock y días de entrega deben ser cantidades enteras.";
      return;
    }
    if (data.stockMin >= data.stockMax) { err.textContent = "El stock mínimo debe ser menor que el máximo."; return; }
    if (!state.editingSku && state.products.some((p) => p.sku === data.sku)) { err.textContent = "Ya existe un producto con ese SKU."; return; }

    if (state.editingSku) {
      const i = state.products.findIndex((p) => p.sku === state.editingSku);
      state.products[i] = data;
      toast(`Producto ${data.sku} actualizado`);
    } else {
      state.products.unshift(data);
      toast(`Producto ${data.sku} registrado`);
    }
    persist();
    renderAll();
    dialog.close();
  });

  dialog.addEventListener("click", (e) => { if (e.target === dialog) dialog.close(); });
  $("#dialog-close").addEventListener("click", () => dialog.close());
  $("#cancel-product").addEventListener("click", () => dialog.close());

  // ---------- Eventos ----------
  document.querySelectorAll("[data-open-form]").forEach((b) => b.addEventListener("click", () => openForm()));

  $("#search").addEventListener("input", (e) => { state.query = e.target.value; renderTable(); });
  $("#filter-category").addEventListener("change", (e) => { state.category = e.target.value; renderTable(); });
  $(".chips").addEventListener("click", (e) => {
    const chip = e.target.closest(".chip");
    if (!chip) return;
    state.status = chip.dataset.status;
    renderKpis();
    renderTable();
  });

  document.querySelectorAll("th button[data-sort]").forEach((b) => b.addEventListener("click", () => {
    const key = b.dataset.sort;
    state.sortDir = state.sortKey === key && state.sortDir === "asc" ? "desc" : "asc";
    state.sortKey = key;
    renderTable();
  }));

  $("#inventory-body").addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-action]");
    if (!btn) return;
    const sku = btn.closest("tr").dataset.sku;
    const p = state.products.find((x) => x.sku === sku);
    if (!p) return;
    const action = btn.dataset.action;
    if (action === "edit") openForm(sku);
    if (action === "delete" && confirm(`¿Eliminar ${p.nombre} (${sku}) del inventario?`)) {
      state.products = state.products.filter((x) => x.sku !== sku);
      persist(); renderAll(); toast(`Producto ${sku} eliminado`);
    }
    if (action === "restock" || action === "consume") {
      const raw = prompt(`${action === "restock" ? "Entrada" : "Salida"} de unidades para ${p.nombre}:`, action === "restock" ? Math.max(1, analyze(p).suggestedQty) : 1);
      const qty = Math.floor(Number(raw));
      if (!raw || !Number.isFinite(qty) || qty <= 0) return;
      adjustStock(sku, action === "restock" ? qty : -qty);
      toast(`${action === "restock" ? "Entrada" : "Salida"} de ${qty} u registrada para ${sku}`);
    }
  });

  $("#export").addEventListener("click", () => {
    const blob = new Blob([JSON.stringify({ empresa: "Intorix Pro Supply", actualizado: new Date().toISOString().slice(0, 10), productos: state.products }, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    const url = URL.createObjectURL(blob);
    a.href = url;
    a.download = "inventario.json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 0);
    toast("Inventario exportado como JSON");
  });

  $("#reset").addEventListener("click", () => {
    if (!confirm("¿Restaurar los datos de ejemplo? Se perderán los cambios.")) return;
    try { localStorage.removeItem(STORAGE_KEY); } catch { /* modo sin almacenamiento persistente */ }
    state.products = normalizeProducts(JSON.parse($("#seed-data").textContent).productos);
    renderAll();
    toast("Datos de ejemplo restaurados");
  });

  // Menú móvil
  const toggle = $(".menu-toggle");
  const nav = $("#main-nav");
  toggle.addEventListener("click", () => {
    const open = toggle.getAttribute("aria-expanded") !== "true";
    toggle.setAttribute("aria-expanded", String(open));
    nav.classList.toggle("open", open);
  });
  nav.addEventListener("click", (e) => {
    if (e.target.closest("a")) { toggle.setAttribute("aria-expanded", "false"); nav.classList.remove("open"); }
  });

  // Resalta la sección activa en el menú
  const links = [...nav.querySelectorAll('a[href^="#"]')];
  if ("IntersectionObserver" in window) {
    const observer = new IntersectionObserver((entries) => {
      entries.forEach((en) => {
        if (!en.isIntersecting) return;
        links.forEach((l) => l.toggleAttribute("aria-current", l.getAttribute("href") === `#${en.target.id}`));
        links.forEach((l) => { if (l.hasAttribute("aria-current")) l.setAttribute("aria-current", "page"); });
      });
    }, { rootMargin: "-45% 0px -50% 0px" });
    links.forEach((l) => { const s = document.querySelector(l.getAttribute("href")); if (s) observer.observe(s); });
  }

  $("#year").textContent = new Date().getFullYear();

  loadData().then((products) => { state.products = normalizeProducts(products); renderAll(); });
})();