// Edge function vcbe-photo-comments (20/12/2026, richiesta utente): commenti sulle foto della sezione Photos.
// Regola utente: i commenti sono legati al codice del Drive. Si LEGGONO e si SCRIVONO solo con la sessione Drive
// (nome + codice personale, token salvato dall'app come vcbe_drive_token); ogni commento porta il nome dell'arbitro.
//   list   {token, photo_id}            -> commenti della foto (+ mine)
//   add    {token, photo_id, body}      -> nuovo commento (max 1000 caratteri; max 30 commenti all'ora per arbitro)
//   delete {token, id}                  -> l'arbitro elimina un suo commento
//   adm_list {password, photo_id} ; adm_delete {password, id}  -> admin (password di vcbe_admin_config)
// Tabella vcbe_photo_comments (RLS senza policy, solo server). verify_jwt false.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*", "Access-Control-Allow-Methods": "POST,OPTIONS" };
const SB_URL = Deno.env.get("SUPABASE_URL")!;
const SB_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || Deno.env.get("SUPABASE_SECRET_KEYS") || "";
const json = (o: any, status = 200) => new Response(JSON.stringify(o), { status, headers: { ...CORS, "Content-Type": "application/json" } });
const sha256 = async (s: string) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)))).map((b) => b.toString(16).padStart(2, "0")).join("");
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  let body: any = {}; try { body = await req.json(); } catch { /* empty */ }
  const sb = createClient(SB_URL, SB_KEY);
  const action = String(body.action || "");

  const listOf = async (photoId: string, meId: string | null) => {
    const { data: rows, error } = await sb.from("vcbe_photo_comments").select("id,referee_id,body,created_at").eq("photo_id", photoId).order("created_at").limit(500);
    if (error) return { error: error.message };
    const ids = [...new Set((rows || []).map((r: any) => r.referee_id))];
    const { data: refs } = ids.length ? await sb.from("vcbe_referees").select("id,name").in("id", ids) : { data: [] as any[] };
    const nm: Record<string, string> = {}; (refs || []).forEach((r: any) => nm[r.id] = r.name);
    return { comments: (rows || []).map((r: any) => ({ id: r.id, name: nm[r.referee_id] || "", body: r.body, at: r.created_at, mine: !!meId && r.referee_id === meId })) };
  };

  // ================= ADMIN =================
  if (action.startsWith("adm_")) {
    const { data: cfg } = await sb.from("vcbe_admin_config").select("value").eq("key", "admin_password").maybeSingle();
    const pw = String(cfg?.value || "").trim();
    if (!pw || String(body.password || "").trim() !== pw) return json({ error: "unauthorized" }, 401);
    if (action === "adm_list") {
      if (!UUID.test(String(body.photo_id || ""))) return json({ error: "photo_required" }, 400);
      const r = await listOf(String(body.photo_id), null);
      return json("error" in r ? { ok: false, error: r.error } : { ok: true, comments: r.comments });
    }
    if (action === "adm_delete") {
      if (!UUID.test(String(body.id || ""))) return json({ error: "id_required" }, 400);
      const { error } = await sb.from("vcbe_photo_comments").delete().eq("id", body.id);
      return json(error ? { ok: false, error: error.message } : { ok: true });
    }
    return json({ error: "unknown admin action" }, 400);
  }

  // ================= SESSIONE DRIVE (obbligatoria anche per leggere) =================
  const token = String(body.token || "");
  if (!/^[0-9a-f]{64}$/.test(token)) return json({ ok: false, reason: "signed_out" }, 401);
  const { data: sess } = await sb.from("vcbe_drive_sessions").select("referee_id,expires_at").eq("token_hash", await sha256(token)).maybeSingle();
  if (!sess || new Date(sess.expires_at).getTime() < Date.now()) return json({ ok: false, reason: "signed_out" }, 401);
  const { data: me } = await sb.from("vcbe_referees").select("id,name,active").eq("id", sess.referee_id).maybeSingle();
  if (!me || me.active === false) return json({ ok: false, reason: "signed_out" }, 401);
  const { data: st } = await sb.from("vcbe_drive_settings").select("require_code").eq("id", 1).maybeSingle();
  if (!st || st.require_code !== false) {
    const { data: a } = await sb.from("vcbe_drive_access").select("active,code").eq("referee_id", me.id).maybeSingle();
    if (!a || !a.active || !a.code) return json({ ok: false, reason: "signed_out" }, 401);
  }

  if (action === "delete") {
    if (!UUID.test(String(body.id || ""))) return json({ ok: false, reason: "id_required" }, 400);
    const { error } = await sb.from("vcbe_photo_comments").delete().eq("id", body.id).eq("referee_id", me.id);
    return json(error ? { ok: false, reason: error.message } : { ok: true });
  }

  const photoId = String(body.photo_id || "");
  if (!UUID.test(photoId)) return json({ ok: false, reason: "photo_required" }, 400);
  const { data: ph } = await sb.from("vcbe_photos").select("id").eq("id", photoId).eq("published", true).maybeSingle();
  if (!ph) return json({ ok: false, reason: "photo_not_found" }, 404);

  if (action === "list") {
    const r = await listOf(photoId, me.id);
    return json("error" in r ? { ok: false, reason: r.error } : { ok: true, me: me.name, comments: r.comments });
  }
  if (action === "add") {
    const text = String(body.body || "").trim().slice(0, 1000);
    if (!text) return json({ ok: false, reason: "empty" }, 400);
    const since = new Date(Date.now() - 3600_000).toISOString();
    const { count } = await sb.from("vcbe_photo_comments").select("id", { count: "exact", head: true }).eq("referee_id", me.id).gte("created_at", since);
    if ((count || 0) >= 30) return json({ ok: false, reason: "too_many" }, 429);
    const { error } = await sb.from("vcbe_photo_comments").insert({ photo_id: photoId, referee_id: me.id, body: text });
    if (error) return json({ ok: false, reason: error.message }, 500);
    const r = await listOf(photoId, me.id);
    return json("error" in r ? { ok: true } : { ok: true, me: me.name, comments: r.comments });
  }
  return json({ ok: false, reason: "unknown_action" }, 400);
});
