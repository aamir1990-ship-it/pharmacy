// يرسل بريداً إلى كل الزوار المسجلين عند إضافة دواء جديد، ويتضمن كل معلومات الدواء.
// يتحقق أن المرسل مشرف، ويقرأ بيانات الدواء بنفسه. يحتاج BREVO_API_KEY.
import { createClient } from "npm:@supabase/supabase-js@2";

const MAIN_ADMIN = "amir.mansoor22@gmail.com";
const CHUNK = 50;

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(o: unknown, status = 200) {
  return new Response(JSON.stringify(o), {
    status,
    headers: { ...cors, "content-type": "application/json" },
  });
}

function esc(s: unknown) {
  return String(s ?? "").replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" } as Record<string, string>)[c]);
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "method" }, 405);

  const url = Deno.env.get("SUPABASE_URL")!;
  const anon = Deno.env.get("SUPABASE_ANON_KEY")!;
  const auth = req.headers.get("Authorization") ?? "";

  const sb = createClient(url, anon, { global: { headers: { Authorization: auth } } });
  const { data: u } = await sb.auth.getUser();
  if (!u?.user) return json({ error: "unauthorized" }, 401);

  // المرسل يجب أن يكون مشرفاً
  const { data: adm } = await sb.from("admins").select("user_id").maybeSingle();
  if (!adm) return json({ error: "forbidden" }, 403);

  const body = await req.json().catch(() => null);
  const medId = String(body?.medicine_id ?? "");
  if (!/^[0-9a-f-]{36}$/i.test(medId)) return json({ error: "invalid" }, 400);

  const apiKey = Deno.env.get("BREVO_API_KEY");
  if (!apiKey) return json({ error: "not_configured" }, 503);

  const admin = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const { data: m } = await admin.from("medicines")
    .select("name, sci, company, kind, qty, expiry").eq("id", medId).maybeSingle();
  if (!m) return json({ error: "not_found" }, 404);

  // بريد جميع الزوار المسجلين
  const { data: profs } = await admin.from("profiles").select("email");
  const emails = Array.from(new Set((profs ?? []).map((p) => (p.email || "").trim()).filter((e) => e.includes("@"))));
  if (!emails.length) return json({ ok: true, sent: 0 });

  const html = `<div dir="rtl" style="font-family:Tahoma,Arial,sans-serif;line-height:1.8">
    <h2 style="margin:0 0 8px">دواء جديد في المخزن</h2>
    <table cellpadding="6" style="border-collapse:collapse">
      <tr><td><b>الاسم التجاري</b></td><td>${esc(m.name)}</td></tr>
      <tr><td><b>الاسم العلمي</b></td><td>${esc(m.sci) || "—"}</td></tr>
      <tr><td><b>الشركة</b></td><td>${esc(m.company)}</td></tr>
      <tr><td><b>نوع الدواء</b></td><td>${esc(m.kind) || "—"}</td></tr>
      <tr><td><b>الكمية المتوفرة</b></td><td>${esc(m.qty)}</td></tr>
      <tr><td><b>تاريخ الانتهاء</b></td><td>${esc(m.expiry)}</td></tr>
    </table>
    <p style="color:#666">أنت تتلقى هذه الرسالة لأنك مسجّل في مخزن الأدوية.</p>
  </div>`;

  // نرسل على دفعات، والعناوين في bcc حتى لا يرى الزوار بريد بعضهم
  let sent = 0;
  for (let i = 0; i < emails.length; i += CHUNK) {
    const batch = emails.slice(i, i + CHUNK);
    const r = await fetch("https://api.brevo.com/v3/smtp/email", {
      method: "POST",
      headers: { "api-key": apiKey, "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({
        sender: { email: MAIN_ADMIN, name: "مخزن الأدوية" },
        to: [{ email: MAIN_ADMIN }],
        bcc: batch.map((e) => ({ email: e })),
        subject: `دواء جديد: ${m.name}`,
        htmlContent: html,
      }),
    });
    if (r.ok) sent += batch.length;
  }
  return json({ ok: true, sent, total: emails.length });
});
