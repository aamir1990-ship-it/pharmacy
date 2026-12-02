// يرسل نسخة من رسالة الزائر إلى بريد المشرف عبر Brevo.
// يحتاج سرّاً اسمه BREVO_API_KEY يُضاف من Supabase > Edge Functions > Secrets.
import { createClient } from "npm:@supabase/supabase-js@2";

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

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "method" }, 405);

  const url = Deno.env.get("SUPABASE_URL")!;
  const anon = Deno.env.get("SUPABASE_ANON_KEY")!;
  const auth = req.headers.get("Authorization") ?? "";

  // هوية المرسل من توكنه هو
  const sb = createClient(url, anon, { global: { headers: { Authorization: auth } } });
  const { data: u } = await sb.auth.getUser();
  if (!u?.user) return json({ error: "unauthorized" }, 401);

  const body = await req.json().catch(() => null);
  const text = String(body?.body ?? "").trim();
  if (text.length < 1 || text.length > 2000) return json({ error: "invalid" }, 400);

  const apiKey = Deno.env.get("BREVO_API_KEY");
  if (!apiKey) return json({ error: "not_configured" }, 503);

  // بريد المشرف من جدول المشرفين، بصلاحية الخدمة داخل الخادم فقط
  const admin = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const { data: adm } = await admin.from("admins").select("user_id").limit(1).maybeSingle();
  if (!adm) return json({ error: "no_admin" }, 500);
  const { data: au } = await admin.auth.admin.getUserById(adm.user_id);
  const adminEmail = au?.user?.email;
  if (!adminEmail) return json({ error: "no_admin_email" }, 500);

  const from = u.user.email ?? "";
  const r = await fetch("https://api.brevo.com/v3/smtp/email", {
    method: "POST",
    headers: { "api-key": apiKey, "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({
      sender: { email: adminEmail, name: "مخزن الأدوية" },
      to: [{ email: adminEmail }],
      replyTo: { email: from },
      subject: "رسالة جديدة من زائر",
      textContent: `من: ${from}\n\n${text}`,
    }),
  });
  if (!r.ok) return json({ error: "upstream" }, 502);
  return json({ ok: true });
});
