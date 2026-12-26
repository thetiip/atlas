/* Atlas : requêtes exécutées dans le navigateur.
 *
 * La base SQLite (data/atlas.db.gz, produite par ingest/export_web.py) est chargée en mémoire
 * avec sql.js. Chaque fonction api_* renvoie le même JSON que l'ancienne API serveur.
 */
(function (root) {
  "use strict";

  function createApi(SQL, bytes, CFG) {
    const db = new SQL.Database(bytes);
    const COUNTRY = CFG.country, OTHER = CFG.other, THEMES = CFG.themes, SECTORS = CFG.sectors;
    const STOPWORDS = new Set(CFG.stopwords);
    const subthemesOf = (th) => Object.keys(THEMES[th].subthemes);
    const year = () => new Date().getFullYear();

    function rows(sql, params = []) {
      const st = db.prepare(sql);
      try {
        st.bind(params.map((v) => (v === undefined ? null : v)));
        const out = [];
        while (st.step()) out.push(st.getAsObject());
        return out;
      } finally { st.free(); }
    }
    const first = (sql, params) => rows(sql, params)[0] || null;
    const scalar = (sql, params) => { const r = first(sql, params); return r ? Object.values(r)[0] : null; };
    // SELECT clé, valeur -> { clé: valeur }
    function pairs(sql, params) {
      const st = db.prepare(sql);
      try {
        st.bind(params);
        const out = {};
        while (st.step()) { const [k, v] = st.get(); out[k] = v; }
        return out;
      } finally { st.free(); }
    }

    class BadParam extends Error {}
    function toInt(v, dflt) {
      if (v === undefined || v === null) return dflt;
      if (!/^\s*[-+]?\d+\s*$/.test(String(v))) throw new BadParam(String(v));
      return parseInt(v, 10);
    }
    const clamp = (v, lo, hi) => Math.max(lo, Math.min(v, hi));

    // Arrondi identique à round() de Python (au pair le plus proche en cas d'égalité exacte)
    function pyRound(x, d) {
      const exact = x.toFixed(100), dot = exact.indexOf(".");
      const rest = exact.slice(dot + 1 + d);
      if (/^50*$/.test(rest)) {
        const kept = exact.slice(0, dot + 1 + d);
        const last = Number(kept[kept.length - 1]);
        if (last % 2 === 0) return Number(kept);
      }
      return Number(x.toFixed(d));
    }

    /* Clause SQL : l'entité porte le thème / sous-thème demandé */
    function tagFilter(alias, theme, sub, entity = "output") {
      const cond = [`entity='${entity}'`], params = [];
      if (theme) { cond.push("theme=?"); params.push(theme); }
      if (sub) { cond.push("subtheme=?"); params.push(sub); }
      return [`${alias} IN (SELECT entity_id FROM tags WHERE ${cond.join(" AND ")})`, params];
    }

    /* Clause SQL : la personne (alias p) est rattachée au thème / sous-thème (table person_tags) */
    function ptFilter(theme, sub, subsAny) {
      if (subsAny && subsAny.length) {
        const conds = subsAny.map(() => "(theme=? AND subtheme=?)").join(" OR ");
        return [`p.id IN (SELECT person_id FROM person_tags WHERE ${conds})`, subsAny.flat()];
      }
      const cond = ["1"], params = [];
      if (theme) { cond.push("theme=?"); params.push(theme); }
      if (sub) { cond.push("subtheme=?"); params.push(sub); }
      return [`p.id IN (SELECT person_id FROM person_tags WHERE ${cond.join(" AND ")})`, params];
    }

    function api_meta() {
      const meta = pairs("SELECT key, value FROM meta", []);
      const themes = {};
      for (const [k, v] of Object.entries(THEMES)) themes[k] = { label: v.label, subthemes: [...Object.keys(v.subthemes), OTHER] };
      return {
        themes, sectors: SECTORS, country: COUNTRY,
        // Fond Esri gris clair : utilisable sans clé (les tuiles CARTO en exigent une)
        tiles: { url: "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}",
                 attribution: "Esri, HERE, Garmin, &copy; OpenStreetMap", maxZoom: 16 },
        sources: {
          openalex_date: meta.openalex_date ?? null,
          by_kind: rows("SELECT kind, source, is_demo, COUNT(*) n FROM outputs GROUP BY 1,2,3 ORDER BY n DESC"),
        },
      };
    }

    function api_stats(q) {
      const theme = q.theme ?? null, sub = q.subtheme ?? null;
      const [f, p] = tagFilter("o.id", theme, sub);
      const kinds = pairs(`SELECT kind, COUNT(*) FROM outputs o WHERE ${f} GROUP BY kind`, p);
      const [fpt, ppt] = ptFilter(theme, sub);
      const people = rows(`
        SELECT p.profile, COUNT(*) n FROM people p
        WHERE p.profile IN ('maroc','diaspora') AND ${fpt} GROUP BY p.profile`, ppt);
      const orgs = rows(`
        SELECT g.sector, COUNT(DISTINCT g.id) n FROM orgs g JOIN output_orgs oo ON oo.org_id=g.id
        JOIN outputs o ON o.id=oo.output_id WHERE g.country=? AND ${f} GROUP BY g.sector
        ORDER BY n DESC`, [COUNTRY, ...p]);
      const years = rows(`
        SELECT year, kind, COUNT(*) n FROM outputs o WHERE year IS NOT NULL AND ${f}
        GROUP BY year, kind ORDER BY year`, p);
      const top_orgs = rows(`
        SELECT g.id, g.name, g.sector, g.city, COUNT(DISTINCT o.id) n,
          SUM(o.kind='publication') pubs, SUM(o.kind='projet') projets, SUM(o.kind='brevet') brevets
        FROM orgs g JOIN output_orgs oo ON oo.org_id=g.id JOIN outputs o ON o.id=oo.output_id
        WHERE g.country=? AND ${f} GROUP BY g.id ORDER BY n DESC LIMIT 12`, [COUNTRY, ...p]);
      const subthemes = rows(`
        SELECT t.theme, t.subtheme, COUNT(DISTINCT t.entity_id) n FROM tags t
        WHERE t.entity='output' AND (? IS NULL OR t.theme=?) GROUP BY 1,2 ORDER BY 1, n DESC`, [theme, theme]);
      return { kinds, people: Object.fromEntries(people.map((r) => [r.profile, r.n])), orgs_by_sector: orgs,
               years, top_orgs, subthemes };
    }

    const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
    const SORT_KEYS = {
      score: (a, b) => b.score - a.score,
      name: (a, b) => cmp((a.name || "").toLowerCase(), (b.name || "").toLowerCase()),
      pubs: (a, b) => (b.n_pubs || 0) - (a.n_pubs || 0) || b.score - a.score,
      patents: (a, b) => (b.n_patents || 0) - (a.n_patents || 0) || b.score - a.score,
      projects: (a, b) => (b.n_projects || 0) - (a.n_projects || 0) || b.score - a.score,
      cited: (a, b) => (b.cited_theme || 0) - (a.cited_theme || 0) || b.score - a.score,
    };

    /* Recherche et classement des experts.
     * Score = productions thématiques (publications ×1, projets ×3, brevets ×2)
     *         + log(citations) + bonus récence + bonus pertinence textuelle. */
    function expertQuery(theme, sub, { profile = null, q = null, sector = null, subsAny = null, words = null,
                                       limit = 30, offset = 0, sort = "score" } = {}) {
      let fOut, pOut;
      if (subsAny) {  // liste de [thème, sous-thème] : utilisé par le matching de défis
        const conds = subsAny.map(() => "(t.theme=? AND t.subtheme=?)").join(" OR ");
        fOut = `o.id IN (SELECT entity_id FROM tags t WHERE t.entity='output' AND (${conds}))`;
        pOut = subsAny.flat();
      } else {
        [fOut, pOut] = tagFilter("o.id", theme, sub);
      }
      const [fPer, pPer] = ptFilter(theme, sub, subsAny);
      const where = [], params = [];
      if (profile && profile !== "tous") { where.push("p.profile=?"); params.push(profile); }
      else if (!profile) where.push("p.profile IN ('maroc','diaspora')");
      if (sector) { where.push("g.sector=?"); params.push(sector); }
      let textScore = "0";
      const textParams = [];
      if (q) {
        const like = `%${q}%`;
        where.push(`(p.name LIKE ? OR g.name LIKE ? OR p.bio LIKE ? OR EXISTS (
            SELECT 1 FROM output_people op2 JOIN outputs o2 ON o2.id=op2.output_id
            WHERE op2.person_id=p.id AND (o2.title LIKE ? OR o2.abstract LIKE ?)))`);
        params.push(like, like, like, like, like);
      }
      if (words && words.length) {
        const parts = [];
        for (const w of words.slice(0, 8)) {
          parts.push("(SELECT COUNT(*) FROM output_people op3 JOIN outputs o3 ON o3.id=op3.output_id " +
                     "WHERE op3.person_id=p.id AND (o3.title LIKE ? OR o3.abstract LIKE ?))");
          parts.push("(CASE WHEN p.bio LIKE ? THEN 2 ELSE 0 END)");
          textParams.push(`%${w}%`, `%${w}%`, `%${w}%`);
        }
        textScore = parts.join(" + ");
      }
      const sql = `
        WITH th AS (
          SELECT op.person_id pid, o.id oid, o.kind, o.cited, o.year
          FROM output_people op JOIN outputs o ON o.id=op.output_id WHERE ${fOut})
        SELECT p.id, p.name, p.orcid, p.profile, p.confidence, p.evidence, p.country, p.source,
          p.works_total, p.cited_total, g.id org_id, g.name org_name, g.sector, g.city,
          COUNT(th.oid) n_theme, SUM(th.kind='publication') n_pubs, SUM(th.kind='projet') n_projects,
          SUM(th.kind='brevet') n_patents, COALESCE(SUM(th.cited),0) cited_theme,
          MAX(th.year) last_year, (${textScore}) text_hits,
          COALESCE((SELECT GROUP_CONCAT(st, '|') FROM (
              SELECT t3.subtheme st, COUNT(*) c FROM output_people op4
              JOIN tags t3 ON t3.entity='output' AND t3.entity_id=op4.output_id
              WHERE op4.person_id=p.id AND t3.subtheme<>'${OTHER}' GROUP BY t3.subtheme ORDER BY c DESC)),
            (SELECT GROUP_CONCAT(subtheme, '|') FROM person_tags pt WHERE pt.person_id=p.id AND pt.subtheme<>'${OTHER}'),
            '${OTHER}') subthemes
        FROM people p LEFT JOIN th ON th.pid=p.id LEFT JOIN orgs g ON g.id=p.org_id
        WHERE ${fPer} ${where.map((w) => " AND " + w).join("")}
        GROUP BY p.id`;
      const res = rows(sql, [...pOut, ...textParams, ...pPer, ...params]);
      const y = year();
      for (const r of res) {
        let n = (r.n_pubs || 0) + 3 * (r.n_projects || 0) + 2 * (r.n_patents || 0);
        if (r.profile === "diaspora" && !r.n_theme) n = 1 + Math.log1p(r.works_total || 0);  // diaspora sans publication liée au Maroc
        const cited = r.cited_theme || r.cited_total || 0;
        const recency = Math.max(0, 3 - (y - (r.last_year || y - 3)) * 0.5);
        let score = n * 2 + Math.log1p(cited) + recency + 1.5 * (r.text_hits || 0);
        if (r.source === "Auto-déclaration") score += 4;  // profil déclaré : visibilité minimale garantie
        if (r.confidence === "moyenne") score *= 0.6;     // rattachement diaspora incertain : moins mis en avant
        r.score = pyRound(score, 2);
        r.subthemes = r.subthemes ? [...new Set(r.subthemes.split("|"))] : [];
      }
      res.sort(SORT_KEYS[sort] || SORT_KEYS.score);
      return [res.slice(offset, offset + limit), res.length];
    }

    function api_experts(q) {
      const limit = clamp(toInt(q.limit, 50), 1, 200);
      const offset = Math.max(0, toInt(q.offset, 0));
      const [results, total] = expertQuery(q.theme, q.subtheme, {
        profile: q.profile, q: q.q, sector: q.sector, limit, offset, sort: q.sort || "score" });
      return { total, offset, limit, results };
    }

    function api_person(q, pid) {
      const p = first(`SELECT p.*, g.name org_name, g.sector, g.city, g.country org_country
                       FROM people p LEFT JOIN orgs g ON g.id=p.org_id WHERE p.id=?`, [pid]);
      if (!p) return null;
      const outputs = rows(`
        SELECT o.id, o.kind, o.title, o.year, o.url, o.cited, o.source, o.is_demo,
          (SELECT GROUP_CONCAT(st, '|') FROM (SELECT DISTINCT t.subtheme st FROM tags t WHERE t.entity='output' AND t.entity_id=o.id)) subthemes
        FROM output_people op JOIN outputs o ON o.id=op.output_id WHERE op.person_id=?
        ORDER BY o.year DESC, o.cited DESC`, [pid]);
      const coauthors = rows(`
        SELECT p2.id, p2.name, p2.profile, g.name org_name, g.country, COUNT(*) n
        FROM output_people a JOIN output_people b ON a.output_id=b.output_id AND b.person_id<>a.person_id
        JOIN people p2 ON p2.id=b.person_id LEFT JOIN orgs g ON g.id=p2.org_id
        WHERE a.person_id=? GROUP BY p2.id ORDER BY n DESC LIMIT 12`, [pid]);
      const tags = rows(`
        SELECT theme, subtheme, COUNT(*) n FROM tags t WHERE (t.entity='person' AND t.entity_id=?)
        OR (t.entity='output' AND t.entity_id IN (SELECT output_id FROM output_people WHERE person_id=?))
        GROUP BY 1,2 ORDER BY n DESC`, [pid, pid]);
      return { person: p, outputs, coauthors, tags };
    }

    function api_org(q, oid) {
      const g = first("SELECT g.*, s.* FROM orgs g LEFT JOIN org_stats s ON s.org_id=g.id WHERE g.id=?", [oid]);
      if (!g) return null;
      const outputs = rows(`
        SELECT o.id, o.kind, o.title, o.year, o.url, o.cited, o.source, o.is_demo, oo.role
        FROM output_orgs oo JOIN outputs o ON o.id=oo.output_id WHERE oo.org_id=?
        ORDER BY o.kind DESC, o.year DESC LIMIT 60`, [oid]);
      const people = rows(`
        SELECT p.id, p.name, p.profile, s.n_outputs FROM people p
        LEFT JOIN person_stats s ON s.person_id=p.id WHERE p.org_id=?
        ORDER BY s.n_outputs DESC LIMIT 20`, [oid]);
      const partners = rows(`
        SELECT g2.id, g2.name, g2.sector, g2.country, COUNT(*) n FROM output_orgs a
        JOIN output_orgs b ON a.output_id=b.output_id AND b.org_id<>a.org_id
        JOIN orgs g2 ON g2.id=b.org_id WHERE a.org_id=? GROUP BY g2.id ORDER BY n DESC LIMIT 15`, [oid]);
      const tags = rows(`
        SELECT theme, subtheme, COUNT(*) n FROM tags t WHERE t.entity='output' AND t.entity_id IN
        (SELECT output_id FROM output_orgs WHERE org_id=?) GROUP BY 1,2 ORDER BY n DESC`, [oid]);
      return { org: g, outputs, people, partners, tags };
    }

    /* Organisations géolocalisées (Maroc) + lieux d'accueil de la diaspora */
    function api_map(q) {
      const [f, p] = tagFilter("o.id", q.theme, q.subtheme);
      const maroc = rows(`
        SELECT g.id, g.name, g.sector, g.city, g.lat, g.lng, g.sources, COUNT(DISTINCT o.id) n,
          SUM(o.kind='publication') pubs, SUM(o.kind='projet') projets, SUM(o.kind='brevet') brevets,
          MAX(o.is_demo) demo
        FROM orgs g JOIN output_orgs oo ON oo.org_id=g.id JOIN outputs o ON o.id=oo.output_id
        WHERE g.country=? AND g.lat IS NOT NULL AND ${f} GROUP BY g.id ORDER BY n DESC`, [COUNTRY, ...p]);
      const [fp, pp] = ptFilter(q.theme, q.subtheme);
      const diaspora = rows(`
        SELECT g.id, g.name, g.city, g.country, g.lat, g.lng, COUNT(*) n,
          GROUP_CONCAT(p.name, ' · ') names
        FROM people p JOIN orgs g ON g.id=p.org_id
        WHERE p.profile='diaspora' AND g.lat IS NOT NULL AND ${fp} GROUP BY g.id ORDER BY n DESC`, pp);
      return { maroc, diaspora };
    }

    function api_outputs(q) {
      const [f, p] = tagFilter("o.id", q.theme, q.subtheme);
      const where = [f], params = [...p];
      if (q.kind) { where.push("o.kind=?"); params.push(q.kind); }
      if (q.q) { where.push("(o.title LIKE ? OR o.abstract LIKE ?)"); params.push(`%${q.q}%`, `%${q.q}%`); }
      const limit = clamp(toInt(q.limit, 60), 1, 200);
      const offset = Math.max(0, toInt(q.offset, 0));
      const total = scalar(`SELECT COUNT(*) FROM outputs o WHERE ${where.join(" AND ")}`, params);
      const results = rows(`
        SELECT o.id, o.kind, o.title, o.year, o.url, o.cited, o.source, o.is_demo, o.extra,
          (SELECT GROUP_CONCAT(g.name, ' · ') FROM output_orgs oo JOIN orgs g ON g.id=oo.org_id
           WHERE oo.output_id=o.id AND g.country=?) orgs_ma,
          (SELECT COUNT(*) FROM output_orgs oo WHERE oo.output_id=o.id) n_orgs,
          (SELECT GROUP_CONCAT(st, '|') FROM (SELECT DISTINCT t.subtheme st FROM tags t WHERE t.entity='output' AND t.entity_id=o.id)) subthemes
        FROM outputs o WHERE ${where.join(" AND ")}
        ORDER BY o.year DESC, o.cited DESC LIMIT ? OFFSET ?`, [COUNTRY, ...params, limit, offset]);
      return { total, offset, limit, results };
    }

    /* Réseau de collaboration entre organisations (co-publications, co-projets, co-brevets) */
    function api_graph(q) {
      const [f, p] = tagFilter("o.id", q.theme, q.subtheme);
      const intl = q.intl === "1";
      const nmax = clamp(toInt(q.n, 70), 1, 300);
      const countryCond = intl ? "" : "AND g.country=?";
      const cp = intl ? [] : [COUNTRY];
      const nodes = rows(`
        SELECT g.id, g.name, g.sector, g.country, COUNT(DISTINCT o.id) n,
          SUM(o.kind='projet') projets, SUM(o.kind='brevet') brevets
        FROM orgs g JOIN output_orgs oo ON oo.org_id=g.id JOIN outputs o ON o.id=oo.output_id
        WHERE ${f} ${countryCond} GROUP BY g.id ORDER BY n DESC LIMIT ?`, [...p, ...cp, nmax]);
      const ids = nodes.map((n) => n.id);
      if (!ids.length) return { nodes: [], edges: [] };
      const marks = ids.map(() => "?").join(",");
      const edges = rows(`
        SELECT a.org_id source, b.org_id target, COUNT(DISTINCT o.id) w,
          SUM(o.kind<>'publication') non_pub
        FROM output_orgs a JOIN output_orgs b ON a.output_id=b.output_id AND a.org_id<b.org_id
        JOIN outputs o ON o.id=a.output_id
        WHERE a.org_id IN (${marks}) AND b.org_id IN (${marks}) AND ${f}
        GROUP BY 1,2 HAVING w >= ?`, [...ids, ...ids, ...p, toInt(q.minw, 1)]);
      return { nodes, edges };
    }

    /* Matrice sous-thèmes × types d'acteurs + signaux d'opportunité générés automatiquement.
     * La base ne change pas pendant la session : le résultat est calculé une seule fois. */
    let gapsCache = null;
    function api_gaps() {
      if (gapsCache) return gapsCache;
      const out = [];
      for (const th of Object.keys(THEMES)) {
        for (const sub of [...subthemesOf(th), OTHER]) {
          const [f, p] = tagFilter("o.id", th, sub);
          const kinds = pairs(`SELECT kind, COUNT(*) FROM outputs o WHERE ${f} AND o.is_demo=0 GROUP BY kind`, p);
          const sectors = pairs(`
            SELECT g.sector, COUNT(DISTINCT g.id) FROM orgs g JOIN output_orgs oo ON oo.org_id=g.id
            JOIN outputs o ON o.id=oo.output_id WHERE g.country=? AND ${f} AND o.is_demo=0
            GROUP BY g.sector`, [COUNTRY, ...p]);
          const [fp, pp] = ptFilter(th, sub);
          const prof = pairs(`SELECT p.profile, COUNT(*) FROM people p WHERE ${fp} GROUP BY p.profile`, pp);
          const dias = prof.diaspora || 0, experts = prof.maroc || 0;
          const recent = scalar(`SELECT COUNT(*) FROM outputs o WHERE ${f} AND o.kind='publication' AND o.year>=?`,
                                [...p, year() - 3]);
          const pubs = kinds.publication || 0;
          if (!pubs && !Object.keys(kinds).length) continue;
          const row = { theme: th, subtheme: sub, pubs, projets: kinds.projet || 0, brevets: kinds.brevet || 0,
                        experts_ma: experts, diaspora: dias, univ: sectors["Université & école"] || 0,
                        entreprises: sectors.Entreprise || 0,
                        public: (sectors["Recherche publique & État"] || 0) + (sectors["Santé"] || 0),
                        momentum: pubs ? pyRound(recent / pubs, 2) : 0 };
          const sig = [];
          if (pubs >= 30 && row.entreprises <= 1)
            sig.push(["transfert", `${pubs} publications mais ${row.entreprises} entreprise(s) marocaine(s) impliquée(s) : potentiel de transfert inexploité`]);
          if (pubs >= 50 && row.brevets === 0)
            sig.push(["transfert", `${pubs} publications mais aucun brevet : recherche non valorisée`]);
          if (row.brevets >= 10)
            sig.push(["dynamique", `${row.brevets} brevets : savoir-faire technologique à industrialiser`]);
          if (pubs >= 30 && row.projets === 0)
            sig.push(["financement", "Aucun projet collaboratif identifié malgré une base scientifique solide"]);
          if (dias >= 5 && dias >= experts * 0.1)
            sig.push(["diaspora", `${dias} expert·es de la diaspora mobilisables (mentorat, co-encadrement, missions)`]);
          if (pubs && pubs < 40)
            sig.push(["lacune", "Base scientifique encore faible : domaine à renforcer"]);
          if (row.momentum >= 0.6)
            sig.push(["dynamique", `Domaine en forte croissance (${Math.trunc(row.momentum * 100)} % des publications sur les 3 dernières années)`]);
          row.signals = sig;
          out.push(row);
        }
      }
      gapsCache = { rows: out, note: "Hors données de démonstration. Corpus OpenAlex plafonné à " +
                                     "800 publications par thème dans cette POC." };
      return gapsCache;
    }

    /* Page d'un sous-thème : indicateurs, signaux, experts, organisations, productions, thèmes connexes */
    function api_subtheme(q) {
      const theme = q.theme, sub = q.subtheme;
      if (!THEMES[theme] || ![...subthemesOf(theme), OTHER].includes(sub)) return { error: "Sous-thème inconnu" };
      const [f, p] = tagFilter("o.id", theme, sub);
      const kinds = pairs(`SELECT kind, COUNT(*) FROM outputs o WHERE ${f} GROUP BY kind`, p);
      const years = rows(`SELECT year, kind, COUNT(*) n FROM outputs o WHERE ${f} AND year >= 2008
                          GROUP BY year, kind ORDER BY year`, p);
      const [maroc, nMaroc] = expertQuery(theme, sub, { profile: "maroc", limit: 12 });
      const [diaspora, nDias] = expertQuery(theme, sub, { profile: "diaspora", limit: 8 });
      const orgs = rows(`
        SELECT g.id, g.name, g.sector, g.city, g.sme, COUNT(DISTINCT o.id) n,
          SUM(o.kind='publication') pubs, SUM(o.kind='projet') projets, SUM(o.kind='brevet') brevets
        FROM orgs g JOIN output_orgs oo ON oo.org_id=g.id JOIN outputs o ON o.id=oo.output_id
        WHERE g.country=? AND ${f} GROUP BY g.id ORDER BY n DESC LIMIT 80`, [COUNTRY, ...p]);
      const partners = rows(`
        SELECT g.id, g.name, g.sector, g.country, COUNT(DISTINCT o.id) n
        FROM orgs g JOIN output_orgs oo ON oo.org_id=g.id JOIN outputs o ON o.id=oo.output_id
        WHERE g.country IS NOT NULL AND g.country<>? AND ${f} GROUP BY g.id ORDER BY n DESC LIMIT 10`, [COUNTRY, ...p]);
      const outs = (where, order, limit) => rows(`
        SELECT o.id, o.kind, o.title, o.year, o.url, o.cited, o.source, o.extra,
          (SELECT GROUP_CONCAT(g.name, ' · ') FROM output_orgs oo JOIN orgs g ON g.id=oo.org_id
           WHERE oo.output_id=o.id AND g.country=?) orgs_ma
        FROM outputs o WHERE ${f} AND ${where} ORDER BY ${order} LIMIT ?`, [COUNTRY, ...p, limit]);
      const related = rows(`
        SELECT t2.theme, t2.subtheme, COUNT(*) n FROM tags t1
        JOIN tags t2 ON t2.entity='output' AND t2.entity_id=t1.entity_id
             AND NOT (t2.theme=t1.theme AND t2.subtheme=t1.subtheme)
        WHERE t1.entity='output' AND t1.theme=? AND t1.subtheme=? AND t2.subtheme<>?
        GROUP BY 1,2 ORDER BY n DESC LIMIT 6`, [theme, sub, OTHER]);
      const gap = api_gaps().rows.find((r) => r.theme === theme && r.subtheme === sub) || null;
      return {
        theme, theme_label: THEMES[theme].label, subtheme: sub,
        keywords: (THEMES[theme].subthemes[sub] || []).slice(0, 18),
        kinds, years, gap,
        experts: { maroc, n_maroc: nMaroc, diaspora, n_diaspora: nDias },
        orgs, partners,
        patents: outs("o.kind='brevet'", "o.year DESC", 60),
        projects: outs("o.kind='projet'", "o.year DESC", 40),
        pubs_top: outs("o.kind='publication'", "o.cited DESC", 12),
        pubs_recent: outs("o.kind='publication'", "o.year DESC, o.cited DESC", 12),
        related,
      };
    }

    function challengeWords(text) {
      const words = text.toLowerCase().match(/[a-zà-ÿ\-]{4,}/g) || [];
      return [...new Set(words)].filter((w) => !STOPWORDS.has(w));
    }

    /* Matching d'un défi d'innovation -> équipe pluridisciplinaire proposée */
    function api_match(q) {
      const text = (q.text || "").trim();
      if (text.length < 10) return { error: "Décrivez votre défi en une ou deux phrases." };
      const low = text.toLowerCase();
      const scores = [];
      for (const [t, cfg] of Object.entries(THEMES))
        for (const [s, kws] of Object.entries(cfg.subthemes)) scores.push([[t, s], kws.filter((k) => low.includes(k)).length]);
      const best = Math.max(...scores.map(([, sc]) => sc));
      // on garde les sous-thèmes dominants (au moins la moitié du meilleur score)
      const subs = best
        ? [...scores].sort((a, b) => b[1] - a[1]).filter(([, sc]) => sc && (sc === best || sc * 2 > best)).slice(0, 4).map(([p]) => p)
        : scores.map(([p]) => p);
      const words = challengeWords(text);
      const team = {};
      for (const [key, kw] of [["universites", { profile: "maroc", sector: "Université & école" }],
                               ["recherche_publique", { profile: "maroc", sector: "Recherche publique & État" }],
                               ["diaspora", { profile: "diaspora" }]])
        team[key] = expertQuery(null, null, { subsAny: subs, words, limit: 6, ...kw })[0];
      const conds = subs.map(() => "(t.theme=? AND t.subtheme=?)").join(" OR ");
      const flat = subs.flat();
      team.entreprises = rows(`
        SELECT g.id, g.name, g.city, g.sme, g.sources, COUNT(DISTINCT o.id) n,
          GROUP_CONCAT(DISTINCT o.kind) kinds, MAX(o.is_demo) demo
        FROM orgs g JOIN output_orgs oo ON oo.org_id=g.id JOIN outputs o ON o.id=oo.output_id
        WHERE g.sector='Entreprise' AND g.country=? AND o.id IN (SELECT entity_id FROM tags t
          WHERE t.entity='output' AND (${conds}))
        GROUP BY g.id ORDER BY demo ASC, n DESC LIMIT 6`, [COUNTRY, ...flat]);
      team.projets = rows(`
        SELECT o.id, o.title, o.year, o.url, o.source, o.is_demo FROM outputs o
        WHERE o.kind IN ('projet','brevet') AND o.id IN (SELECT entity_id FROM tags t
          WHERE t.entity='output' AND (${conds}))
        ORDER BY o.is_demo ASC, o.year DESC LIMIT 6`, flat);
      return { subthemes: subs, words, team };
    }

    const ROUTES = { meta: api_meta, stats: api_stats, experts: api_experts, map: api_map, outputs: api_outputs,
                     graph: api_graph, gaps: api_gaps, match: api_match, subtheme: api_subtheme };

    /* Résultat brut d'une route (null si la fiche demandée n'existe pas) */
    function call(path, params = {}) {
      const q = {};
      for (const [k, v] of Object.entries(params)) if (v !== "" && v != null) q[k] = String(v);
      const m = /^(person|org)\/(.+)$/.exec(path);
      if (m) return (m[1] === "person" ? api_person : api_org)(q, m[2]);
      if (!ROUTES[path]) throw new Error("route inconnue : " + path);
      return ROUTES[path](q);
    }

    /* Point d'entrée de l'interface : mêmes réponses d'erreur que l'ancienne API */
    function api(path, params) {
      try {
        const data = call(path, params);
        return data ?? { error: "introuvable" };
      } catch (e) {
        if (e instanceof BadParam) return { error: "paramètre invalide" };
        console.error(e);
        return { error: "erreur interne" };
      }
    }

    return { api, call };
  }

  /* Navigateur : charge sql.js, la configuration et la base compressée */
  async function load(base = "") {
    const fetchOk = async (url) => {
      const r = await fetch(base + url, { cache: "no-cache" });  // revalidé à chaque visite : données toujours à jour
      if (!r.ok) throw new Error(`${url} : HTTP ${r.status}`);
      return r;
    };
    const [SQL, cfg, raw] = await Promise.all([
      root.initSqlJs({ locateFile: (f) => base + "vendor/" + f }),
      fetchOk("data/config.json").then((r) => r.json()),
      fetchOk("data/atlas.db.gz").then((r) => r.arrayBuffer()),
    ]);
    let bytes = new Uint8Array(raw);
    // Un serveur peut avoir déjà décompressé le fichier (Content-Encoding) : on vérifie la signature gzip
    if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
      const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
      bytes = new Uint8Array(await new Response(stream).arrayBuffer());
    }
    return createApi(SQL, bytes, cfg);
  }

  if (typeof module !== "undefined" && module.exports) module.exports = { createApi };
  else root.AtlasData = { load };
})(typeof window !== "undefined" ? window : globalThis);
