// يرسل رد المشرف الرئيسي إلى بريد الزائر عبر Brevo.
// يتحقق أن المرسل هو المشرف الرئيسي، ويقرأ الرسالة والرد من قاعدة البيانات بنفسه.
import { createClient } from "npm:@supabase/supabase-js@2";

const MAIN_ADMIN = "amir.mansoor22@gmail.com";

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

  const sb = createClient(url, anon, { global: { headers: { Authorization: auth } } });
  const { data: u } = await sb.auth.getUser();
  if (!u?.user) return json({ error: "unauthorized" }, 401);
  if ((u.user.email ?? "").toLowerCase() !== MAIN_ADMIN) return json({ error: "forbidden" }, 403);

  const body = await req.json().catch(() => null);
  const messageId = String(body?.message_id ?? "");
  if (!/^[0-9a-f-]{36}$/i.test(messageId)) return json({ error: "invalid" }, 400);

  const apiKey = Deno.env.get("BREVO_API_KEY");
  if (!apiKey) return json({ error: "not_configured" }, 503);

  const admin = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const { data: msg } = await admin.from("messages").select("body, reply, user_id").eq("id", messageId).maybeSingle();
  if (!msg || !msg.reply) return json({ error: "no_reply" }, 404);

  const { data: visitor } = await admin.auth.admin.getUserById(msg.user_id);
  const visitorEmail = visitor?.user?.email;
  if (!visitorEmail) return json({ error: "no_visitor_email" }, 404);

  const r = await fetch("https://api.brevo.com/v3/smtp/email", {
    method: "POST",
    headers: { "api-key": apiKey, "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({
      sender: { email: MAIN_ADMIN, name: "مخزن الأدوية" },
      to: [{ email: visitorEmail }],
      subject: "رد على رسالتك",
      textContent: `رد المشرف:\n\n${msg.reply}\n\n---\nرسالتك الأصلية:\n${msg.body}`,
    }),
  });
  if (!r.ok) return json({ error: "upstream" }, 502);
  return json({ ok: true });
});
