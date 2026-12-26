/* Atlas des compétences du Maroc — interface (vanilla JS) */
const state = { theme: "", subtheme: "", view: "overview", meta: null, mapMode: "maroc", kind: "", page: null };
const SECTOR_COLORS = {
  "Université & école": "#1034A6", "Recherche publique & État": "#6F8FA3", "Entreprise": "#B8722C",
  "Santé": "#8C5A6E", "ONG & associations": "#5E7D5B", "Autre": "#A7B0B8",
};
// Palette : bleu égyptien, bleu pierre, accent ocre (entreprises / brevets)
const PAL = { egyptian: "#1034A6", stone: "#6F8FA3", ochre: "#B8722C", ink: "#121826", muted: "#5B6675", grid: "#E6EAED", edge: "#C4CDD4" };
if (window.Chart) {
  Chart.defaults.font.family = '"IBM Plex Sans", "Helvetica Neue", Arial, sans-serif';
  Chart.defaults.font.size = 12; Chart.defaults.color = PAL.muted;
}
const PROFILE_LABEL = { maroc: "Maroc", diaspora: "Diaspora", international: "International" };
const KIND_LABEL = { publication: "Publication", projet: "Projet", brevet: "Brevet" };
const charts = {};
let map, mapLayer, network;

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmt = (n) => (n ?? 0).toLocaleString("fr-FR");
// N'accepte que des liens http(s) : bloque les liens « javascript: » ou « data: » piégés
const safeUrl = (u) => (/^https?:\/\//i.test(String(u || "").trim()) ? esc(String(u).trim()) : "#");
const plural = (n, one, many) => `<b>${fmt(n)}</b> ${(n || 0) > 1 ? many : one}`;
const debounce = (fn, ms = 300) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

// Données : la base SQLite est chargée dans le navigateur et interrogée localement (api.js)
const atlasReady = AtlasData.load();
async function api(path, params = {}) {
  return (await atlasReady).api(path, params);
}
const filt = () => ({ theme: state.theme, subtheme: state.subtheme });

function profileBadge(p) {
  let txt = PROFILE_LABEL[p.profile] || p.profile;
  return `<span class="badge ${esc(p.profile)}">${esc(txt)}</span>`;
}
const demoBadge = (o) => (o.is_demo || o.demo ? ' <span class="badge demo">DÉMO</span>' : "");
// Lien vers la page d'un sous-thème (#sous-theme/<thème>/<sous-thème encodé>)
const subLink = (theme, sub) => `#sous-theme/${theme}/${encodeURIComponent(sub)}`;
const themeOf = (sub) => Object.keys(state.meta.themes).find((t) => state.meta.themes[t].subthemes.includes(sub));
const tagLink = (sub, theme, extra = "") => {
  const th = theme || themeOf(sub);
  return th ? `<a class="tag" href="${subLink(th, sub)}">${esc(sub)}${extra}</a>` : `<span class="tag">${esc(sub)}${extra}</span>`;
};
const tags = (list) => (list || []).filter(Boolean).map((s) => tagLink(s)).join("");

/* ------------------------------------------------------------ initialisation */
async function init() {
  state.meta = await api("meta");
  const chips = $("#themeChips");
  chips.innerHTML = [["", "Eau + Nutrition"], ...Object.entries(state.meta.themes).map(([k, v]) => [k, v.label])]
    .map(([k, l]) => `<button data-theme="${k}" class="${k === "" ? "active" : ""}">${esc(l)}</button>`).join("");
  chips.onclick = (e) => {
    const b = e.target.closest("button"); if (!b) return;
    state.theme = b.dataset.theme; state.subtheme = "";
    chips.querySelectorAll("button").forEach((x) => x.classList.toggle("active", x === b));
    fillSubthemes(); refresh();
  };
  fillSubthemes();
  $("#subthemeSelect").onchange = (e) => {
    state.subtheme = e.target.value;
    closeSheets();
    if (["themes", "subtheme"].includes(state.view) && state.subtheme) location.hash = subLink(state.theme || themeOf(state.subtheme), state.subtheme);
    else refresh();
  };

  $("#tabs").onclick = (e) => {
    const b = e.target.closest("button"); if (!b) return;
    location.hash = b.dataset.view;   // le routeur (hashchange) affiche la vue
  };
  window.addEventListener("hashchange", route);

  const sectorOpts = state.meta.sectors.map((s) => `<option>${esc(s)}</option>`).join("");
  $("#expertSector").innerHTML = `<option value="">Tous secteurs</option>${sectorOpts}`;
  $("#joinSector").innerHTML = sectorOpts;
  const expReset = () => { state.expPage = 0; loadExperts(); };
  $("#expertQ").oninput = debounce(expReset);
  ["#expertProfile", "#expertSector"].forEach((s) => ($(s).onchange = expReset));
  $("#expertSort").onchange = (e) => { state.expSort = e.target.value; expReset(); };
  const outReset = () => { state.outPage = 0; loadOutputs(); };
  $("#outputQ").oninput = debounce(outReset);
  segment("#kindSeg", "kind", outReset);
  segment("#mapMode", "mapMode", loadMap);
  $("#netIntl").onchange = loadNetwork; $("#netN").onchange = loadNetwork;
  $("#drawerClose").onclick = closeDrawer;
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") { closeDrawer(); closeSheets(); } });
  initMatch(); initJoin(); initMobileNav();
  if (isMobile()) $("#expertQ").placeholder = "Nom, organisation ou mot-clé…";

  const by = state.meta.sources.by_kind;
  $("#sourcesInfo").innerHTML = "Sources chargées : " + by.map((r) =>
    `${fmt(r.n)} ${esc(KIND_LABEL[r.kind] || r.kind).toLowerCase()}s (${esc(r.source)}${r.is_demo ? ", démo" : ""})`).join(" · ") +
    (state.meta.sources.openalex_date ? ` · extraction OpenAlex du ${esc(state.meta.sources.openalex_date)}` : "");
  route();
}

/* Routeur : #<vue> ou #sous-theme/<thème>/<sous-thème> */
function route() {
  closeDrawer(); closeSheets();
  const h = location.hash.slice(1);
  if (h.startsWith("sous-theme/")) {
    const parts = h.split("/");
    state.page = { theme: parts[1], subtheme: decodeURIComponent(parts.slice(2).join("/")) };
    return showView("subtheme");
  }
  showView(h && document.getElementById("view-" + h) ? h : "overview");
}

/* Applique un filtre global (thème / sous-thème) puis ouvre une vue */
function goFiltered(view, theme, sub, extra = {}) {
  state.theme = theme || ""; state.subtheme = sub || "";
  Object.assign(state, extra);
  document.querySelectorAll("#themeChips button").forEach((b) => b.classList.toggle("active", b.dataset.theme === state.theme));
  fillSubthemes();
  if (extra.kind !== undefined) document.querySelectorAll("#kindSeg button").forEach((b) => b.classList.toggle("active", b.dataset.kind === extra.kind));
  if (location.hash.slice(1) === view) refresh(); else location.hash = view;
}

function showView(view) {
  state.view = view;
  if (view !== "subtheme") document.title = "Atlas · des compétences du Maroc";
  const tab = view === "subtheme" ? "themes" : view;
  document.querySelectorAll("#tabs button").forEach((x) => x.classList.toggle("active", x.dataset.view === tab));
  document.querySelectorAll("#bottomnav button").forEach((x) => x.classList.toggle("active",
    x.dataset.view === tab || (x.dataset.more !== undefined && MORE_VIEWS.includes(tab))));
  window.scrollTo(0, 0);
  document.querySelectorAll(".view").forEach((v) => v.classList.toggle("active", v.id === "view-" + view));
  refresh();
}

function segment(sel, key, cb) {
  $(sel).onclick = (e) => {
    const b = e.target.closest("button"); if (!b) return;
    state[key] = Object.values(b.dataset)[0];
    $(sel).querySelectorAll("button").forEach((x) => x.classList.toggle("active", x === b));
    cb();
  };
}

function fillSubthemes() {
  const themes = state.theme ? { [state.theme]: state.meta.themes[state.theme] } : state.meta.themes;
  $("#subthemeSelect").innerHTML = '<option value="">Tous les sous-thèmes</option>' +
    Object.values(themes).map((t) => `<optgroup label="${esc(t.label)}">${t.subthemes.map((s) =>
      `<option ${s === state.subtheme ? "selected" : ""}>${esc(s)}</option>`).join("")}</optgroup>`).join("");
}

function refresh() {
  state.expPage = 0; state.outPage = 0;   // un changement de vue ou de filtre global repart de la page 1
  updateFilterLabel();
  ({ overview: loadOverview, themes: loadThemes, subtheme: loadSubtheme, map: loadMap, experts: loadExperts,
     network: loadNetwork, gaps: loadGaps, outputs: loadOutputs }[state.view] || (() => {}))();
}

/* ------------------------------------------------------------ navigation mobile */
// Vues regroupées sous « Plus » dans la barre du bas
const MORE_VIEWS = ["map", "network", "outputs"];
const isMobile = () => window.matchMedia("(max-width: 760px)").matches;
function openSheet(sel) {
  closeSheets();
  $(sel).classList.add("open");
  $("#scrim").hidden = false;
  document.body.classList.add("sheet-open");
}
function closeSheets() {
  document.querySelectorAll("#filters.open, .sheet.open").forEach((x) => x.classList.remove("open"));
  $("#scrim").hidden = true;
  document.body.classList.remove("sheet-open");
}
function initMobileNav() {
  // Sur mobile, le panneau des filtres sort de l'en-tête : sinon l'en-tête (position sticky)
  // l'enferme dans son plan d'empilement et le fond assombri passe par-dessus
  const mq = window.matchMedia("(max-width: 760px)"), filters = $("#filters");
  const placeFilters = () => { closeSheets(); (mq.matches ? document.body : $(".top")).appendChild(filters); };
  mq.addEventListener("change", placeFilters); placeFilters();
  $("#bottomnav").onclick = (e) => {
    const b = e.target.closest("button"); if (!b) return;
    if (b.dataset.more !== undefined) return openSheet("#moreSheet");
    location.hash = b.dataset.view;
  };
  $("#moreSheet").onclick = (e) => {
    const b = e.target.closest("[data-view]"); if (!b) return;
    closeSheets(); location.hash = b.dataset.view;
  };
  $("#filterBtn").onclick = () => openSheet("#filters");
  document.querySelectorAll("[data-close]").forEach((b) => (b.onclick = closeSheets));
  $("#scrim").onclick = closeSheets;
}
function updateFilterLabel() {
  const theme = state.theme ? state.meta.themes[state.theme].label : "Eau + Nutrition";
  $("#filterLabel").textContent = state.subtheme || theme;
  $("#filterBtn").classList.toggle("on", Boolean(state.theme || state.subtheme));
}
// Coupe un libellé long en lignes (axes de graphiques sur petit écran)
function wrapLabel(text, max = 18) {
  const lines = [""];
  text.split(" ").forEach((w) => {
    const cur = lines[lines.length - 1];
    if (cur && (cur + " " + w).length > max) lines.push(w); else lines[lines.length - 1] = cur ? cur + " " + w : w;
  });
  return lines.length > 1 ? lines : text;
}

/* ------------------------------------------------------------ vue d'ensemble */
async function loadOverview() {
  const s = await api("stats", filt());
  const k = s.kinds, ppl = s.people;
  const nOrgs = s.orgs_by_sector.reduce((a, r) => a + r.n, 0);
  const nEnt = (s.orgs_by_sector.find((r) => r.sector === "Entreprise") || {}).n || 0;
  $("#kpis").innerHTML = [
    [k.publication, "Publications", "affiliation marocaine, depuis 2016"],
    [k.projet, "Projets collaboratifs", ""],
    [k.brevet, "Brevets", "PCT + dépôts nationaux", "warm"],
    [ppl.maroc, "Chercheur·es au Maroc", "auteurs actifs sur le thème"],
    [ppl.diaspora, "Diaspora & alumni", "", "accent"],
    [nOrgs, "Organisations marocaines", `dont ${nEnt} entreprises`],
  ].map(([v, l, sub, cls]) => `<div class="kpi ${cls || ""}"><div class="v">${fmt(v)}</div><div class="l">${l}</div>${sub ? `<div class="s">${sub}</div>` : ""}</div>`).join("");

  // sous-thèmes
  const subs = s.subthemes.filter((r) => !state.subtheme || r.subtheme === state.subtheme);
  const subLabel = (r) => (r.subtheme.startsWith("Autre") && !state.theme ? `Autre (${state.meta.themes[r.theme].label.toLowerCase()})` : r.subtheme);
  drawChart("chartSubs", {
    type: "bar",
    data: { labels: subs.map(subLabel).map((l) => (isMobile() ? wrapLabel(l) : l)), datasets: [{ data: subs.map((r) => r.n),
      backgroundColor: subs.map((r) => (r.theme === "eau" ? PAL.egyptian : PAL.stone)), borderRadius: 0, barPercentage: 0.7 }] },
    options: { indexAxis: "y", plugins: { legend: { display: false } }, maintainAspectRatio: false,
      scales: { x: { grid: { color: PAL.grid }, border: { display: false } }, y: { grid: { display: false }, ticks: { color: PAL.ink, autoSkip: false } } },
      onHover: (e, el) => { e.native.target.style.cursor = el[0] ? "pointer" : "default"; },
      onClick: (_, el) => { if (el[0]) location.hash = subLink(subs[el[0].index].theme, subs[el[0].index].subtheme); } },
  });
  // années
  const years = [...new Set(s.years.map((r) => r.year))].filter((y) => y >= 2008 && y <= new Date().getFullYear()).sort();
  const series = (kind) => years.map((y) => (s.years.find((r) => r.year === y && r.kind === kind) || {}).n || 0);
  drawChart("chartYears", {
    type: "bar",
    data: { labels: years, datasets: [
      { label: "Publications", data: series("publication"), backgroundColor: PAL.egyptian },
      { label: "Projets", data: series("projet"), backgroundColor: PAL.stone },
      { label: "Brevets", data: series("brevet"), backgroundColor: PAL.ochre }] },
    options: { maintainAspectRatio: false, plugins: { legend: { position: "bottom", align: "start", labels: { boxWidth: 10, boxHeight: 10 } } },
      scales: { x: { stacked: true, grid: { display: false } }, y: { stacked: true, grid: { color: PAL.grid }, border: { display: false } } } },
  });
  // secteurs
  const max = Math.max(1, ...s.orgs_by_sector.map((r) => r.n));
  $("#sectorBars").innerHTML = `<div class="bars">${s.orgs_by_sector.map((r) => `<div class="bar"><span>${esc(r.sector)}</span>
    <div class="track"><div class="fill" style="width:${(100 * r.n) / max}%;background:${SECTOR_COLORS[r.sector] || PAL.edge}"></div></div>
    <b class="num">${r.n}</b></div>`).join("")}</div>`;
  // top orgs
  $("#topOrgs").innerHTML = `<div class="tablewrap"><table class="rtable"><thead><tr><th>Organisation</th><th>Secteur</th><th>Ville</th>
    <th class="num">Publications</th><th class="num">Projets</th><th class="num">Brevets</th></tr></thead><tbody>
    ${s.top_orgs.map((o) => `<tr class="click" data-org="${esc(o.id)}"><td><b>${esc(o.name)}</b></td><td class="sub">${esc(o.sector)}</td>
    <td class="sub">${esc(o.city || "")}</td><td class="num" data-label="publ.">${fmt(o.pubs)}</td><td class="num" data-label="projets">${fmt(o.projets)}</td><td class="num" data-label="brevets">${fmt(o.brevets)}</td></tr>`).join("")}
    </tbody></table></div>`;
  bindOpeners($("#topOrgs"));
}

function drawChart(id, cfg) {
  if (charts[id]) charts[id].destroy();
  charts[id] = new Chart(document.getElementById(id), cfg);
}

/* ------------------------------------------------------------ carte */
async function loadMap() {
  if (!map) {
    map = L.map("map", { worldCopyJump: true }).setView([31.8, -7.1], 6);
    // Fond de carte : Esri gris clair (sans clé)
    const t = state.meta.tiles;
    L.tileLayer(t.url, { attribution: t.attribution, maxZoom: t.maxZoom, detectRetina: false }).addTo(map);
  }
  setTimeout(() => map.invalidateSize(), 50);
  const d = await api("map", filt());
  if (mapLayer) mapLayer.remove();
  mapLayer = L.layerGroup().addTo(map);
  if (state.mapMode === "maroc") {
    $("#mapLegend").innerHTML = Object.entries(SECTOR_COLORS).map(([s, c]) => `<span style="--c:${c}">${esc(s)}</span>`).join("");
    // Plusieurs organisations peuvent partager les coordonnées d'une ville : léger décalage
    const seen = {};
    d.maroc.forEach((o) => {
      const key = `${o.lat.toFixed(2)},${o.lng.toFixed(2)}`; const i = (seen[key] = (seen[key] || 0) + 1) - 1;
      const ang = i * 2.4, r = i ? 0.03 * Math.sqrt(i) : 0;
      L.circleMarker([o.lat + r * Math.sin(ang), o.lng + r * Math.cos(ang)], {
        radius: 4 + Math.sqrt(o.n) * 1.1, color: "#fff", weight: 1.5, fillOpacity: 0.85,
        fillColor: SECTOR_COLORS[o.sector] || PAL.edge })
        .bindTooltip(`<b>${esc(o.name)}</b>${o.demo ? " (démo)" : ""}<br>${esc(o.city || "")} · ${fmt(o.pubs)} publ. · ${fmt(o.projets)} projets · ${fmt(o.brevets)} brevets`)
        .on("click", () => openOrg(o.id)).addTo(mapLayer);
    });
    map.setView([31.8, -7.1], 6);
  } else {
    $("#mapLegend").innerHTML = `<span style="--c:${PAL.egyptian}">Lieu de travail actuel de membres de la diaspora (${d.diaspora.reduce((a, r) => a + r.n, 0)} personnes)</span>`;
    d.diaspora.forEach((o) => {
      L.circleMarker([o.lat, o.lng], { radius: 4 + Math.sqrt(o.n) * 2.5, color: "#fff", weight: 1.5, fillOpacity: 0.85, fillColor: PAL.egyptian })
        .bindTooltip(`<b>${esc(o.name)}</b> (${esc(o.country)})<br>${esc(o.names)}`)
        .on("click", () => openOrg(o.id)).addTo(mapLayer);
    });
    L.circleMarker([31.8, -7.1], { radius: 8, color: "#fff", weight: 2, fillColor: PAL.ochre, fillOpacity: 1 }).bindTooltip("Maroc").addTo(mapLayer);
    map.setView([35, 0], 3);
  }
}

/* ------------------------------------------------------------ experts */
const EXPERT_COLS = [
  ["name", "Expert·e", ""], [null, "Organisation", ""], [null, "Domaines", ""],
  ["pubs", "Publ.", "num"], ["patents", "Brevets", "num"], ["projects", "Projets", "num"], ["cited", "Citations", "num"],
];
async function loadExperts() {
  const size = state.expSize || 50;
  const d = await api("experts", { ...filt(), q: $("#expertQ").value.trim(), profile: $("#expertProfile").value,
    sector: $("#expertSector").value, limit: size, offset: (state.expPage || 0) * size, sort: state.expSort || "score" });
  const sort = state.expSort || "score";
  $("#expertTable").innerHTML = `<thead><tr>${EXPERT_COLS.map(([k, label, cls]) => k
      ? `<th class="${cls} sortable ${sort === k ? "sorted" : ""}" data-sort="${k}" title="Cliquer pour trier par ${label.toLowerCase()}">${label}<span class="sorticon" aria-hidden="true">${sort === k ? (k === "name" ? "↑" : "↓") : "↕"}</span></th>`
      : `<th class="${cls}">${label}</th>`).join("")}</tr></thead><tbody>
    ${d.results.map((p) => `<tr class="click" data-person="${esc(p.id)}">
      <td><b>${esc(p.name)}</b>${p.profile !== "maroc" ? " " + profileBadge(p) : ""}</td>
      <td>${esc(p.org_name || "—")}<span class="muted">${p.city ? " · " + esc(p.city) : ""}${p.profile !== "maroc" && p.country ? " · " + esc(p.country) : ""}</span></td>
      <td class="domains">${tags(p.subthemes.slice(0, 2))}${p.subthemes.length > 2 ? `<span class="more">+${p.subthemes.length - 2}</span>` : ""}</td>
      <td class="num" data-label="publ.">${fmt(p.n_pubs)}</td><td class="num" data-label="brevets">${fmt(p.n_patents)}</td><td class="num" data-label="projets">${fmt(p.n_projects)}</td>
      <td class="num${p.n_theme ? "" : " na"}" data-label="citations">${p.n_theme ? fmt(p.cited_theme) : "—"}</td></tr>`).join("")
      || `<tr><td colspan="${EXPERT_COLS.length}" class="empty">Aucun résultat.</td></tr>`}</tbody>`;
  $("#expertTable").querySelectorAll("th.sortable").forEach((th) => th.onclick = () => {
    state.expSort = state.expSort === th.dataset.sort ? "score" : th.dataset.sort;  // 2e clic : retour à la pertinence
    $("#expertSort").value = state.expSort;
    state.expPage = 0; loadExperts();
  });
  bindOpeners($("#expertTable"));
  renderPager($("#expertPager"), d.total, state.expPage || 0, size, (page, newSize) => {
    if (newSize) state.expSize = newSize;
    state.expPage = page; loadExperts();
    $("#view-experts").scrollIntoView({ block: "start" });
  }, sort === "score" ? "classé·es par pertinence (productions, citations, récence)" : "");
}

/* Pagination réutilisable : « 1–50 sur 3 991 · ‹ 1 2 3 … 80 › · 50 par page » */
function renderPager(el, total, page, size, go, note = "") {
  const pages = Math.max(1, Math.ceil(total / size));
  const from = total ? page * size + 1 : 0, to = Math.min(total, (page + 1) * size);
  const nums = [...new Set([0, 1, page - 1, page, page + 1, pages - 2, pages - 1])].filter((n) => n >= 0 && n < pages).sort((a, b) => a - b);
  let html = "", prev = -1;
  nums.forEach((n) => { if (n - prev > 1) html += '<span class="gap">…</span>'; html += `<button data-p="${n}" class="${n === page ? "active" : ""}">${n + 1}</button>`; prev = n; });
  el.innerHTML = `<span class="count">${fmt(from)}–${fmt(to)} sur <b>${fmt(total)}</b>${note ? ` · ${note}` : ""}</span>
    <span class="pages"><button data-p="${page - 1}" ${page === 0 ? "disabled" : ""} aria-label="Page précédente">‹</button>${html}
    <button data-p="${page + 1}" ${page >= pages - 1 ? "disabled" : ""} aria-label="Page suivante">›</button></span>
    <label class="size"><select>${[25, 50, 100].map((n) => `<option ${n === size ? "selected" : ""}>${n}</option>`).join("")}</select> par page</label>`;
  el.querySelectorAll("button[data-p]").forEach((b) => b.onclick = () => go(+b.dataset.p));
  el.querySelector("select").onchange = (e) => go(0, +e.target.value);
}

/* ------------------------------------------------------------ réseau */
async function loadNetwork() {
  const d = await api("graph", { ...filt(), intl: $("#netIntl").checked ? 1 : "", n: $("#netN").value });
  $("#netLegend").innerHTML = Object.entries(SECTOR_COLORS).map(([s, c]) => `<span style="--c:${c}">${esc(s)}</span>`).join("") +
    `<span class="ring">Hors Maroc (bordure pointillée)</span>`;
  const nodes = d.nodes.map((n) => ({
    id: n.id, label: n.name.length > 34 ? n.name.slice(0, 32) + "…" : n.name, value: n.n,
    title: `${n.name} (${n.country}) — ${n.n} productions, ${n.projets} projets, ${n.brevets} brevets`,
    color: { background: SECTOR_COLORS[n.sector] || PAL.edge, border: n.country === "MA" ? "#fff" : PAL.ink },
    shapeProperties: { borderDashes: n.country === "MA" ? false : [4, 3] }, borderWidth: n.country === "MA" ? 1 : 2,
    font: { size: 13, color: PAL.ink, face: "IBM Plex Sans, Arial, sans-serif" },
  }));
  const edges = d.edges.map((e) => ({ from: e.source, to: e.target, value: e.w,
    title: `${e.w} production(s) commune(s)${e.non_pub ? `, dont ${e.non_pub} projet/brevet` : ""}`,
    color: { color: e.non_pub ? PAL.ochre : PAL.edge, opacity: e.non_pub ? 0.9 : 0.6 } }));
  const data = { nodes: new vis.DataSet(nodes), edges: new vis.DataSet(edges) };
  const options = {
    nodes: { shape: "dot", scaling: { min: 6, max: 40, label: { enabled: true, min: 11, max: 20 } } },
    edges: { scaling: { min: 0.5, max: 8 }, smooth: false },
    physics: { solver: "forceAtlas2Based", forceAtlas2Based: { gravitationalConstant: -60, springLength: 120 }, stabilization: { iterations: 200 } },
    interaction: { hover: true, tooltipDelay: 100 },
  };
  if (network) network.destroy();
  network = new vis.Network($("#network"), data, options);
  network.on("click", (p) => p.nodes[0] && openOrg(p.nodes[0]));
  network.once("stabilizationIterationsDone", () => network.setOptions({ physics: false }));
}

/* ------------------------------------------------------------ opportunités */
async function loadGaps() {
  const d = await api("gaps");
  const rows = d.rows.filter((r) => (!state.theme || r.theme === state.theme) && (!state.subtheme || r.subtheme === state.subtheme));
  const cols = [["pubs", "Publications"], ["brevets", "Brevets"], ["projets", "Projets UE"], ["experts_ma", "Chercheur·es MA"], ["univ", "Universités"],
                ["public", "Recherche pub. & santé"], ["entreprises", "Entreprises"], ["diaspora", "Diaspora"]];
  const max = Object.fromEntries(cols.map(([k]) => [k, Math.max(1, ...rows.map((r) => r[k]))]));
  const heat = (k, v) => `background:rgba(${k === "diaspora" ? "16,52,166" : k === "entreprises" || k === "brevets" ? "184,114,44" : "111,143,163"},${(0.05 + (k === "diaspora" ? 0.28 : 0.42) * v / max[k]).toFixed(2)})`;
  let html = `<thead><tr><th>Sous-thème</th>${cols.map(([, l]) => `<th class="num">${l}</th>`).join("")}<th>Signaux</th></tr></thead><tbody>`;
  let cur = "";
  rows.forEach((r) => {
    if (r.theme !== cur) { cur = r.theme; html += `<tr class="theme-row"><td colspan="${cols.length + 2}">${esc(state.meta.themes[cur].label)}</td></tr>`; }
    html += `<tr><td><a href="${subLink(r.theme, r.subtheme)}">${esc(r.subtheme)}</a></td>
      ${cols.map(([k, l]) => `<td class="heat" data-label="${esc(l)}" style="${heat(k, r[k])}">${fmt(r[k])}</td>`).join("")}
      <td class="sigs">${r.signals.map(([t, txt]) => `<span class="sig ${t}">${esc(txt)}</span>`).join("") || '<span class="muted small">—</span>'}</td></tr>`;
  });
  $("#gapTable").innerHTML = html + "</tbody>";
  $("#gapNote").textContent = d.note;

}

/* ------------------------------------------------------------ thématiques (index) */
async function loadThemes() {
  const d = await api("gaps");
  const maxPubs = Math.max(1, ...d.rows.map((r) => r.pubs));
  $("#themesIndex").innerHTML = Object.entries(state.meta.themes).map(([th, t]) => {
    const rows = d.rows.filter((r) => r.theme === th).sort((a, b) => a.subtheme.startsWith("Autre") - b.subtheme.startsWith("Autre") || b.pubs - a.pubs);
    return `<h3 class="sectionhead">${esc(t.label)}</h3><div class="tcards">${rows.map((r) => `
      <a class="tcard" href="${subLink(th, r.subtheme)}">
        <span class="tname">${esc(r.subtheme)}</span>
        <span class="tbar"><span style="width:${(100 * r.pubs) / maxPubs}%"></span></span>
        <span class="tstats">
          <span>${plural(r.pubs, "publ.", "publ.")}</span><span class="warm">${plural(r.brevets, "brevet", "brevets")}</span>
          <span>${plural(r.projets, "projet", "projets")}</span><span>${plural(r.experts_ma, "expert", "experts")}</span>
          <span>${plural(r.diaspora, "diaspora", "diaspora")}</span><span class="warm">${plural(r.entreprises, "entreprise", "entreprises")}</span>
        </span>
        ${r.signals[0] ? `<span class="sig ${r.signals[0][0]}">${esc(r.signals[0][1])}</span>` : ""}
      </a>`).join("")}</div>`;
  }).join("");
}

/* ------------------------------------------------------------ page d'un sous-thème */
async function loadSubtheme() {
  const { theme, subtheme } = state.page || {};
  $("#subPage").innerHTML = '<div class="empty">Chargement…</div>';
  const d = await api("subtheme", { theme, subtheme });
  if (d.error) { $("#subPage").innerHTML = `<div class="empty">${esc(d.error)}. <a href="#themes">Retour aux thématiques</a></div>`; return; }
  document.title = `${d.subtheme} · Atlas`;
  const g = d.gap || { signals: [], entreprises: 0, univ: 0, public: 0 };
  const k = d.kinds;
  const bySector = (sectors) => d.orgs.filter((o) => sectors.includes(o.sector));
  const orgList = (list, empty) => list.length ? `<ol class="rank">${list.slice(0, 8).map((o) => `
      <li data-org="${esc(o.id)}"><span class="rname">${esc(o.name)}</span><span class="rmeta">${esc(o.city || "")}</span>
      <span class="rnum">${fmt(o.pubs)} p · ${fmt(o.brevets)} b · ${fmt(o.projets)} pr</span></li>`).join("")}</ol>`
    : `<p class="gapnote">${empty}</p>`;
  const expertRows = (list, diaspora) => `<table class="compact rtable"><thead><tr><th>Expert·e</th><th>Organisation</th>
      ${diaspora ? '<th class="num" title="Ensemble de sa carrière (OpenAlex)">Travaux (carrière)</th><th class="num">Citations (carrière)</th>'
                 : '<th class="num">Publ.</th><th class="num">Brevets</th><th class="num">Citations</th>'}</tr></thead><tbody>
      ${list.map((p) => `<tr class="click" data-person="${esc(p.id)}"><td><b>${esc(p.name)}</b></td>
        <td>${esc(p.org_name || "—")}${diaspora && p.country ? ` <span class="muted">(${esc(p.country)})</span>` : ""}</td>
        ${diaspora ? `<td class="num" data-label="travaux">${fmt(p.works_total)}</td>` : `<td class="num" data-label="publ.">${fmt(p.n_pubs)}</td><td class="num" data-label="brevets">${fmt(p.n_patents)}</td>`}
        <td class="num" data-label="citations">${fmt(diaspora ? p.cited_total : p.cited_theme)}</td></tr>`).join("")
      || `<tr><td colspan="5" class="muted">Personne d'identifié.</td></tr>`}</tbody></table>`;
  const outList = (list, empty) => list.length ? `<ul class="plain">${list.map((o) => {
      const x = JSON.parse(o.extra || "{}");
      const who = o.kind === "brevet" ? (x.applicant || "") : (o.orgs_ma || "");
      return `<li><a href="${safeUrl(o.url || "#")}" target="_blank" rel="noopener">${esc(o.title)}</a>
        <span class="meta">${esc(o.year || "")}${o.cited != null && o.kind === "publication" ? ` · ${fmt(o.cited)} citations` : ""}${x.programme ? ` · ${esc(x.programme)}` : ""}${x.pct ? " · PCT" : o.kind === "brevet" ? " · dépôt national" : ""}${who ? ` · ${esc(who)}` : ""}</span></li>`;
    }).join("")}</ul>` : `<p class="gapnote">${empty}</p>`;

  $("#subPage").innerHTML = `
    <nav class="crumbs"><a href="#themes">Thématiques</a><span>/</span><a href="#themes">${esc(d.theme_label)}</a><span>/</span>${esc(d.subtheme)}</nav>
    <div class="pagehead">
      <h2>${esc(d.subtheme)}</h2>
      ${d.keywords.length ? `<p class="muted small">Classification par mots-clés : ${d.keywords.map(esc).join(", ")}</p>` : ""}
    </div>
    <div class="kpis">
      <div class="kpi"><div class="v">${fmt(k.publication)}</div><div class="l">Publications</div></div>
      <div class="kpi warm"><div class="v">${fmt(k.brevet)}</div><div class="l">Brevets</div></div>
      <div class="kpi"><div class="v">${fmt(k.projet)}</div><div class="l">Projets UE</div></div>
      <div class="kpi"><div class="v">${fmt(d.experts.n_maroc)}</div><div class="l">Chercheur·es au Maroc</div></div>
      <div class="kpi accent"><div class="v">${fmt(d.experts.n_diaspora)}</div><div class="l">Diaspora & alumni</div></div>
      <div class="kpi warm"><div class="v">${fmt(g.entreprises)}</div><div class="l">Entreprises marocaines</div></div>
    </div>
    <div class="grid2">
      <div class="card"><h3>Dynamique annuelle</h3><div class="chartbox"><canvas id="chartSubYears"></canvas></div></div>
      <div class="card signals"><h3>Signaux</h3>${g.signals.map(([t, txt]) => `<span class="sig ${t}">${esc(txt)}</span>`).join("") || '<p class="muted">Aucun signal particulier.</p>'}
        ${d.related.length ? `<h3 style="margin-top:18px">Sous-thèmes connexes <small>productions partagées</small></h3>
        <div>${d.related.map((r) => tagLink(r.subtheme, r.theme, ` · ${r.n}`)).join("")}</div>` : ""}</div>
    </div>
    <div class="card"><h3>Organisations marocaines <small>p = publications · b = brevets · pr = projets</small></h3>
      <div class="orgcols">
        <div><h4 class="colhead">Universités & écoles</h4>${orgList(bySector(["Université & école"]), "Aucune université identifiée.")}</div>
        <div><h4 class="colhead">Recherche publique & santé</h4>${orgList(bySector(["Recherche publique & État", "Santé"]), "Aucun organisme public identifié.")}</div>
        <div><h4 class="colhead warm">Entreprises</h4>${orgList(bySector(["Entreprise"]), "Aucune entreprise marocaine identifiée : maillon manquant pour le transfert.")}</div>
      </div>
    </div>
    <div class="grid2">
      <div class="card"><h3>Expert·es au Maroc <small>${fmt(d.experts.n_maroc)} au total</small></h3>${expertRows(d.experts.maroc, false)}
        <button class="linkbtn" id="seeExperts">Voir tous les expert·es de ce sous-thème →</button></div>
      <div class="card"><h3>Diaspora & alumni <small>${fmt(d.experts.n_diaspora)} au total</small></h3>${expertRows(d.experts.diaspora, true)}
        <button class="linkbtn" id="seeDiaspora">Voir toute la diaspora de ce sous-thème →</button></div>
    </div>
    <div class="card"><h3>Brevets <small>${fmt(k.brevet)} · PATENTSCOPE / EPO</small></h3>
      ${outList(d.patents, "Aucun brevet identifié sur ce sous-thème.")}</div>
    <div class="card"><h3>Projets collaboratifs <small>${fmt(k.projet)} · CORDIS</small></h3>
      ${outList(d.projects, "Aucun projet européen avec partenaire marocain identifié.")}</div>
    <div class="grid2">
      <div class="card"><h3>Publications les plus citées</h3>${outList(d.pubs_top, "Aucune publication.")}</div>
      <div class="card"><h3>Publications récentes</h3>${outList(d.pubs_recent, "Aucune publication.")}
        <button class="linkbtn" id="seeOutputs">Toutes les publications & brevets de ce sous-thème →</button></div>
    </div>
    <div class="card"><h3>Partenaires internationaux <small>organisations étrangères co-autrices ou co-déposantes</small></h3>
      <ol class="rank cols2">${d.partners.map((o) => `<li data-org="${esc(o.id)}"><span class="rname">${esc(o.name)}</span><span class="rmeta">${esc(o.country)}</span><span class="rnum">${fmt(o.n)}</span></li>`).join("") || '<li class="muted">—</li>'}</ol></div>`;

  const years = [...new Set(d.years.map((r) => r.year))].filter((y) => y <= new Date().getFullYear()).sort();
  const series = (kind) => years.map((y) => (d.years.find((r) => r.year === y && r.kind === kind) || {}).n || 0);
  drawChart("chartSubYears", {
    type: "bar",
    data: { labels: years, datasets: [
      { label: "Publications", data: series("publication"), backgroundColor: PAL.egyptian },
      { label: "Projets", data: series("projet"), backgroundColor: PAL.stone },
      { label: "Brevets", data: series("brevet"), backgroundColor: PAL.ochre }] },
    options: { maintainAspectRatio: false, plugins: { legend: { position: "bottom", align: "start", labels: { boxWidth: 10, boxHeight: 10 } } },
      scales: { x: { stacked: true, grid: { display: false } }, y: { stacked: true, grid: { color: PAL.grid }, border: { display: false } } } },
  });
  bindOpeners($("#subPage"));
  $("#seeExperts").onclick = () => { $("#expertProfile").value = "maroc"; goFiltered("experts", theme, subtheme); };
  $("#seeDiaspora").onclick = () => { $("#expertProfile").value = "diaspora"; goFiltered("experts", theme, subtheme); };
  $("#seeOutputs").onclick = () => goFiltered("outputs", theme, subtheme, { kind: "" });
}

/* ------------------------------------------------------------ constituer une équipe */
function initMatch() {
  const ex = [
    "Réduire la consommation d'eau de l'irrigation des agrumes dans le Souss grâce à des capteurs connectés",
    "Lutter contre l'anémie des enfants en milieu rural avec des aliments enrichis à base de produits locaux",
    "Dessalement d'eau de mer par énergie solaire pour une ville côtière",
    "Valoriser les margines des huileries d'olive et réutiliser les eaux usées traitées",
  ];
  $("#matchExamples").innerHTML = ex.map((t) => `<button type="button">${esc(t)}</button>`).join("");
  $("#matchExamples").onclick = (e) => { if (e.target.tagName === "BUTTON") { $("#matchText").value = e.target.textContent; runMatch(); } };
  $("#matchBtn").onclick = runMatch;
}
async function runMatch() {
  const text = $("#matchText").value.trim();
  $("#matchResult").innerHTML = '<div class="empty">Analyse en cours…</div>';
  const d = await api("match", { text });
  if (d.error) { $("#matchResult").innerHTML = `<div class="empty">${esc(d.error)}</div>`; return; }
  const person = (p) => `<div class="mini" data-person="${esc(p.id)}"><b>${esc(p.name)}</b> ${p.profile === "diaspora" ? profileBadge(p) : ""}
     <div class="sub">${esc(p.org_name || "")}${p.profile === "diaspora" && p.country ? " (" + esc(p.country) + ")" : ""} · ${fmt(p.n_theme)} productions liées</div></div>`;
  const col = (title, items, render) => `<div class="col"><h4>${title}</h4>${items.length ? items.map(render).join("") : '<p class="muted small">Personne d\'identifié : c\'est une lacune à combler.</p>'}</div>`;
  $("#matchResult").innerHTML = `<div class="card">
    <h3>Sous-thèmes détectés</h3><div>${d.subthemes.map(([t, s]) => `<span class="tag">${esc(state.meta.themes[t].label)} › ${esc(s)}</span>`).join("")}</div>
    <p class="muted small">Mots-clés utilisés pour affiner : ${d.words.map(esc).join(", ")}</p></div>
    <div class="team">
      ${col("Universités marocaines", d.team.universites, person)}
      ${col("Recherche publique", d.team.recherche_publique, person)}
      ${col("Entreprises marocaines", d.team.entreprises, (o) => `<div class="mini" data-org="${esc(o.id)}"><b>${esc(o.name)}</b>${demoBadge(o)}
         <div class="sub">${esc(o.city || "")}${o.sme ? " · PME" : ""} · ${fmt(o.n)} ${esc(o.kinds)}</div></div>`)}
      ${col("Diaspora mobilisable", d.team.diaspora, person)}
      ${col("Projets & brevets similaires", d.team.projets, (o) => `<div class="mini"><a href="${safeUrl(o.url || "#")}" target="_blank" rel="noopener">${esc(o.title)}</a>${demoBadge(o)}
         <div class="sub">${esc(o.year || "")} · ${esc(o.source)}</div></div>`)}
    </div>`;
  bindOpeners($("#matchResult"));
}

/* ------------------------------------------------------------ productions */
async function loadOutputs() {
  const size = state.outSize || 50, page = state.outPage || 0;
  const d = await api("outputs", { ...filt(), kind: state.kind, q: $("#outputQ").value.trim(), limit: size, offset: page * size });
  // liste « A · B · C » -> deux premiers noms + « +n »
  const short = (s) => { const l = (s || "").split(" · ").filter(Boolean);
    return l.length ? esc(l.slice(0, 2).join(" · ")) + (l.length > 2 ? `<span class="more">+${l.length - 2}</span>` : "") : '<span class="muted">—</span>'; };
  $("#outputTable").innerHTML = `<thead><tr><th>Type</th><th>Titre</th><th class="num">Année</th><th>Organisations marocaines</th>
      <th>Domaines</th><th class="num">Citations</th></tr></thead><tbody>
    ${d.results.map((o) => {
      const x = JSON.parse(o.extra || "{}");
      const subs = (o.subthemes || "").split("|").filter(Boolean);
      return `<tr><td class="otype"><span class="badge ${o.kind}">${KIND_LABEL[o.kind]}</span>${demoBadge(o)}</td>
        <td class="otitle">${o.url ? `<a href="${safeUrl(o.url)}" target="_blank" rel="noopener">${esc(o.title)}</a>` : esc(o.title)}
          <div class="m">${esc(o.source)}${x.programme ? ` · ${o.n_orgs} partenaires` : ""}</div></td>
        <td class="num oyear">${esc(o.year || "")}</td>
        <td class="oorgs">${short(o.orgs_ma || (o.kind === "brevet" ? x.applicant : ""))}</td>
        <td class="domains">${tags(subs.slice(0, 2))}${subs.length > 2 ? `<span class="more">+${subs.length - 2}</span>` : ""}</td>
        ${o.kind === "publication" && o.cited != null ? `<td class="num" data-label="citations">${fmt(o.cited)}</td>` : '<td class="num na">—</td>'}</tr>`;
    }).join("") || `<tr><td colspan="6" class="empty">Aucun résultat.</td></tr>`}</tbody>`;
  renderPager($("#outputPager"), d.total, page, size, (p, newSize) => {
    if (newSize) state.outSize = newSize;
    state.outPage = p; loadOutputs();
    $("#view-outputs").scrollIntoView({ block: "start" });
  });
}

/* ------------------------------------------------------------ fiches (tiroir) */
function bindOpeners(root) {
  root.querySelectorAll("[data-person]").forEach((el) => (el.onclick = (e) => { if (e.target.tagName !== "A") openPerson(el.dataset.person); }));
  root.querySelectorAll("[data-org]").forEach((el) => (el.onclick = (e) => { if (e.target.tagName !== "A") openOrg(el.dataset.org); }));
}
function openDrawer(html) { $("#drawerBody").innerHTML = html; $("#drawer").classList.add("open"); bindOpeners($("#drawerBody")); $("#drawer").scrollTop = 0; }
function closeDrawer() { $("#drawer").classList.remove("open"); }
const outputLi = (o) => `<li><span class="badge ${o.kind}">${KIND_LABEL[o.kind]}</span>${demoBadge(o)}
  ${o.url ? `<a href="${safeUrl(o.url)}" target="_blank" rel="noopener">${esc(o.title)}</a>` : esc(o.title)}
  <span class="muted small">(${esc(o.year || "")}${o.role ? ", " + esc(o.role) : ""})</span></li>`;

async function openPerson(id) {
  const d = await api("person/" + encodeURIComponent(id));
  if (d.error) return;
  const p = d.person;
  const ext = [p.orcid && `<a href="${safeUrl(p.orcid)}" target="_blank" rel="noopener">ORCID</a>`,
               p.id.startsWith("A") && `<a href="https://openalex.org/${esc(p.id)}" target="_blank" rel="noopener">Profil OpenAlex</a>`].filter(Boolean).join(" · ");
  openDrawer(`<h2>${esc(p.name)}</h2><div>${profileBadge(p)}</div>
    <p>${p.org_id ? `<span class="linklike" data-org="${esc(p.org_id)}">${esc(p.org_name)}</span>` : "Organisation inconnue"}${p.city ? " · " + esc(p.city) : ""}${p.org_country ? " · " + esc(p.org_country) : ""}</p>
    ${p.evidence ? `<div class="evidence"><b>Parcours :</b> ${esc(p.evidence.replace(/^Brevets : /, ""))}</div>` : ""}
    ${p.bio ? `<p class="muted">${esc(p.bio)}</p>` : ""}
    <p class="small">${ext} ${p.source ? `<span class="muted">· source : ${esc(p.source)}</span>` : ""}${p.profile === "diaspora" && p.source && p.source.startsWith("OpenAlex") && p.works_total
      ? ` · sur toute sa carrière : ${fmt(p.works_total)} travaux, ${fmt(p.cited_total)} citations` : ""}</p>
    <h4>Domaines de compétence</h4><div>${d.tags.map((t) => tagLink(t.subtheme, t.theme, ` (${t.n})`)).join("") || "—"}</div>
    <h4>Productions recensées (${d.outputs.length})</h4><ul>${d.outputs.slice(0, 25).map(outputLi).join("") || "<li class='muted'>Aucune production liée dans le corpus (profil issu de la trajectoire ou de l'auto-déclaration)</li>"}</ul>
    ${d.coauthors.length ? `<h4>Collaborateurs fréquents</h4><ul>${d.coauthors.map((c) => `<li><span class="linklike" data-person="${esc(c.id)}">${esc(c.name)}</span>
      <span class="badge ${esc(c.profile)}">${esc(PROFILE_LABEL[c.profile])}</span> <span class="muted small">${esc(c.org_name || "")} · ${c.n} en commun</span></li>`).join("")}</ul>` : ""}`);
}

async function openOrg(id) {
  const d = await api("org/" + encodeURIComponent(id));
  if (d.error) return;
  const o = d.org;
  openDrawer(`<h2>${esc(o.name)}</h2>
    <p><span class="badge kind" style="background:${SECTOR_COLORS[o.sector]}22;color:${SECTOR_COLORS[o.sector]}">${esc(o.sector)}</span>
      ${o.sme ? '<span class="badge kind">PME</span>' : ""} ${esc(o.city || "")} · ${esc(o.country || "")}</p>
    <p class="small muted">Sources : ${esc(o.sources)}${o.url ? ` · <a href="${safeUrl(o.url)}" target="_blank" rel="noopener">site web</a>` : ""}</p>
    <div class="kpis"><div class="kpi"><div class="v">${fmt(o.n_pubs)}</div><div class="l">Publications</div></div>
      <div class="kpi"><div class="v">${fmt(o.n_projects)}</div><div class="l">Projets</div></div>
      <div class="kpi"><div class="v">${fmt(o.n_patents)}</div><div class="l">Brevets</div></div>
      <div class="kpi"><div class="v">${fmt(o.n_people)}</div><div class="l">Personnes</div></div></div>
    <h4>Domaines</h4><div>${d.tags.map((t) => tagLink(t.subtheme, t.theme, ` (${t.n})`)).join("") || "—"}</div>
    ${d.people.length ? `<h4>Expert·es rattaché·es</h4><ul>${d.people.map((p) => `<li><span class="linklike" data-person="${esc(p.id)}">${esc(p.name)}</span>
      <span class="badge ${esc(p.profile)}">${esc(PROFILE_LABEL[p.profile])}</span> <span class="muted small">${fmt(p.n_outputs)} productions</span></li>`).join("")}</ul>` : ""}
    ${d.partners.length ? `<h4>Principaux partenaires</h4><ul>${d.partners.map((g) => `<li><span class="linklike" data-org="${esc(g.id)}">${esc(g.name)}</span>
      <span class="muted small">${esc(g.sector)} · ${esc(g.country || "")} · ${g.n} en commun</span></li>`).join("")}</ul>` : ""}
    <h4>Productions</h4><ul>${d.outputs.slice(0, 30).map(outputLi).join("")}</ul>`);
}

/* ------------------------------------------------------------ rejoindre */
function initJoin() {
  $("#joinThemes").innerHTML = Object.entries(state.meta.themes).map(([k, t]) => `<div class="thm">
    <b><label><input type="checkbox" name="themes" value="${k}"> ${esc(t.label)}</label></b>
    ${t.subthemes.filter((s) => !s.startsWith("Autre")).map((s) => `<label><input type="checkbox" name="subthemes" value="${esc(s)}" data-theme="${k}"> ${esc(s)}</label>`).join("")}</div>`).join("");
  $("#joinThemes").onchange = (e) => {   // cocher un sous-thème coche son thème
    if (e.target.name === "subthemes" && e.target.checked)
      $(`#joinThemes input[name=themes][value="${e.target.dataset.theme}"]`).checked = true;
  };
  $("#joinForm").querySelector("[name=profile]").onchange = (e) => {
    const c = $("#joinForm").querySelector("[name=country]");
    if (e.target.value === "maroc") c.value = "MA"; else if (c.value === "MA") c.value = "";
  };
  // Site statique : aucune écriture possible tant qu'un service d'inscription n'est pas mis en place
  $("#joinForm").onsubmit = (e) => {
    e.preventDefault();
    const msg = $("#joinMsg");
    msg.className = "err"; msg.textContent = "Les inscriptions ne sont pas encore ouvertes.";
  };
}

$("#kpis").innerHTML = '<div class="empty">Chargement des données…</div>';
init().catch((e) => {
  console.error(e);
  $("#kpis").innerHTML = '<div class="empty">Impossible de charger les données.</div>';
});
