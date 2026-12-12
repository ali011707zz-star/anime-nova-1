import SEO from "@/components/SEO";
import React from "react";
import { Download, Tv, Smartphone, Film, WifiOff, ListVideo, Subtitles } from "lucide-react";

const FILM_VERSION = "1.1.1";
const FILM_APK_URL = `/nova-film.apk?v=${FILM_VERSION}`;
// يُملأ بعد إنشاء كود Downloader الخاص بنوفا فيلم وتجربته على التلفاز
const FILM_DOWNLOADER_CODE = "";

export default function DownloadFilm() {
  return (
    <div dir="rtl" className="min-h-screen bg-[#09090B] text-white">
      <SEO
        title="تحميل تطبيق نوفا فيلم APK للأندرويد و TV | Nova Film"
        description="حمّل تطبيق نوفا فيلم الرسمي (Nova Film APK v1.1.1) للأندرويد وAndroid TV لمشاهدة الأفلام والدراما الكورية والتركية والعربية والأنيميشن بترجمة عربية."
        imageAlt="تحميل تطبيق نوفا فيلم Nova Film APK الرسمي للأندرويد و Android TV"
        path="/film"
      />
      <main className="mx-auto max-w-3xl px-5 py-14 text-center">
        <div className="mx-auto mb-6 flex h-20 w-20 items-center justify-center rounded-3xl bg-violet-600/20 text-violet-300">
          <Film size={42} />
        </div>
        <h1 className="text-3xl font-extrabold leading-snug sm:text-4xl">
          Nova Film — أفلام ودراما وأنيميشن في تطبيق واحد
        </h1>
        <p className="mx-auto mt-4 max-w-xl text-base leading-8 text-zinc-300">
          شاهد الأفلام والمسلسلات والدراما الكورية والتركية والعربية والأنيميشن،
          بترجمة عربية، وقوائمك الخاصة، وتنزيل للمشاهدة دون اتصال، ودعم للتلفاز.
        </p>

        <a
          href={FILM_APK_URL}
          className="mt-8 inline-flex items-center gap-2 rounded-2xl bg-violet-600 px-8 py-4 text-lg font-bold text-white transition hover:bg-violet-500"
        >
          <Download size={22} />
          تحميل التطبيق — الإصدار {FILM_VERSION}
        </a>
        <p className="mt-3 text-sm text-zinc-400">أندرويد وAndroid TV · ملف APK مباشر</p>

        <section className="mt-12 grid gap-4 text-right sm:grid-cols-2">
          <div className="rounded-2xl border border-white/10 bg-white/5 p-5">
            <Smartphone className="mb-2 text-violet-300" />
            <h2 className="font-bold">على الهاتف</h2>
            <p className="mt-1 text-sm leading-7 text-zinc-300">
              حمّل ملف APK من الزر أعلاه ثم ثبّته، واسمح بالتثبيت من المتصفح إن طلب الهاتف ذلك.
            </p>
          </div>
          <div className="rounded-2xl border border-white/10 bg-white/5 p-5">
            <Tv className="mb-2 text-violet-300" />
            <h2 className="font-bold">على التلفاز</h2>
            {FILM_DOWNLOADER_CODE ? (
              <p className="mt-1 text-sm leading-7 text-zinc-300">
                افتح تطبيق Downloader على التلفاز وأدخل الكود{" "}
                <span dir="ltr" className="font-mono font-bold text-white">{FILM_DOWNLOADER_CODE}</span>{" "}
                ثم ثبّت التطبيق.
              </p>
            ) : (
              <p className="mt-1 text-sm leading-7 text-zinc-300">
                افتح تطبيق Downloader على التلفاز وأدخل رابط التحميل{" "}
                <span dir="ltr" className="font-mono text-white">anime-nova.top/nova-film.apk</span>{" "}
                ثم ثبّت التطبيق. كود Downloader الخاص بنوفا فيلم يُضاف هنا قريباً.
              </p>
            )}
          </div>
          <div className="rounded-2xl border border-white/10 bg-white/5 p-5">
            <Subtitles className="mb-2 text-violet-300" />
            <h2 className="font-bold">ترجمة عربية</h2>
            <p className="mt-1 text-sm leading-7 text-zinc-300">
              دراما كورية وتركية وعربية وأفلام وأنيميشن بترجمة عربية وسيرفرات متعددة.
            </p>
          </div>
          <div className="rounded-2xl border border-white/10 bg-white/5 p-5">
            <WifiOff className="mb-2 text-violet-300" />
            <h2 className="font-bold">تنزيل وقوائم</h2>
            <p className="mt-1 text-sm leading-7 text-zinc-300">
              <ListVideo className="ml-1 inline" size={16} />
              نزّل للمشاهدة دون اتصال، وأنشئ قوائمك الخاصة وتابع من حيث توقفت.
            </p>
          </div>
        </section>

        <footer className="mt-12 text-sm text-zinc-500">
          نوفا فيلم تطبيق مستقل بحساب خاص به، منفصل عن حساب أنمي نوفا.
        </footer>
      </main>
    </div>
  );
}
