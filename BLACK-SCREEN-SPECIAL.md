# Anime Nova — نسخة الشاشة السوداء الخاصة

فرع معزول `black-screen-special` فقط. لا يُدمج في `main` كما هو، ولا يُنشر على الموقع، ولا يغيّر OTA العام.

- المشغّل الأصلي كامل التصميم والأزرار والمميزات، بسطح SurfaceView داخل NovaMedia3 لكل هاتف/لوحي أندرويد (التلفاز كما هو).
- OTA معطّل داخل هذه النسخة وruntime خاص بها، حتى لا تستبدلها حزمة OTA العامة وترجع للمشغّل المعزول الناقص.
- الإصدار `1.0.16-blackscreen`، versionCode 17، نفس الحزمة `com.nova.anime` ونفس التوقيع، فتثبت فوق النسخة الحالية.
- البناء من GitHub Actions على هذا الفرع، والـartifact اسمه `AnimeNova-BlackScreenSpecial-v<run>`.
- تُرسل يدوياً فقط لمن لديه صوت وترجمة وصورة سوداء. زر اللقطة قد لا يلتقط إطار SurfaceView.

- إصلاح 1.0.16: موضع/شريط/ترجمة لا تتجمد أثناء التشغيل (أحداث تقدم NovaMedia3 ذاتية الإحياء، موضع محتوى لا فترة، قفزة قبل الجاهزية لا تضيع، فك تجميد الشريط بعد تجاوز هدف القفزة).

- 1.0.17: OTA خاص معزول مفعّل: endpoint ‏`/api/ota-blackscreen/manifest` وقناة `blackscreen-special` وruntime ‏`1.0.15-blackscreen-special`، لا يصل العامة ولا Nova Film. النشر: `bash scripts/publish-ota-blackscreen.sh` من هذا الفرع على الخادم (يبني الحزمة ويضعها في `/opt/nova-blackscreen-ota/ota-dist`). النسخ الأقدم (OTA معطّل داخلها) تحتاج تثبيت 1.0.17 مرة واحدة أولاً.
