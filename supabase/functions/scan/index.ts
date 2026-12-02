// وظيفة Supabase Edge Function لقراءة صورة العلبة. تعمل فقط للمشرف المسجّل.
// المفتاح ANTHROPIC_API_KEY يُحفظ كسر (secret) في Supabase ولا يظهر في الواجهة.
import { createClient } from "npm:@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const PROMPT =
  "هذه صورة لعلبة أو شريط دواء. استخرج المعلومات وأعد JSON فقط بهذه المفاتيح: " +
  "name (الاسم التجاري), sci (الاسم العلمي أو المادة الفعالة), company (اسم الشركة المصنعة), " +
  "kind (نوع الدواء مثل أقراص أو شراب أو كبسول أو حقن أو مرهم), " +
  "expiry (تاريخ الانتهاء بصيغة YYYY-MM-DD، وإن لم يوجد اليوم فاكتب YYYY-MM). " +
  "اكتب null لأي حقل غير واضح. لا تكتب أي نص خارج JSON.";

function json(o: unknown, status = 200) {
  return new Response(JSON.stringify(o), {
    status,
    headers: { ...cors, "content-type": "application/json" },
  });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "method" }, 405);

  // نتحقق من هوية المستخدم ومن أنه مشرف، باستخدام توكن المستخدم نفسه
  const auth = req.headers.get("Authorization") ?? "";
  const sb = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_ANON_KEY")!,
    { global: { headers: { Authorization: auth } } },
  );
  const { data: u } = await sb.auth.getUser();
  if (!u?.user) return json({ error: "unauthorized" }, 401);
  const { data: adm } = await sb.from("admins").select("user_id").maybeSingle();
  if (!adm) return json({ error: "forbidden" }, 403);

  const body = await req.json();
  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "x-api-key": Deno.env.get("ANTHROPIC_API_KEY")!,
      "anthropic-version": "2023-06-01",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model: "claude-sonnet-5-5",
      max_tokens: 400,
      messages: [{
        role: "user",
        content: [
          { type: "image", source: { type: "base64", media_type: body.mime ?? "image/jpeg", data: body.image } },
          { type: "text", text: PROMPT },
        ],
      }],
    }),
  });
  if (!r.ok) return json({ error: "upstream" }, 502);
  const j = await r.json();
  const text = (j.content ?? []).map((c: { text?: string }) => c.text ?? "").join("");
  const s = text.indexOf("{");
  const e = text.lastIndexOf("}");
  try {
    return json(JSON.parse(text.slice(s, e + 1)));
  } catch {
    return json({ error: "parse" }, 502);
  }
});
