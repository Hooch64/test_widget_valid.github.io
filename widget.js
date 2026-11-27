'use strict';
/* Widget Grist « Validation des demandes » — Demandes2 -> API POST -> Référentiel des téléservices */
const CFG = {
  title: 'Validation des demandes',
  subtitle: 'Vérifiez les demandes, puis intégrez-les au référentiel ou refusez-les avec un motif.',
  table: 'Demandes2',                    // ID de la table des demandes
  ref: 'Referentiel_des_teleservices',   // ID de la table du référentiel
  mode: 'plugin',                        // 'plugin' = grist.getTable().create (recommandé) | 'rest' = fetch POST sur l'API REST
  autoChoices: true,                     // ajoute les nouvelles valeurs aux listes de choix du référentiel
  autoId: true,                          // numérote la colonne ID du référentiel (max + 1) si elle est de type numérique
  states: {pending: "En attente d'approbation", done: 'Intégrée', fix: 'À corriger'}
};
// Colonnes de suivi de Demandes2, reconnues par leur nom (sans accents, espaces ni casse). Jamais copiées dans le référentiel.
const W = {
  etat: [/^(etat|statut)(de)?(la)?demande$/],
  motif: [/^motif(du|de)?(refus)?$/],
  notif: [/^notif/],
  ligne: [/^(ligne|id).*referentiel$/],
  auteur: [/^(auteur|demandeur)$/],
  email: [/^e?mail(du)?(demandeur|auteur)$/],
  date: [/^date(de)?(la)?(demande|creation)$/],
  dateDec: [/^date(de)?(la)?(decision|arbitrage)$/],
  arbitre: [/^(arbitre|valide|decide)e?par$/]
};
// Colonnes utilisées pour l'affichage de la liste (elles restent copiées dans le référentiel)
const D = {titreP: [/^titrepublic$/], titreT: [/^titretechnique$/], dg: [/^dgproprietaire$/], dir: [/^directionproprietaire$/]};
const ST = CFG.states;

const $ = s => document.querySelector(s);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const norm = s => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
const rows = t => { const ks = Object.keys(t); return (t.id || []).map((_, i) => Object.fromEntries(ks.map(c => [c, t[c][i]]))); };
const arr = v => Array.isArray(v) ? v.filter(x => x !== 'L') : (v === '' || v == null ? [] : [v]);
const fd = v => v ? new Date(v * 1000).toLocaleDateString('fr-FR') : '';
const fdt = v => v ? new Date(v * 1000).toLocaleString('fr-FR') : '';
const base = c => c.type.split(':')[0];
const isEmpty = (c, v) => v == null || v === '' || (/^Ref/.test(c.type) && !v) || (Array.isArray(v) && !arr(v).length);

let DC = [], RC = [], WC = {}, DS = {}, MAP = [], REFL = {}, ROW = new Map(), LIST = [], IDC = null;
let SORT = 'date', ASC = false, TAB = 'pending', SEL = new Set(), Q = '', MODAL = null, BUSY = false, TOAST = null, FATAL = null, TOK = null, TOKT = 0, TM = null;

function show(c, v) {
  const t = c.type;
  if (/^Ref(List)?:/.test(t)) { const m = REFL[t.split(':')[1]] || new Map(); return arr(v).map(x => m.get(x) ?? x).join(', '); }
  if (t === 'Date') return fd(v);
  if (t === 'DateTime') return fdt(v);
  if (t === 'Bool') return v ? 'Oui' : 'Non';
  return arr(v).join(', ');
}

async function load() {
  try {
    const [tt, tc] = await Promise.all([grist.docApi.fetchTable('_grist_Tables'), grist.docApi.fetchTable('_grist_Tables_column')]);
    const TB = rows(tt), CL = rows(tc), byId = new Map(CL.map(c => [c.id, c]));
    const dem = TB.find(t => t.tableId === CFG.table), rf = TB.find(t => t.tableId === CFG.ref);
    if (!dem || !rf) throw new Error(`Table « ${!dem ? CFG.table : CFG.ref} » introuvable. Tables disponibles : ${TB.map(t => t.tableId).filter(x => !x.startsWith('_')).join(', ')}.`);
    const cols = t => CL.filter(c => c.parentId === t.id && !/^gristHelper_|^manualSort$/.test(c.colId)).map(c => { let wo = {}; try { wo = JSON.parse(c.widgetOptions || '{}'); } catch (e) {} return {...c, wo}; });
    DC = cols(dem); RC = cols(rf);
    const find = (list, res) => list.find(c => res.some(re => re.test(norm(c.colId)) || re.test(norm(c.label))));
    WC = {}; Object.keys(W).forEach(k => { const c = find(DC, W[k]); if (c) WC[k] = c; });
    DS = {}; Object.keys(D).forEach(k => { const c = find(DC, D[k]); if (c) DS[k] = c; });
    if (!WC.etat) throw new Error(`Colonne d’état introuvable dans ${CFG.table} : créez une colonne « Etat_demande » (type Choix).`);
    const wf = new Set(Object.values(WC));
    MAP = DC.filter(c => !c.isFormula && !wf.has(c)).map(d => ({d, r: RC.find(x => !x.isFormula && (norm(x.colId) === norm(d.colId) || norm(x.label) === norm(d.label)) && base(x) === base(d))})).filter(m => m.r);
    IDC = CFG.autoId ? RC.find(c => norm(c.colId) === 'id' && !c.isFormula && ['Int', 'Numeric'].includes(c.type) && !MAP.some(m => m.r === c)) : null;
    const need = new Set(DC.filter(c => /^Ref(List)?:/.test(c.type)).map(c => c.type.split(':')[1]));
    await Promise.all([...need].map(async n => {
      const t = await grist.docApi.fetchTable(n), vc = DC.find(c => c.type.endsWith(':' + n) && c.visibleCol);
      const lc = (byId.get(vc && vc.visibleCol) || {}).colId || Object.keys(t).find(x => !['id', 'manualSort'].includes(x) && !x.startsWith('gristHelper_'));
      REFL[n] = new Map(t.id.map((id, i) => [id, String((t[lc] || [])[i] ?? '')]));
    }));
    const t = await grist.docApi.fetchTable(CFG.table);
    const lab = (r, c) => c ? show(c, r[c.colId]) : '';
    ROW = new Map();
    LIST = rows(t).map(r => {
      const s = r[WC.etat.colId];
      r._st = s === ST.done || s === ST.fix ? s : ST.pending;
      r._t = lab(r, DS.titreP) || lab(r, DS.titreT) || 'Demande n°' + r.id;
      r._sub = [lab(r, DS.dg), lab(r, DS.dir)].filter(Boolean).join(' / ');
      r._by = lab(r, WC.auteur); r._dt = lab(r, WC.date); r._dd = WC.date && typeof r[WC.date.colId] === 'number' ? fd(r[WC.date.colId]) : r._dt; r._mo = lab(r, WC.motif);
      r._nv = newVals(r);
      r._h = [r._t, r._sub, r._by, r._st, ...MAP.map(m => show(m.d, r[m.d.colId]))].join(' ').toLowerCase();
      ROW.set(r.id, r); return r;
    });
    FATAL = null;
  } catch (e) { FATAL = e.message || String(e); }
  render();
}

function newVals(r) {
  const out = [];
  MAP.forEach(m => {
    if (!/^Choice/.test(m.r.type) || !/^Choice/.test(m.d.type) || !Array.isArray(m.r.wo.choices)) return;
    arr(r[m.d.colId]).forEach(x => { if (x !== '' && !m.r.wo.choices.includes(x)) out.push({m, v: x}); });
  });
  return out;
}

const SORTS = [['date', 'Date de la demande'], ['by', 'Demandeur'], ['st', 'État'], ['titre', 'Titre'], ['sub', 'Direction'], ['nv', 'Nouvelles valeurs']];
const defAsc = k => !['date', 'nv'].includes(k);   // date et nouvelles valeurs : décroissant par défaut
const dv = r => WC.date ? Number(r[WC.date.colId]) || 0 : 0;
function cmp(a, b) {
  const L = (x, y) => (x || '').localeCompare(y || '', 'fr', {numeric: true});
  const x = SORT === 'date' ? dv(a) - dv(b) : SORT === 'by' ? L(a._by, b._by) : SORT === 'st' ? [ST.pending, ST.fix, ST.done].indexOf(a._st) - [ST.pending, ST.fix, ST.done].indexOf(b._st)
    : SORT === 'titre' ? L(a._t, b._t) : SORT === 'sub' ? L(a._sub, b._sub) : a._nv.length - b._nv.length;
  return (x || a.id - b.id) * (ASC ? 1 : -1);
}
const visible = () => LIST.filter(r => (TAB === 'all' || r._st === ST[TAB]) && (!Q || r._h.includes(Q.toLowerCase()))).sort(cmp);
const cls = s => s === ST.done ? 'ok' : s === ST.fix ? 'fx' : 'pd';
const pl = (n, w) => `${n} ${w}${n > 1 ? 's' : ''}`;

function render() {
  $('#ttl').textContent = CFG.title; $('#sub').textContent = CFG.subtitle;
  const cnt = k => LIST.filter(r => r._st === ST[k]).length;
  $('#tabs').innerHTML = [['pending', 'En attente'], ['fix', 'À corriger'], ['done', 'Intégrées'], ['all', 'Toutes']].map(([k, l]) =>
    `<button class="tab${TAB === k ? ' on' : ''}" data-a="tab" data-v="${k}">${l}<b>${k === 'all' ? LIST.length : cnt(k)}</b></button>`).join('');
  $('#so').innerHTML = SORTS.map(([k, l]) => `<option value="${k}"${k === SORT ? ' selected' : ''}>Trier par : ${l}</option>`).join('');
  $('#dir').textContent = ASC ? '↑' : '↓'; $('#dir').title = ASC ? 'Ordre croissant' : 'Ordre décroissant';
  const vis = visible();
  $('#all').checked = vis.length > 0 && vis.every(r => SEL.has(r.id));
  const rs = [...SEL].map(id => ROW.get(id)).filter(Boolean), ok = rs.filter(r => r._st !== ST.done), fx = rs.filter(r => r._st === ST.fix);
  $('#bulk').innerHTML = rs.length ? `<span>${pl(rs.length, 'sélectionnée')}</span>
    <button class="btn" data-a="ask" data-k="valid" data-v="bulk"${ok.length ? '' : ' disabled'}>Valider (${ok.length})</button>
    <button class="btn ko" data-a="ask" data-k="refuse" data-v="bulk"${ok.length ? '' : ' disabled'}>Refuser (${ok.length})</button>
    ${fx.length ? `<button class="gh" data-a="back" data-v="bulk">Repasser en attente (${fx.length})</button>` : ''}
    <button class="gh" data-a="clear">Désélectionner</button>` : '';
  $('#toast').innerHTML = FATAL ? `<div class="bn err"><div><b>Impossible de charger les données.</b><br>${esc(FATAL)}</div></div>` : !TOAST ? '' :
    `<div class="bn ${TOAST.errs.length ? 'err' : 'good'}"><div><b>${pl(TOAST.ok, 'demande')} ${TOAST.verb}.</b>${TOAST.errs.length ? ` ${TOAST.errs.length} en échec :<ul>${TOAST.errs.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}</div><button class="gh" data-a="dismiss">Fermer</button></div>`;
  $('#ls').innerHTML = vis.map(r => `<article class="rw${SEL.has(r.id) ? ' on' : ''}" data-a="open" data-v="${r.id}">
    <input type="checkbox" data-a="sel" data-v="${r.id}"${SEL.has(r.id) ? ' checked' : ''} aria-label="Sélectionner">
    <div class="rb"><div class="rt"><span class="st ${cls(r._st)}">${esc(r._st)}</span><h3>${esc(r._t)}</h3></div>
    <p class="mu">${esc(r._sub)}</p><p class="mu">${r._by || r._dd ? 'Demandé' + (r._by ? ' par ' + esc(r._by) : '') + (r._dd ? ' le ' + esc(r._dd) : '') : ''}</p></div>
    <div class="rr">${r._nv.length ? `<span class="nw">${pl(r._nv.length, 'nouvelle')} valeur${r._nv.length > 1 ? 's' : ''}</span>` : ''}</div></article>`).join('')
    || '<div class="empty">Aucune demande dans cette vue.</div>';
  renderModal();
}

function renderModal() {
  const m = $('#md');
  if (!MODAL) { m.hidden = true; m.innerHTML = ''; return; }
  m.hidden = false;
  if (MODAL.t === 'detail') { const r = ROW.get(MODAL.ids[0]); if (!r) { MODAL = null; return renderModal(); } m.innerHTML = detail(r); }
  else m.innerHTML = dialog();
}

function detail(r) {
  const fields = MAP.map(m => [m, r[m.d.colId]]).filter(([m, v]) => !isEmpty(m.d, v)).map(([m, v]) => {
    const s = show(m.d, v), isNew = r._nv.some(n => n.m === m);
    const long = s.length > 60 || /\n/.test(s) || /description|commentaire|remarque|note|motif/i.test(m.d.label);  // texte long : pleine largeur
    return `<div class="mf${long ? ' w' : ''}"><dt>${esc(m.d.label)}</dt><dd>${esc(s)}${isNew ? '<i class="nwt">nouveau</i>' : ''}</dd></div>`;
  }).join('');
  const act = r._st === ST.done ? `<span class="mu">Intégrée au référentiel${WC.ligne && r[WC.ligne.colId] ? ' (ligne n°' + esc(r[WC.ligne.colId]) + ')' : ''}.</span>` :
    `${r._st === ST.fix ? `<button class="gh" data-a="back" data-v="${r.id}">Repasser en attente</button>` : `<button class="btn ko" data-a="ask" data-k="refuse" data-v="${r.id}">Refuser</button>`}
     <button class="btn" data-a="ask" data-k="valid" data-v="${r.id}">Valider et intégrer</button>`;
  return `<div class="mp" role="dialog" aria-modal="true"><div class="mh"><div><span class="st ${cls(r._st)}">${esc(r._st)}</span><h2>${esc(r._t)}</h2>
    <p class="mu">${r._by ? 'Demandé par ' + esc(r._by) : ''}${r._dt ? ' le ' + esc(r._dt) : ''}</p></div><button class="ib" data-a="close" aria-label="Fermer">✕</button></div>
    <div class="mb">${r._st === ST.fix && r._mo ? `<div class="bn err"><div><b>Motif du refus :</b> ${esc(r._mo)}</div></div>` : ''}
    ${r._nv.length ? `<div class="bn"><div><b>Nouvelles valeurs :</b> ${esc(r._nv.map(n => n.v).join(', '))}${CFG.autoChoices ? '. Elles seront ajoutées aux listes du référentiel à la validation.' : '.'}</div></div>` : ''}
    <dl class="mg">${fields}</dl><div class="ma">${act}</div></div></div>`;
}

function dialog() {
  const k = MODAL.k, rs = MODAL.ids.map(id => ROW.get(id)).filter(r => r && r._st !== ST.done), nv = rs.reduce((a, r) => a + r._nv.length, 0);
  return `<div class="mp sm" role="dialog" aria-modal="true"><div class="mh"><h2>${k === 'valid' ? 'Intégrer au référentiel' : 'Refuser'}</h2><button class="ib" data-a="close" aria-label="Fermer">✕</button></div>
    <div class="mb"><p style="margin:0">${pl(rs.length, 'demande')} :</p><ul style="margin:0;padding-left:18px">${rs.slice(0, 8).map(r => `<li>${esc(r._t)}</li>`).join('')}${rs.length > 8 ? `<li>… et ${rs.length - 8} autres</li>` : ''}</ul>
    ${k === 'valid' ? (nv && CFG.autoChoices ? `<div class="bn"><div>${pl(nv, 'nouvelle')} valeur${nv > 1 ? 's' : ''} sera${nv > 1 ? 'ont' : ''} ajoutée${nv > 1 ? 's' : ''} aux listes de choix du référentiel.</div></div>` : '')
      : '<label>Motif du refus (transmis au demandeur)<textarea id="mot" rows="4"></textarea></label>'}
    <p class="er" id="derr"></p><div class="ma"><button class="gh" data-a="close">Annuler</button><button class="btn${k === 'valid' ? '' : ' ko'}" data-a="go">Confirmer</button></div></div></div>`;
}

async function token() {
  if (!TOK || Date.now() > TOKT) { TOK = await grist.docApi.getAccessToken({readOnly: false}); TOKT = Date.now() + (TOK.ttlMsecs || 60000) - 5000; }
  return TOK;
}
async function post(fields) {  // crée la ligne dans le référentiel
  if (CFG.mode === 'rest') {   // API REST Grist : POST /tables/{table}/records (jeton temporaire, soumis au CORS du serveur)
    const t = await token();
    let res;
    try {
      res = await fetch(`${t.baseUrl}/tables/${encodeURIComponent(CFG.ref)}/records?noparse=true&auth=${encodeURIComponent(t.token)}`,
        {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({records: [{fields}]})});
    } catch (e) { throw new Error('Requête réseau bloquée par le navigateur (CORS ou adresse de l’API inaccessible). Vérifiez le référentiel : la ligne a pu être créée malgré l’erreur. Utilisez CFG.mode = "plugin".'); }
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(j.error || 'HTTP ' + res.status);
    return j.records[0].id;
  }
  const r = await grist.getTable(CFG.ref).create({fields});   // même action d'ajout, via l'API du widget (pas de CORS)
  return (Array.isArray(r) ? r[0] : r).id;
}
async function addChoices(r) {
  const by = new Map();
  r._nv.forEach(({m, v}) => { if (!m.r.wo.choices.includes(v)) { if (!by.has(m.r)) by.set(m.r, []); if (!by.get(m.r).includes(v)) by.get(m.r).push(v); } });
  for (const [rc, vals] of by) {
    const wo = {...rc.wo, choices: [...rc.wo.choices, ...vals]};
    await grist.docApi.applyUserActions([['UpdateRecord', '_grist_Tables_column', rc.id, {widgetOptions: JSON.stringify(wo)}]]);
    rc.wo = wo;
  }
}
async function decide(r, p) {
  const T = grist.getTable(CFG.table), f = {[WC.etat.colId]: p.etat};
  if ('motif' in p && WC.motif) f[WC.motif.colId] = p.motif;
  if (p.ligne && WC.ligne) f[WC.ligne.colId] = p.ligne;
  if (WC.notif) {
    const n = WC.notif.colId;
    if ('notif' in p) f[n] = p.notif;
    else { if (r[n]) await T.update([{id: r.id, fields: {[n]: false}}]); f[n] = true; }  // repasse par « faux » pour redéclencher le webhook
  }
  await T.update([{id: r.id, fields: f}]);
}

async function run(kind, ids, motif) {
  BUSY = true; $('#busy').hidden = false;
  const res = {ok: 0, errs: [], verb: kind === 'valid' ? 'intégrée(s) au référentiel' : kind === 'refuse' ? 'refusée(s)' : 'remise(s) en attente'};
  let maxId = 0;
  try {
    if (kind === 'valid' && IDC) { const t = await grist.docApi.fetchTable(CFG.ref); maxId = Math.max(0, ...(t[IDC.colId] || []).map(Number).filter(Number.isFinite)); }
    for (const [i, id] of ids.entries()) {
      const r = ROW.get(id); $('#bt').textContent = `Traitement en cours… ${i + 1} / ${ids.length}`;
      try {
        if (kind === 'valid') {
          const fields = {};
          MAP.forEach(m => { const v = r[m.d.colId]; if (!isEmpty(m.d, v)) fields[m.r.colId] = v; });
          if (IDC) fields[IDC.colId] = maxId + 1;
          if (CFG.autoChoices) await addChoices(r);
          const rid = await post(fields);
          if (IDC) maxId++;
          await decide(r, {etat: ST.done, ligne: rid, motif: ''});
        } else if (kind === 'refuse') await decide(r, {etat: ST.fix, motif});
        else await decide(r, {etat: ST.pending, notif: false});
        res.ok++;
      } catch (e) { res.errs.push(`${r._t} : ${e.message || e}`); }
    }
  } catch (e) { res.errs.push(e.message || String(e)); }
  ids.forEach(id => SEL.delete(id)); TOAST = res; BUSY = false; $('#busy').hidden = true;
  await load();
}

document.addEventListener('click', e => {
  const t = e.target.closest('[data-a]'); if (!t || BUSY) return;
  const a = t.dataset.a, v = t.dataset.v, k = t.dataset.k;
  const ids = () => v === 'bulk' ? [...SEL] : [+v];
  if (a === 'close') { if (e.target !== t && !e.target.closest('button')) return; MODAL = null; }
  else if (a === 'tab') { TAB = v; SEL.clear(); }
  else if (a === 'sel') { SEL.has(+v) ? SEL.delete(+v) : SEL.add(+v); }
  else if (a === 'all') { const vis = visible(), all = vis.every(r => SEL.has(r.id)); vis.forEach(r => all ? SEL.delete(r.id) : SEL.add(r.id)); }
  else if (a === 'clear') SEL.clear();
  else if (a === 'dir') ASC = !ASC;
  else if (a === 'dismiss') TOAST = null;
  else if (a === 'open') MODAL = {t: 'detail', ids: [+v]};
  else if (a === 'ask') MODAL = {t: 'dialog', k, ids: ids()};
  else if (a === 'back') { MODAL = null; render(); run('back', ids().filter(id => ROW.get(id) && ROW.get(id)._st === ST.fix)); return; }
  else if (a === 'go') {
    const todo = MODAL.ids.filter(id => ROW.get(id) && ROW.get(id)._st !== ST.done); let motif = '';
    if (MODAL.k === 'refuse') { motif = $('#mot').value.trim(); if (motif.length < 5) { $('#derr').textContent = 'Merci de saisir un motif (5 caractères minimum).'; return; } }
    const kind = MODAL.k; MODAL = null; render(); run(kind, todo, motif); return;
  }
  render();
});
document.addEventListener('keydown', e => { if (e.key === 'Escape' && MODAL && !BUSY) { MODAL = null; render(); } });
$('#so').addEventListener('change', e => { SORT = e.target.value; ASC = defAsc(SORT); render(); });
$('#q').addEventListener('input', e => { Q = e.target.value; SEL.clear(); render(); });

grist.ready({requiredAccess: 'full'});
grist.onRecords(() => { clearTimeout(TM); TM = setTimeout(() => { if (!BUSY) load(); }, 400); });
