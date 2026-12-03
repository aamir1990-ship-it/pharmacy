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

  const cell = (label: string, value: unknown) =>
    `<tr>
      <td style="background:#eef3fa;color:#1f3a5f;font-weight:700;padding:10px 14px;border:1px solid #d5deea;width:40%;text-align:right">${label}</td>
      <td style="padding:10px 14px;border:1px solid #d5deea;text-align:right;color:#111">${esc(value) || "—"}</td>
    </tr>`;

  const html = `<div dir="rtl" style="font-family:Tahoma,Arial,sans-serif;background:#f4f6fa;padding:16px">
    <div style="max-width:600px;margin:0 auto;background:#ffffff;border-radius:8px;overflow:hidden;border:1px solid #d5deea">
      <div style="background:#1f3a5f;color:#ffffff;padding:14px 18px">
        <div style="font-size:13px;opacity:.85">الصيدلية الداخلية - الادوية الخارجية</div>
        <div style="font-size:18px;font-weight:700;margin-top:4px">دواء جديد في المخزن</div>
      </div>
      <table cellpadding="0" cellspacing="0" style="border-collapse:collapse;width:100%;font-size:14px">
        <thead>
          <tr>
            <th style="background:#2d5a8c;color:#ffffff;padding:10px 14px;border:1px solid #2d5a8c;text-align:right" colspan="2">معلومات الدواء</th>
          </tr>
        </thead>
        <tbody>
          ${cell("الاسم التجاري", m.name)}
          ${cell("الاسم العلمي", m.sci)}
          ${cell("الشركة", m.company)}
          ${cell("نوع الدواء", m.kind)}
          ${cell("الكمية المتوفرة", m.qty)}
          ${cell("تاريخ الانتهاء", m.expiry)}
        </tbody>
      </table>
      <div style="padding:12px 18px;color:#666;font-size:12px;border-top:1px solid #d5deea">
        أنت تتلقى هذه الرسالة لأنك مسجّل في مخزن الأدوية.
      </div>
    </div>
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
