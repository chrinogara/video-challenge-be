// vcbe-sync-assignments — Video Challenge BE
// Ogni giorno: login su volleyadmin2.be, passa al profilo Scheidsrechter, legge "Alle Aanduidingen"
// della speelweek corrente e della successiva, estrae le designazioni VIDEO e le salva in vcbe_assignments.
// 24/12/2026: la lista non sta nell'HTML della pagina ma si carica con POST /ajax/<module>/
// {action:getView,...} che risponde JSON {success,response:"<html>"} (vedi js/scr.js, funzione getView).
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'POST,OPTIONS' };
const SB_URL = Deno.env.get('SUPABASE_URL')!;
const SB_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || Deno.env.get('SUPABASE_SECRET_KEYS') || '';
const VA_USER = Deno.env.get('VA_USERNAME') || '';
const VA_PASS = Deno.env.get('VA_PASSWORD') || '';
const VA_PROFILE_REF = Deno.env.get('VA_PROFILE_REF') || '193';
const NOTIFY_TO = Deno.env.get('VCBE_SYNC_NOTIFY') || 'cnogara25@gmail.com';
const HOOK_URL = (Deno.env.get('DRIVE_HOOK_URL') || 'https://script.google.com/macros/s/AKfycbxryPucgKXeouHxHC69RIYCFR13QESGwU5OD8kpg8iIP3eVMLPmoQtCTR7UPhRNkxgu/exec').trim();
const HOOK_SECRET = (Deno.env.get('DRIVE_HOOK_SECRET') || '').trim();
const BASE = 'https://www.volleyadmin2.be';
const MODULE = 'ref_assignments';
const LIST = BASE + '/' + MODULE + '/list/';
const AJAX = BASE + '/ajax/' + MODULE + '/';
const UA = 'Mozilla/5.0 (VideoChallengeBE sync)';

const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });

// ---------- cookie jar ----------
class Jar {
  c = new Map<string, string>();
  take(res: Response) {
    const list: string[] = (res.headers as any).getSetCookie?.() ?? [];
    for (const sc of list) {
      const [kv] = sc.split(';');
      const i = kv.indexOf('=');
      if (i > 0) this.c.set(kv.slice(0, i).trim(), kv.slice(i + 1).trim());
    }
  }
  header() { return [...this.c].map(([k, v]) => `${k}=${v}`).join('; '); }
}

async function req(jar: Jar, url: string, init: RequestInit = {}): Promise<{ res: Response; text: string; url: string }> {
  let cur = url, opts: RequestInit = init;
  for (let i = 0; i < 6; i++) {
    const res = await fetch(cur, { ...opts, redirect: 'manual', headers: { 'User-Agent': UA, Referer: BASE + '/', Cookie: jar.header(), ...(opts.headers || {}) } });
    jar.take(res);
    const loc = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && loc) {
      await res.body?.cancel();
      cur = new URL(loc, cur).toString();
      opts = { method: 'GET' };
      continue;
    }
    const buf = new Uint8Array(await res.arrayBuffer());
    let text = new TextDecoder('utf-8').decode(buf);
    if (text.includes('\ufffd')) text = new TextDecoder('windows-1252').decode(buf);
    return { res, text, url: cur };
  }
  throw new Error('too many redirects');
}

const ajaxH = (sid: string): Record<string, string> => sid ? { sessionidentifier: sid, 'x-sessionidentifier': sid, 'X-Requested-With': 'XMLHttpRequest' } : {};
const form = (o: Record<string, string>) => new URLSearchParams(o).toString();
const FORM_H = { 'Content-Type': 'application/x-www-form-urlencoded' };

// La vista "list" arriva da /ajax/<module>/ come JSON {success:'1', response:'<html>'}
async function getView(jar: Jar, sid: string, extra: Record<string, string> = {}) {
  const r = await req(jar, AJAX, {
    method: 'POST', headers: { ...FORM_H, ...ajaxH(sid) },
    body: form({ action: 'getView', module: MODULE, view: 'list', viewAction: 'list', id: '', replaceContent: '1', ...extra }),
  });
  let html = r.text;
  try { const j = JSON.parse(r.text); if (j && typeof j.response === 'string') html = j.response; } catch { /* la risposta non era JSON */ }
  return { status: r.res.status, raw: r.text, html };
}

// ---------- parsing ----------
const decode = (s: string) => s
  .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&#039;|&#39;/g, "'").replace(/&quot;/g, '"')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n));
const strip = (s: string) => decode(s.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();

export function parseWeeks(html: string) {
  const sel = html.match(/<select[^>]*playweek[^>]*>([\s\S]*?)<\/select>/i);
  if (!sel) return [];
  const out: { id: number; start: string; end: string }[] = [];
  const re = /<option[^>]*value="(\d+)"[^>]*>\s*[a-z]{2}\s+(\d{2})\/(\d{2})\/(\d{4})\s*-\s*[a-z]{2}\s+(\d{2})\/(\d{2})\/(\d{4})/gi;
  let m;
  while ((m = re.exec(sel[1]))) out.push({ id: +m[1], start: `${m[4]}-${m[3]}-${m[2]}`, end: `${m[7]}-${m[6]}-${m[5]}` });
  return out;
}

const LEAGUES: Record<string, string> = { LIGH: 'Liga Heren', LIGD: 'Liga Dames', NAT1H: 'Nationale 1 Heren', NAT1D: 'Nationale 1 Dames', BCH: 'Belgian Cup Heren', BCD: 'Belgian Cup Dames' };

export function parseAssignments(html: string) {
  const rows: any[] = [];
  // VolleyAdmin non chiude <tr> né l'ultimo <td>: si divide sull'apertura e si legge fino al tag dopo.
  const trs = html.split(/<tr\b/i).slice(1);
  for (const tr of trs) {
    const tds = [...tr.matchAll(/<td[^>]*>([\s\S]*?)(?=<\/td>|<td\b|<\/tbody>|<\/table>|$)/gi)].map(m => m[1]);
    if (tds.length < 6) continue;
    const code = strip(tds[1]);
    const dm = strip(tds[2]).match(/(\d{2})\/(\d{2})\/(\d{4})/);
    if (!code || !dm) continue;
    const roles: Record<string, string> = {};
    for (const part of tds[5].split(/<br\s*\/?>/i)) {
      const m = part.match(/<strong>\s*([^<]+?)\s*<\/strong>\s*:?\s*([\s\S]*)/i);
      if (m) roles[strip(m[1]).toUpperCase()] = strip(m[2]).replace(/^:\s*/, '');
    }
    const video = roles['VIDEO'];
    if (!video) continue;
    const teamsHtml = tds[4];
    const venue = strip((teamsHtml.match(/<small>([\s\S]*?)<\/small>/i) || [, ''])[1]);
    const teamsRaw = strip(teamsHtml.replace(/<small>[\s\S]*?<\/small>/i, ''));
    let home = teamsRaw, away = '';
    const tm = teamsRaw.match(/^(\S+)\s+(.+?)\s+-\s+([A-Z]+-[A-Z]*\d+)\s+(.+)$/);
    if (tm) { home = tm[2]; away = tm[4]; }
    const prefix = code.split('-')[0];
    rows.push({
      match_code: code,
      league: LEAGUES[prefix] || prefix,
      match_date: `${dm[3]}-${dm[2]}-${dm[1]}`,
      match_time: strip(tds[3]),
      home_team: home, away_team: away, teams_raw: teamsRaw, venue,
      sr1: roles['SR1'] || null, sr2: roles['SR2'] || null,
      video_referee: video,
    });
  }
  return rows;
}

// ---------- name matching ----------
const norm = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z ]/g, ' ').split(/\s+/).filter(Boolean).sort();
const lev = (a: string, b: string) => {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++)
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
};
export function matchReferee(name: string, refs: { id: string; name: string }[]) {
  const t = norm(name);
  let best: any = null, bestScore = 99;
  for (const r of refs) {
    const u = norm(r.name);
    if (u.length !== t.length) continue;
    let score = 0, ok = true; const used = new Set<number>();
    for (const a of t) {
      let bi = -1, bd = 99;
      u.forEach((b, i) => { if (!used.has(i)) { const dd = lev(a, b); if (dd < bd) { bd = dd; bi = i; } } });
      if (bi < 0 || bd > 1) { ok = false; break; }
      used.add(bi); score += bd;
    }
    if (ok && score < bestScore) { best = r; bestScore = score; }
  }
  return best;
}

// ---------- helpers ----------
const todayBrussels = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Brussels' }).format(new Date());
const addDays = (iso: string, n: number) => { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const esc = (s: string) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
async function mail(subject: string, html: string): Promise<string> {
  if (!HOOK_SECRET) return 'skipped (DRIVE_HOOK_SECRET not set)';
  try {
    const res = await fetch(HOOK_URL, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, redirect: 'follow', body: JSON.stringify({ action: 'send', secret: HOOK_SECRET, to: NOTIFY_TO, subject, html }) });
    const t = await res.text(); let j: any = null; try { j = JSON.parse(t); } catch { /* */ }
    return j?.ok ? 'sent' : 'failed: ' + (j?.error || res.status);
  } catch (e) { return 'failed: ' + String((e as Error).message || e); }
}

Deno.serve(async (r) => {
  if (r.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  let body: any = {};
  try { body = await r.json(); } catch { /* */ }
  const sb = createClient(SB_URL, SB_KEY);

  const { data: cfg } = await sb.from('vcbe_admin_config').select('value').eq('key', 'admin_password').maybeSingle();
  const adminPw = (cfg?.value || '').trim();
  if (!adminPw || (body.password || '').trim() !== adminPw) return json({ error: 'unauthorized' }, 401);

  const log = async (o: any) => { await sb.from('vcbe_sync_log').insert(o); };
  const today = body.date || todayBrussels();
  const dbg: any = body.debug ? {} : null;

  // errore: email all'admin solo se la settimana corrente/successiva non ha designazioni caricate
  const fail = async (msg: string) => {
    await log({ status: 'error', message: msg });
    let mailed = 'skipped';
    if (!body.dry_run && !body.debug && body.notify !== false) {
      const { count } = await sb.from('vcbe_assignments').select('match_code', { count: 'exact', head: true }).gte('match_date', today).lte('match_date', addDays(today, 7));
      if (!count) mailed = await mail('[VideoReferees] Designations NOT loaded automatically',
        `<div style="font-family:Arial,sans-serif"><p>The automatic loading of the VIDEO designations from VolleyAdmin failed and no designations are loaded for the next 7 days.</p><p style="color:#991B1B">${esc(msg)}</p><p>Without designations the automatic reminders and problem alerts cannot reach anybody. Please export "Aanduidingen" from VolleyAdmin and send it to Claude, or check the VA_USERNAME / VA_PASSWORD secrets.</p></div>`);
    }
    return json({ error: msg, mail: mailed, debug: dbg }, 500);
  };

  if (!VA_USER || !VA_PASS) return await fail('VA_USERNAME / VA_PASSWORD secrets not set');

  try {
    const jar = new Jar();
    await req(jar, BASE + '/');
    const lg = await req(jar, BASE + '/', { method: 'POST', headers: FORM_H, body: form({ login: '', username: VA_USER, password: VA_PASS, stayLoggedIn: 'on' }) });
    if (/name="username"/.test(lg.text) && !/name="logout"/.test(lg.text)) throw new Error('login rifiutato da VolleyAdmin (controlla VA_USERNAME / VA_PASSWORD)');
    const home = /name="season_id"/.test(lg.text) ? lg : await req(jar, BASE + '/');
    if (dbg) { dbg.login_url = lg.url; dbg.cookies = [...jar.c.keys()]; }
    const season = (home.text.match(/name="season_id"[^>]*value="(\d+)"/) || [, ''])[1]
      || (home.text.match(/season_id'\)\.val\((\d+)\)/) || [, ''])[1];

    // Dopo il login il profilo attivo è "Arbitrage VOLLEY VLAANDEREN", che su /ref_assignments/
    // risponde "U hebt geen rechten". "Alle Aanduidingen" sta nel profilo Scheidsrechter: il menu lo
    // cambia con $('.changer').val(''); $('#ref').val('193'); $('#frmChangeClub').submit().
    const switchTo = (ref: string) => ({
      changeClub: '1', province: '', statprov: '', legalfunction: '', clubid: '', clubrespid: '',
      provrespid: '', series: '', tourn_org_id: '', smember_id: '', arbit: '', beach: '',
      ref, season_id: season || '',
    });
    await req(jar, BASE + '/', { method: 'POST', headers: { ...FORM_H, Referer: BASE + '/' }, body: form(switchTo(VA_PROFILE_REF)) });

    const listPage = await req(jar, LIST);
    const sid = (listPage.text.match(/'sessionidentifier':\s*'([0-9a-f]+)'/) || [, ''])[1];
    if (/geen rechten/i.test(listPage.text)) throw new Error(`profilo senza diritti su ${MODULE} (VA_PROFILE_REF=${VA_PROFILE_REF})`);

    // sonda manuale: {probe:{url,data,len}} esegue una richiesta qualsiasi con la sessione aperta
    if (body.probe) {
      const p = body.probe;
      const u = p.url ? new URL(p.url, BASE).toString() : AJAX;
      const rr = p.data === null
        ? await req(jar, u)
        : await req(jar, u, { method: 'POST', headers: { ...FORM_H, ...ajaxH(sid) }, body: form(p.data || { action: 'getView', module: MODULE, view: 'list', viewAction: 'list', id: '' }) });
      return json({ ok: true, sid, url: rr.url, status: rr.res.status, text: rr.text.slice(0, p.len || 20000) });
    }

    const first = await getView(jar, sid);
    let weeks = parseWeeks(first.html);
    if (!weeks.length) {
      if (dbg) { dbg.sid = sid; dbg.view_status = first.status; dbg.view_raw = first.raw.slice(0, 1500); dbg.list_text = strip(listPage.text.replace(/<script[\s\S]*?<\/script>/gi, ' ')).slice(0, 400); }
      throw new Error(`lista settimane non trovata nella vista AJAX (status ${first.status}, ${first.raw.length} caratteri)`);
    }
    if (dbg) { dbg.weeks_found = weeks.length; dbg.sid = sid; }

    const { data: refs } = await sb.from('vcbe_referees').select('id,name,email').eq('active', true);
    const targets = body.playweek_id ? weeks.filter(w => w.id === +body.playweek_id)
      : weeks.filter(w => (w.start <= today && today <= w.end) || (w.start > today && w.start <= addDays(today, 7)));
    if (!targets.length) throw new Error(`nessuna speelweek trovata per ${today}`);

    const out: any[] = [];
    let changes = 0;
    const tables: string[] = [];
    for (const wk of targets) {
      const v = await getView(jar, sid, { 'search[respreview_list][playweek]': String(wk.id) });
      const rows = parseAssignments(v.html);
      const unmatched: string[] = [];
      const recs = rows.map(x => {
        const m = matchReferee(x.video_referee, refs || []);
        if (!m && !unmatched.includes(x.video_referee)) unmatched.push(x.video_referee);
        return { ...x, playweek_id: wk.id, week_start: wk.start, referee_id: m?.id || null, fetched_at: new Date().toISOString() };
      });
      if (body.dry_run || body.debug) { out.push({ week: wk, count: recs.length, unmatched, rows: body.rows === false ? undefined : recs }); continue; }

      const { data: before } = await sb.from('vcbe_assignments').select('match_code,match_date,video_referee').eq('week_start', wk.start);
      const sig = (a: any[]) => a.map(x => `${x.match_code}|${x.match_date}|${x.video_referee}`).sort().join(';');
      const changed = sig(before || []) !== sig(recs);
      if (recs.length) {
        const { error } = await sb.from('vcbe_assignments').upsert(recs, { onConflict: 'match_code,match_date' });
        if (error) throw new Error(error.message);
        // Toglie le designazioni della settimana non più presenti (cambi di designazione), ma SOLO
        // per le gare non ancora giocate: VolleyAdmin elenca solo le gare future, quindi senza il
        // filtro sulla data si cancellerebbe lo storico delle gare già disputate. Non svuota mai una settimana.
        const keep = recs.map(x => x.match_code);
        await sb.from('vcbe_assignments').delete().eq('week_start', wk.start).gte('match_date', today)
          .not('match_code', 'in', `(${keep.map(k => `"${k}"`).join(',')})`);
      }
      await log({ week_start: wk.start, status: 'ok', found: recs.length, unmatched, message: `playweek ${wk.id}${changed ? ' (changed)' : ''}` });
      out.push({ week: wk, count: recs.length, unmatched, changed });
      if (changed && recs.length) {
        changes++;
        const sorted = [...recs].sort((a, b) => (a.match_date + a.match_time).localeCompare(b.match_date + b.match_time));
        const tr = sorted.map(x => `<tr><td>${esc(x.match_date.split('-').reverse().join('/'))} ${esc(x.match_time)}</td><td>${esc(x.match_code)}</td><td>${esc(x.home_team)} – ${esc(x.away_team)}</td><td>${esc(x.venue.split(',')[0])}</td><td><b>${esc(x.video_referee)}</b>${x.referee_id ? '' : ' (not in the referee list)'}</td></tr>`).join('');
        tables.push(`<p>Week ${esc(wk.start)} → ${esc(wk.end)}: <b>${recs.length}</b> matches</p><table cellpadding="6" style="border-collapse:collapse;font-size:13px" border="1"><tr style="background:#2563EB;color:#fff"><th>Date</th><th>Match</th><th>Teams</th><th>Venue</th><th>VIDEO</th></tr>${tr}</table>${unmatched.length ? `<p style="color:#991B1B">Not found in the referee list: ${esc(unmatched.join(', '))}</p>` : ''}`);
      }
    }
    if (body.dry_run || body.debug) return json({ ok: true, dry_run: true, weeks: out, debug: dbg });

    let mailed = 'skipped';
    if (changes && body.notify !== false) mailed = await mail('[VideoReferees] VIDEO designations updated', `<div style="font-family:Arial,sans-serif"><h2 style="color:#0E2350">Video Challenge BE – VIDEO designations</h2>${tables.join('')}</div>`);
    return json({ ok: true, weeks: out, mail: mailed });
  } catch (e) {
    return await fail(String((e as Error).message || e));
  }
});
