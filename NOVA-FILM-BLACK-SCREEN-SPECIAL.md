# Nova Film — نسخة الشاشة السوداء الخاصة

فرع معزول `nova-film-blackscreen-special` فقط. لا يُدمج في `nova-film` ولا `main` كما هو، ولا يُنشر على الموقع، ولا يغيّر OTA العامة.

- المشغّل الأصلي كامل التصميم والأزرار والمميزات، بسطح SurfaceView داخل NovaMedia3 لكل هاتف/لوحي أندرويد (التلفاز كما هو)، والتنزيلات المحلية SurfaceView أيضاً. قسم الأنيميشن WebView كما هو.
- OTA خاص بها فقط: قناة `film-blackscreen-special`، runtime `1.1.1-blackscreen-special`، endpoint `/api/ota-film-blackscreen/manifest`، حزمة خارج git في `/opt/nova-film-blackscreen-ota/ota-dist`، نشر بـ`scripts/publish-ota-film-blackscreen.sh` من هذا الفرع فقط. لا تستخدم `ota-nova-film.yml` أبداً لهذه النسخة.
- الإصدار `1.1.3-blackscreen`، versionCode 15، نفس الحزمة `com.nova.film` ونفس التوقيع، فتثبت فوق 1.1.2.
- زر التحديث لا يعرض APK العامة أبداً (يعيد السواد)؛ التحديث من قناتها الخاصة فقط.
- البناء من GitHub Actions على هذا الفرع، artifact اسمه `NovaFilm-BlackScreenSpecial-...`، بلا Release عام.
- ترتيب السيرفرات وعضويتها كما هي، وتنزيل VIP مخفي كما هو.
- تُرسل يدوياً فقط لمن لديه صوت وترجمة وصورة سوداء. زر اللقطة قد لا يلتقط إطار SurfaceView.
