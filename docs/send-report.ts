import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { PDFDocument, StandardFonts, rgb } from "https://esm.sh/pdf-lib@1.17.1";
import { encodeBase64 } from "https://deno.land/std@0.224.0/encoding/base64.ts";

const RECIPIENT = "cnogara25@gmail.com";
// v12 (23/10/2026): emails are sent from cnogara25@gmail.com through the Apps Script web app
// (docs/drive-hook.gs, action "send", PDF attached; secret DRIVE_HOOK_SECRET = REMINDER_SECRET of the script).
// Resend is only a fallback when Apps Script fails (test sender: delivers only to RECIPIENT).
// v13 (30/10/2026): Genius Sports update questions split_screen / mid_rally_bookmark (Yes/No) saved, in PDF and email.
// v14 (31/10/2026): issue_fixed (problem of this report solved before the end of the match: Yes/No) saved, in PDF and email.
// v15 (01/11/2026): match_deleted (match correctly deleted from the system: Yes/No) saved, in PDF and email.
// v16 (14/12/2026): vc_tablet (dedicated tablet for the Video Challenge present) and tablet_update
//   (tablets updated to version 1.3.7) and escore_update (e-Scoresheet updated), Yes/No, saved, in PDF and email.
const HOOK_URL = (Deno.env.get("DRIVE_HOOK_URL") || "https://script.google.com/macros/s/AKfycbxryPucgKXeouHxHC69RIYCFR13QESGwU5OD8kpg8iIP3eVMLPmoQtCTR7UPhRNkxgu/exec").trim();
const HOOK_SECRET = (Deno.env.get("DRIVE_HOOK_SECRET") || "").trim();
const FROM = (Deno.env.get("RESEND_FROM") || "").trim() || "Video Challenge BE <onboarding@resend.dev>";
const PDF_URL_TTL = 60 * 60 * 24 * 7; // signed download link valid 7 days

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function getServiceKey(): string | undefined {
  const direct = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (direct) return direct;
  try {
    const d = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") ?? "{}");
    return d.secret ?? d.service_role ?? (Object.values(d)[0] as string);
  } catch (_) { return undefined; }
}

function san(s: unknown): string {
  let t = (s === null || s === undefined) ? "" : String(s);
  t = t.replace(/[‘’]/g, "'").replace(/[“”]/g, '"')
       .replace(/[–—]/g, "-").replace(/…/g, "...");
  return t.replace(/[^\x09\x0A\x0D\x20-\xFF]/g, "");
}

const yesno = (v: unknown) => v === true ? "Yes" : v === false ? "No" : "-";
const show = (v: unknown) => (v === null || v === undefined || v === "") ? "-" : san(v);
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));
const boolOrNull = (v: unknown) => typeof v === "boolean" ? v : null;

// v9 (21/10/2026): answers about problems reported at this venue in previous matches
// (prev_issue_checks = [{issue_id, resolved}], see vcbe_club_issues and the trigger vcbe_reports_track_issues).
type PrevCheck = { issue_id: string; resolved: boolean; summary?: string; club_name?: string };

async function buildPdf(r: Record<string, unknown>, prev: PrevCheck[]): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([595.28, 841.89]);
  const { width, height } = page.getSize();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const margin = 50;
  const accent = rgb(0.949, 0.306, 0.118);
  const grey = rgb(0.4, 0.4, 0.4);
  const ink = rgb(0.1, 0.1, 0.11);
  let y = height - margin;

  page.drawText("Video Challenge Report", { x: margin, y: y - 8, size: 20, font: bold, color: ink });
  page.drawText("Season 2026/27", { x: margin, y: y - 26, size: 10, font, color: grey });
  const refStr = show(r.referee_name);
  page.drawText(refStr, { x: width - margin - bold.widthOfTextAtSize(refStr, 12), y: y - 8, size: 12, font: bold, color: ink });
  const dStr = show(r.match_date);
  page.drawText(dStr, { x: width - margin - font.widthOfTextAtSize(dStr, 10), y: y - 24, size: 10, font, color: grey });
  y -= 42;
  page.drawRectangle({ x: margin, y, width: width - 2 * margin, height: 3, color: accent });
  y -= 24;

  const section = (title: string) => { y -= 4; page.drawText(title.toUpperCase(), { x: margin, y, size: 9, font: bold, color: accent }); y -= 16; };
  const row = (k: string, v: string) => {
    page.drawText(k, { x: margin, y, size: 10, font, color: grey });
    page.drawText(v, { x: width - margin - bold.widthOfTextAtSize(v, 10), y, size: 10, font: bold, color: ink });
    y -= 8;
    page.drawLine({ start: { x: margin, y }, end: { x: width - margin, y }, thickness: 0.5, color: rgb(0.88, 0.88, 0.88) });
    y -= 12;
  };

  section("Match");
  row("League", show(r.league));
  row("Host team", show(r.host_team));

  section("Pre-game checklist");
  row("Arrived 1h30 before the match", yesno(r.arrive_1h30));
  row("TR on-site at the sports hall", yesno(r.tr_onsite));
  row("Preliminary camera check", show(r.cameras));
  row("Tablets available", yesno(r.tablets));
  row("Headsets functioning properly", yesno(r.headsets));
  row("Official English terminology used", yesno(r.english_terms));
  row("TR available during the game", yesno(r.tr_available));
  row("Cooperation scoreboard / broadcast", show(r.cooperation));

  section("Video Challenge software update");
  row("Split-Screen available", yesno(r.split_screen));
  row("Mid-Rally Bookmark available", yesno(r.mid_rally_bookmark));
  row("Dedicated Video Challenge tablet present", yesno(r.vc_tablet));
  row("Tablets updated to version 1.3.7", yesno(r.tablet_update));
  row("e-Scoresheet updated", yesno(r.escore_update));
  row("Match correctly deleted from the system", yesno(r.match_deleted));

  section("Challenge data");
  row("Total requests", show(r.challenges_total ?? 0));
  row("Team right", show(r.team_right ?? 0));
  row("Team wrong", show(r.team_wrong ?? 0));
  row("Request by R1", yesno(r.request_by_r1));

  if (prev.length) {
    section("Problems reported at this venue in previous matches");
    for (const p of prev) {
      let label = san(p.summary || p.issue_id);
      while (label.length > 8 && font.widthOfTextAtSize(label, 10) > width - 2 * margin - 90) label = label.slice(0, -4) + "...";
      row(label, p.resolved ? "Resolved" : "STILL PRESENT");
    }
  }

  section("Issues & feedback");
  row("Issues encountered", show(r.issues));
  if (r.issue_fixed === true || r.issue_fixed === false) row("Solved before the end of the match", yesno(r.issue_fixed));
  const rt = Number(r.rating ?? 0);
  row("Experience rating", (rt > 0 ? rt + " / 5" : "-"));

  page.drawText("Solutions found", { x: margin, y, size: 10, font, color: grey });
  y -= 16;
  const sol = show(r.solutions);
  const maxW = width - 2 * margin;
  const words = sol.split(/\s+/);
  let line = "";
  for (const w of words) {
    const test = line ? line + " " + w : w;
    if (font.widthOfTextAtSize(test, 10) > maxW) {
      page.drawText(line, { x: margin, y, size: 10, font, color: ink });
      y -= 14; line = w;
      if (y < margin) break;
    } else { line = test; }
  }
  if (line && y >= margin) page.drawText(line, { x: margin, y, size: 10, font, color: ink });

  return await doc.save();
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405, headers: cors });
  try {
    const r = await req.json() as Record<string, unknown>;
    const refereeName = san(r.referee_name).trim().replace(/\s+/g, " ");
    if (!refereeName) throw new Error("referee_name is required");
    r.referee_name = refereeName;
    r.split_screen = boolOrNull(r.split_screen);
    r.mid_rally_bookmark = boolOrNull(r.mid_rally_bookmark);
    r.match_deleted = boolOrNull(r.match_deleted);
    r.tablet_update = boolOrNull(r.tablet_update);
    r.vc_tablet = boolOrNull(r.vc_tablet);
    r.escore_update = boolOrNull(r.escore_update);
    const hasIssue = String(r.issues ?? "").split(",").some(x => x.trim() !== "" && x.trim() !== "No problem");
    r.issue_fixed = hasIssue ? boolOrNull(r.issue_fixed) : null;

    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const serviceKey = getServiceKey();
    if (!serviceKey) throw new Error("service key not available in environment");
    const supabase = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false } });

    // Answers "resolved? yes/no" about open problems at this venue (ids validated, summaries looked up for PDF/email)
    const prev: PrevCheck[] = Array.isArray(r.prev_issue_checks)
      ? (r.prev_issue_checks as unknown[]).filter((c: any) => c && typeof c.issue_id === "string" && /^[0-9a-f-]{36}$/i.test(c.issue_id) && typeof c.resolved === "boolean")
          .map((c: any) => ({ issue_id: c.issue_id, resolved: c.resolved }))
      : [];
    if (prev.length) {
      const { data: iss } = await supabase.from("vcbe_club_issues").select("id,summary,club_name").in("id", prev.map(p => p.issue_id));
      for (const p of prev) { const m = (iss || []).find((x: any) => x.id === p.issue_id); if (m) { p.summary = m.summary; p.club_name = m.club_name; } }
    }

    const pdfBytes = await buildPdf(r, prev);
    const pdfB64 = encodeBase64(pdfBytes);

    const safeRef = refereeName.replace(/[^a-zA-Z0-9]+/g, "_").slice(0, 40) || "referee";
    const dateStr = (typeof r.match_date === "string" && r.match_date) ? r.match_date : new Date().toISOString().slice(0, 10);
    const fname = `VC_${safeRef}_${dateStr}_${Date.now()}.pdf`;
    const path = `${dateStr}/${fname}`;

    // Store the PDF; a storage problem must not block the report or the emails.
    let pdfUrl: string | null = null;
    const { error: upErr } = await supabase.storage.from("vcbe-reports").upload(path, pdfBytes, { contentType: "application/pdf", upsert: true });
    if (upErr) console.error("pdf upload failed:", upErr.message);
    else {
      const { data: signed, error: sgErr } = await supabase.storage.from("vcbe-reports").createSignedUrl(path, PDF_URL_TTL, { download: fname });
      if (sgErr) console.error("signed url failed:", sgErr.message);
      pdfUrl = signed?.signedUrl ?? null;
    }

    const { data: inserted, error: insErr } = await supabase.from("vcbe_reports").insert({
      lang: r.lang ?? "en",
      referee_name: refereeName,
      league: r.league ?? null,
      host_team: r.host_team ?? null,
      match_date: (typeof r.match_date === "string" && r.match_date) ? r.match_date : null,
      arrive_1h30: r.arrive_1h30 ?? null,
      tr_onsite: r.tr_onsite ?? null,
      cameras: r.cameras ?? null,
      tablets: r.tablets ?? null,
      headsets: r.headsets ?? null,
      english_terms: r.english_terms ?? null,
      tr_available: r.tr_available ?? null,
      cooperation: r.cooperation ?? null,
      challenges_total: r.challenges_total ?? 0,
      team_right: r.team_right ?? 0,
      team_wrong: r.team_wrong ?? 0,
      request_by_r1: r.request_by_r1 ?? null,
      issues: r.issues ?? null,
      solutions: r.solutions ?? null,
      rating: r.rating ?? 0,
      split_screen: r.split_screen,
      mid_rally_bookmark: r.mid_rally_bookmark,
      match_deleted: r.match_deleted,
      tablet_update: r.tablet_update,
      vc_tablet: r.vc_tablet,
      escore_update: r.escore_update,
      issue_fixed: r.issue_fixed,
      pdf_path: upErr ? null : path,
      prev_issue_checks: prev.length ? prev.map(p => ({ issue_id: p.issue_id, resolved: p.resolved })) : null,
    }).select("id").single();
    if (insErr) {
      // Do not leave an orphan PDF in storage when the report row is rejected.
      if (!upErr) await supabase.storage.from("vcbe-reports").remove([path]).catch(() => {});
      throw insErr;
    }

    const subject = `Video Challenge Report - ${refereeName} - ${dateStr}`;
    const prevHtml = prev.length
      ? `<tr><td style="color:#666;padding:3px 14px 3px 0;vertical-align:top">Previous problems</td><td>` + prev.map(p => `${esc(p.summary || p.issue_id)} &rarr; <b style="color:${p.resolved ? "#166534" : "#b42318"}">${p.resolved ? "resolved" : "STILL PRESENT"}</b>`).join("<br>") + `</td></tr>`
      : "";
    const ynHtml = (v: unknown) => v === true ? `<b style="color:#166534">Yes</b>` : v === false ? `<b style="color:#b42318">No</b>` : "-";
    const fixedHtml = (r.issue_fixed === true || r.issue_fixed === false)
      ? `<tr><td style="color:#666;padding:3px 14px 3px 0">Solved before the end of the match</td><td>${ynHtml(r.issue_fixed)}</td></tr>`
      : "";
    const html = `<div style="font-family:Arial,sans-serif;color:#15171c">`
      + `<h2 style="margin:0 0 4px">Video Challenge Report</h2>`
      + `<p style="color:#666;margin:0 0 14px">Season 2026/27</p>`
      + `<table style="border-collapse:collapse;font-size:14px">`
      + `<tr><td style="color:#666;padding:3px 14px 3px 0">Referee</td><td><b>${refereeName}</b></td></tr>`
      + `<tr><td style="color:#666;padding:3px 14px 3px 0">Date</td><td>${dateStr}</td></tr>`
      + `<tr><td style="color:#666;padding:3px 14px 3px 0">League</td><td>${show(r.league)}</td></tr>`
      + `<tr><td style="color:#666;padding:3px 14px 3px 0">Host team</td><td>${show(r.host_team)}</td></tr>`
      + `<tr><td style="color:#666;padding:3px 14px 3px 0">Challenges</td><td>${show(r.challenges_total ?? 0)} (right ${show(r.team_right ?? 0)} / wrong ${show(r.team_wrong ?? 0)})</td></tr>`
      + `<tr><td style="color:#666;padding:3px 14px 3px 0">Split-Screen available</td><td>${ynHtml(r.split_screen)}</td></tr>`
      + `<tr><td style="color:#666;padding:3px 14px 3px 0">Mid-Rally Bookmark available</td><td>${ynHtml(r.mid_rally_bookmark)}</td></tr>`
      + `<tr><td style="color:#666;padding:3px 14px 3px 0">Dedicated Video Challenge tablet present</td><td>${ynHtml(r.vc_tablet)}</td></tr>`
      + `<tr><td style="color:#666;padding:3px 14px 3px 0">Tablets updated to version 1.3.7</td><td>${ynHtml(r.tablet_update)}</td></tr>`
      + `<tr><td style="color:#666;padding:3px 14px 3px 0">e-Scoresheet updated</td><td>${ynHtml(r.escore_update)}</td></tr>`
      + `<tr><td style="color:#666;padding:3px 14px 3px 0">Match correctly deleted from the system</td><td>${ynHtml(r.match_deleted)}</td></tr>`
      + prevHtml
      + `<tr><td style="color:#666;padding:3px 14px 3px 0">Issues</td><td>${show(r.issues)}</td></tr>`
      + fixedHtml
      + `</table>`
      + `<p style="color:#666;font-size:13px;margin-top:16px">Full report attached as PDF.</p></div>`;

    // Gmail (Apps Script, from cnogara25) first, Resend as fallback.
    const resendKey = (Deno.env.get("RESEND_API_KEY") || "").trim();
    const sendMail = async (to: string, h: string): Promise<{ ok: boolean; status: string; detail: string }> => {
      let gmailErr = "DRIVE_HOOK_SECRET not set";
      if (HOOK_SECRET) {
        try {
          const res = await fetch(HOOK_URL, {
            method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, redirect: "follow",
            body: JSON.stringify({ action: "send", secret: HOOK_SECRET, to, subject, html: h, attachments: [{ filename: fname, content_b64: pdfB64, mime: "application/pdf" }] }),
          });
          const txt = await res.text();
          let j: any = null; try { j = JSON.parse(txt); } catch (_) { /* not JSON */ }
          if (j?.ok) return { ok: true, status: "sent", detail: "gmail" };
          gmailErr = j?.error || `http ${res.status}`;
        } catch (e) { gmailErr = String((e as Error)?.message ?? e); }
      }
      console.error("gmail send failed:", to, gmailErr);
      if (!resendKey) return { ok: false, status: "failed", detail: "gmail: " + gmailErr };
      const r2 = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { "Authorization": `Bearer ${resendKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({ from: FROM, to: [to], subject, html: h, attachments: [{ filename: fname, content: pdfB64 }] }),
      });
      if (r2.ok) return { ok: true, status: "sent", detail: "resend (gmail: " + gmailErr + ")" };
      const d = await r2.text();
      const st = (r2.status === 403 && /own email address|verify a domain/i.test(d)) ? "blocked_test_mode" : "failed";
      return { ok: false, status: st, detail: "gmail: " + gmailErr + " / resend: " + d };
    };

    // 1) Copy to the referee who submitted (email from vcbe_referees, name matched
    //    case-insensitively). Wrapped so that any failure here never affects the
    //    main delivery to the admin below.
    //    referee_email_status: sent | no_email | blocked_test_mode | failed
    let refereeStatus = "no_email";
    let refereeDetail = "no email on file";
    let refEmail = "";
    try {
      const { data: ref } = await supabase.from("vcbe_referees").select("email").ilike("name", refereeName).limit(1).maybeSingle();
      refEmail = (ref?.email || "").trim();
      if (refEmail && refEmail.toLowerCase() === RECIPIENT) {
        refereeStatus = "sent"; refereeDetail = "same as admin recipient";
      } else if (refEmail) {
        const copyHtml = `<p style="font-family:Arial,sans-serif;color:#15171c">Thank you, your report has been received. / Merci, votre rapport a bien été reçu. / Bedankt, uw verslag werd ontvangen.</p>` + html;
        const refRes = await sendMail(refEmail, copyHtml);
        refereeStatus = refRes.status; refereeDetail = refRes.detail;
        if (!refRes.ok) console.error("referee copy failed:", refereeStatus, refereeDetail);
      }
    } catch (e) {
      refereeStatus = "failed"; refereeDetail = String((e as Error)?.message ?? e);
      console.error("referee copy error:", refereeDetail);
    }

    // 2) Main delivery to the admin, with a note when the referee copy was not delivered
    //    so the admin can forward the PDF manually.
    let adminHtml = html;
    if (refEmail && refereeStatus !== "sent") {
      adminHtml += `<p style="color:#b42318;font-size:13px;margin-top:8px">Copy to the referee (${esc(refEmail)}) NOT delivered - ${esc(refereeDetail).slice(0, 200)}. Please forward this PDF.</p>`;
    } else if (!refEmail) {
      adminHtml += `<p style="color:#666;font-size:13px;margin-top:8px">No email on file for this referee in vcbe_referees: no copy sent.</p>`;
    }
    const emailRes = await sendMail(RECIPIENT, adminHtml);
    const emailOk = emailRes.ok;
    const emailDetail = emailRes.detail;
    if (!emailOk) console.error("admin email failed:", emailDetail);
    if (emailOk && inserted?.id) {
      await supabase.from("vcbe_reports").update({ email_sent: true }).eq("id", inserted.id);
    }

    return new Response(JSON.stringify({
      ok: true, id: inserted?.id, pdf_path: upErr ? null : path, pdf_url: pdfUrl,
      email_sent: emailOk, email_detail: emailDetail,
      referee_email: refEmail || null,
      referee_email_sent: refereeStatus === "sent", referee_email_status: refereeStatus, referee_email_detail: refereeDetail,
      prev_issue_checks: prev.length,
    }), { headers: { ...cors, "Content-Type": "application/json" } });
  } catch (e) {
    return new Response(JSON.stringify({ ok: false, error: String((e as Error)?.message ?? e) }), { status: 400, headers: { ...cors, "Content-Type": "application/json" } });
  }
});
