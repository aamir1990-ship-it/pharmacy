# تشغيل مخزن الأدوية على الإنترنت (مجاناً)

الملفات:
- `index.html`: الموقع نفسه.
- `supabase/schema.sql`: قاعدة البيانات وقواعد الأمان.
- `supabase/functions/scan/index.ts`: قراءة صورة العلبة (اختيارية).

## 1. إنشاء قاعدة البيانات
1. أنشئ حساباً على https://supabase.com ثم مشروعاً جديداً.
2. من **SQL Editor** الصق محتوى `supabase/schema.sql` ثم شغّله (Run).
3. من **Authentication > Providers > Email** أوقف خيار *Allow new users to sign up* حتى لا يسجّل أحد غريب.

## 2. إنشاء حساب المشرف
1. من **Authentication > Users > Add user** أضف بريد المشرف وكلمة مروره، واختر *Auto Confirm User*.
2. من **SQL Editor** شغّل (غيّر البريد):
   ```sql
   insert into public.admins (user_id)
   select id from auth.users where email = 'admin@example.com';
   ```

## 3. ربط الموقع بالقاعدة
1. من **Project Settings > API** انسخ *Project URL* و *anon public key*.
2. في `index.html` عدّل القيم داخل `CONFIG` في أعلى السكربت:
   ```js
   SUPABASE_URL: "https://xxxx.supabase.co",
   SUPABASE_ANON_KEY: "eyJ...",
   SCAN_URL: "https://xxxx.supabase.co/functions/v1/scan"
   ```
   المفتاح *anon* آمن للنشر في الواجهة. لا تضع أبداً مفتاح *service_role* في الموقع.

## 4. النشر على GitHub Pages (مجاناً)
1. أنشئ مستودعاً **عاماً** على GitHub وارفع إليه `index.html`.
2. من **Settings > Pages** اختر *Deploy from a branch* ثم الفرع `main` والمجلد `/ (root)`.
3. بعد دقائق يظهر الرابط بالشكل `https://اسمك.github.io/اسم-المستودع/`.

بديل مجاني آخر: ارفع `index.html` إلى **Netlify Drop** (https://app.netlify.com/drop) بسحبه إلى الصفحة.

## 5. قراءة صورة العلبة (اختيارية، تكلّف مالاً)
تحتاج مفتاح Anthropic API من https://console.anthropic.com، وهذا مدفوع حسب الاستخدام.
```bash
npm install -g supabase
supabase login
supabase link --project-ref xxxx
supabase secrets set ANTHROPIC_API_KEY=sk-ant-...
supabase functions deploy scan --no-verify-jwt
```
ثم تأكد أن `SCAN_URL` في `index.html` يطابق رابط الوظيفة. إذا لم تنشرها، يبقى الموقع يعمل وتُدخل البيانات يدوياً، وزر الصورة يُظهر رسالة التعذر فقط.

## ملاحظات
- **السحب متاح لكل من يفتح الرابط**، لأن الزائر لا يحتاج حساباً. إن أردت تقييده، أخبرني وأضيف رمزاً للزوار.
- **المشرف** يدخل من تبويب "الإدارة" بالبريد وكلمة المرور.
- **الخطة المجانية** لـ Supabase قد توقف المشروع بعد فترة بلا نشاط. إن حدث ذلك فعِّله من لوحة التحكم.
- **النسخ الاحتياطي:** صدّر بين حين وآخر من **Table Editor** إلى CSV.
