import { useState, useEffect, lazy, Suspense, Component, ReactNode } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { Switch, Route, Router as WouterRouter, useLocation, useSearch } from "wouter";
import { Toaster } from "@/components/ui/toaster";
import { Header } from "@/components/layout/Header";
import { BottomNav } from "@/components/layout/BottomNav";
import { Sidebar } from "@/components/layout/Sidebar";
import { AuthProvider } from "@/lib/auth-context";
import { WebAppDownloadModal } from "@/components/WebAppDownloadModal";
import { pingWebAppPresence } from "@/lib/analytics";

class ErrorBoundary extends Component<{ children: ReactNode; resetKey?: string }, { hasError: boolean; lastKey?: string }> {
  constructor(props: { children: ReactNode; resetKey?: string }) {
    super(props);
    this.state = { hasError: false, lastKey: props.resetKey };
  }
  static getDerivedStateFromError() { return { hasError: true }; }
  static getDerivedStateFromProps(props: { resetKey?: string }, state: { hasError: boolean; lastKey?: string }) {
    if (props.resetKey !== state.lastKey) return { hasError: false, lastKey: props.resetKey };
    return null;
  }
  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error("[ErrorBoundary] React render crash:", error?.message, "\nStack:", error?.stack?.slice(0, 600), "\nComponent:", info?.componentStack?.slice(0, 400));
  }
  render() {
    if (this.state.hasError) {
      return (
        <div className="bg-[#09090B] min-h-screen flex flex-col items-center justify-center gap-5 text-white" dir="rtl">
          <div className="w-16 h-16 rounded-full bg-white/5 border border-white/10 flex items-center justify-center text-3xl">⚠</div>
          <div className="text-center">
            <p className="font-black font-['Cairo'] text-lg mb-1">حدث خطأ غير متوقع</p>
            <p className="text-white/35 text-sm font-['Cairo']">تعذّر تحميل الصفحة</p>
          </div>
          <button
            onClick={() => { this.setState({ hasError: false }); window.location.href = "/"; }}
            className="px-6 py-3 bg-primary rounded-2xl font-black font-['Cairo'] text-white text-sm active:scale-95 transition-transform">
            العودة للرئيسية
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

/* ── Route wrappers that remount components when search params change ── */
function WatchWrapper() {
  const search = useSearch();
  return <Watch key={search} />;
}
// AnimationWatchWrapper disabled — animation section hidden 2026-07-30
// function AnimationWatchWrapper() {
//   const search = useSearch();
//   return <AnimationWatch key={search} />;
// }
const Home               = lazy(() => import("@/pages/Home"));
const AnimeDetail        = lazy(() => import("@/pages/AnimeDetail"));
const Watch              = lazy(() => import("@/pages/Watch"));
const WatchById          = lazy(() => import("@/pages/WatchById"));
const Search             = lazy(() => import("@/pages/Search"));
const Schedule           = lazy(() => import("@/pages/Schedule"));
const Latest             = lazy(() => import("@/pages/Latest"));
const Library            = lazy(() => import("@/pages/Library"));
const WatchHistory       = lazy(() => import("@/pages/WatchHistory"));
const Browse             = lazy(() => import("@/pages/Browse"));
const Settings           = lazy(() => import("@/pages/Settings"));
const Profile            = lazy(() => import("@/pages/Profile"));
const NotFound           = lazy(() => import("@/pages/not-found"));
// Animation section hidden — disabled 2026-07-30
// const AnimationLibrary   = lazy(() => import("@/pages/AnimationLibrary"));
// const AnimationDetail    = lazy(() => import("@/pages/AnimationDetail"));
// const AnimationEpisodes  = lazy(() => import("@/pages/AnimationEpisodes"));
// const AnimationWatch     = lazy(() => import("@/pages/AnimationWatch"));
const DubbedLibrary      = lazy(() => import("@/pages/DubbedLibrary"));
const DubbedCombinedLibrary = lazy(() => import("@/pages/DubbedCombinedLibrary"));
const DubbedDetail       = lazy(() => import("@/pages/DubbedDetail"));
const DubbedWatch        = lazy(() => import("@/pages/DubbedWatch"));
const AwDubbedLibrary    = lazy(() => import("@/pages/AwDubbedLibrary"));
const AwDubbedDetail     = lazy(() => import("@/pages/AwDubbedDetail"));
const AwDubbedWatch      = lazy(() => import("@/pages/AwDubbedWatch"));
const StardimaTitle      = lazy(() => import("@/pages/StardimaTitle"));
const StardimaServers    = lazy(() => import("@/pages/StardimaServers"));
const StardimaWatch      = lazy(() => import("@/pages/StardimaWatch"));
const Updates            = lazy(() => import("@/pages/Updates"));
const AuthPage           = lazy(() => import("@/pages/Auth"));
const AuthCallback       = lazy(() => import("@/pages/AuthCallback"));
const TvActivate         = lazy(() => import("@/pages/TvActivate"));
const DownloadApp        = lazy(() => import("@/pages/DownloadApp"));
const DownloadFilm       = lazy(() => import("@/pages/DownloadFilm"));
const CommentsPage       = lazy(() => import("@/pages/Comments"));
const Subscription       = lazy(() => import("@/pages/Subscription"));
const EpisodeList        = lazy(() => import("@/pages/EpisodeList"));
const MangaAppOnly       = lazy(() => import("@/pages/MangaAppOnly"));
const Seasons            = lazy(() => import("@/pages/Seasons"));
const Stats              = lazy(() => import("@/pages/Stats"));
const Upcoming           = lazy(() => import("@/pages/Upcoming"));

function PageLoader() {
  return (
    <div className="bg-[#09090B] min-h-screen flex items-center justify-center">
      <div className="relative w-10 h-10">
        <div className="w-10 h-10 border-2 border-primary/20 rounded-full" />
        <div className="w-10 h-10 border-2 border-primary border-t-transparent rounded-full animate-spin absolute inset-0" />
      </div>
    </div>
  );
}

const NO_GLOBAL_HEADER = [
  "/download",
  "/app",
  "/film",
  "/watch",
  "/episodes/",
  "/anime/",
  "/settings",
  "/comments",
  "/profile",
  "/browse",
  "/search",
  "/latest",
  "/manga",
  "/seasons",
  "/stats",
  "/upcoming",
  "/dubbed",
  "/aw-dubbed",
  "/animation/",
  "/auth",
  "/tv",
  "/subscription",
  "/stardima/",
];

function applyTheme(t: string) {
  const root = document.documentElement;
  const normalized = t === "white" ? "white" : t === "black" || t === "dark" ? "black" : t;
  root.setAttribute("data-theme", normalized);
  if (normalized === "white") {
    root.style.setProperty("--bg-base", "#EEECE6");
    root.style.setProperty("--bg-surface", "#F5F3ED");
    root.style.setProperty("--bg-card", "#F7F5F0");
    root.style.setProperty("--text-main", "#202127");
  } else if (t === "amoled") {
    root.style.setProperty("--bg-base", "#000000");
    root.style.setProperty("--bg-card", "#0A0A0A");
    root.style.setProperty("--text-main", "#F3F4F6");
  } else if (t === "violet") {
    root.style.setProperty("--bg-base", "#0B0814");
    root.style.setProperty("--bg-card", "#130F1E");
    root.style.setProperty("--text-main", "#F3F4F6");
  } else if (t === "blue") {
    root.style.setProperty("--bg-base", "#0B1120");
    root.style.setProperty("--bg-card", "#0F1829");
    root.style.setProperty("--text-main", "#F3F4F6");
  } else if (t === "pink") {
    root.style.setProperty("--bg-base", "#130811");
    root.style.setProperty("--bg-card", "#1A0E15");
    root.style.setProperty("--text-main", "#F3F4F6");
  } else {
    root.style.setProperty("--bg-base", "#090A0C");
    root.style.setProperty("--bg-surface", "#111317");
    root.style.setProperty("--bg-card", "#14171C");
    root.style.setProperty("--text-main", "#F3F4F6");
  }
}

function StartPageRedirect() {
  const [location, navigate] = useLocation();
  useEffect(() => {
    pingWebAppPresence();
    const id = window.setInterval(() => {
      if (document.visibilityState === "visible") pingWebAppPresence();
    }, 120_000);
    const onVis = () => {
      if (document.visibilityState === "visible") pingWebAppPresence();
    };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, []);
  useEffect(() => {
    if (location === "/" || location === "") {
      const pref = localStorage.getItem("pref-startpage");
      if (pref === "browse") navigate("/browse");

      else if (pref === "library") navigate("/library");
    }
  }, []);
  return null;
}

function HistoryTracker() {
  const [location] = useLocation();
  useEffect(() => {
    const prev = sessionStorage.getItem("nova-current-path");
    if (prev && prev !== location) {
      sessionStorage.setItem("nova-prev-path", prev);
    }
    sessionStorage.setItem("nova-current-path", location);
  }, [location]);
  return null;
}

function resetScrollPositions() {
  const reset = (element: HTMLElement | Document) => {
    try {
      if ("scrollTo" in element && typeof element.scrollTo === "function") {
        element.scrollTo({ top: 0, left: 0, behavior: "auto" });
      } else if ("scrollTop" in element) {
        element.scrollTop = 0;
        if ("scrollLeft" in element) element.scrollLeft = 0;
      }
    } catch {
      if ("scrollTop" in element) element.scrollTop = 0;
    }
  };

  reset(window);
  reset(document.documentElement);
  reset(document.body);

  const mainContainers = document.querySelectorAll<HTMLElement>(
    "#app, #root, main, [data-scroll-container], .main-app-scroll",
  );
  mainContainers.forEach(reset);

  document.querySelectorAll<HTMLElement>("*").forEach((element) => {
    const style = window.getComputedStyle(element);
    if (/(auto|scroll)/i.test(style.overflowY)) reset(element);
  });
}

function ScrollToTop() {
  const [location] = useLocation();

  useEffect(() => {
    resetScrollPositions();
    const frame = requestAnimationFrame(resetScrollPositions);
    return () => cancelAnimationFrame(frame);
  }, [location]);

  return null;
}

function Router({ onMenuClick }: { onMenuClick: () => void }) {
  const [location] = useLocation();
  const hideHeader = NO_GLOBAL_HEADER.some(r => location.startsWith(r));

  return (
    <>
      <StartPageRedirect />
      <HistoryTracker />
      <ScrollToTop />
      {!hideHeader && <Header onMenuClick={onMenuClick} />}
      <ErrorBoundary resetKey={location}>
        <Suspense fallback={<PageLoader />}>
          <AnimatePresence mode="wait" initial={false}>
            <motion.div
              key={location}
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.12, ease: "easeOut" }}
            >
              <Switch>
                <Route path="/"                        component={Home} />
                <Route path="/anime/:id"               component={AnimeDetail} />
                <Route path="/watch/:id"               component={WatchById} />
                <Route path="/watch"                   component={WatchWrapper} />
                <Route path="/search"                  component={Search} />
                <Route path="/schedule"               component={Schedule} />
                <Route path="/latest"                 component={Latest} />
                <Route path="/seasons"                component={Seasons} />
                <Route path="/stats"                  component={Stats} />
                <Route path="/upcoming"               component={Upcoming} />
                {/* المانجا/المانهوا حصرياً في التطبيق — مسارات الويب القديمة تعرض رسالة التحميل فقط */}
                <Route path="/manga/:id/*rest"        component={MangaAppOnly} />
                <Route path="/manga/:id"              component={MangaAppOnly} />
                <Route path="/manga"                  component={MangaAppOnly} />
                <Route path="/library"                 component={Library} />
                <Route path="/history"                 component={WatchHistory} />
                <Route path="/browse"                  component={Browse} />
                <Route path="/updates"                 component={Updates} />
                <Route path="/settings"               component={Settings} />
                <Route path="/profile"                component={Profile} />
                <Route path="/auth/callback"           component={AuthCallback} />
                <Route path="/auth"                    component={AuthPage} />
                <Route path="/tv"                      component={TvActivate} />
                <Route path="/download"                component={DownloadApp} />
                <Route path="/app"                     component={DownloadApp} />
                <Route path="/film"                    component={DownloadFilm} />
                {/* Animation section hidden — disabled 2026-07-30 */}
                <Route path="/spacetoon"                       component={DubbedCombinedLibrary} />
                <Route path="/cartoon"                         component={DubbedCombinedLibrary} />
                <Route path="/animation"                       component={DubbedCombinedLibrary} />
                <Route path="/dubbed-anime/episodes/:slug"     component={DubbedCombinedLibrary} />
                <Route path="/dubbed-anime/:slug"              component={DubbedCombinedLibrary} />
                <Route path="/dubbed"                          component={DubbedCombinedLibrary} />
                <Route path="/dubbed/watch"                    component={DubbedWatch} />
                <Route path="/dubbed/:key"                     component={DubbedDetail} />
                <Route path="/aw-dubbed"                       component={DubbedCombinedLibrary} />
                <Route path="/aw-dubbed/watch"                 component={AwDubbedWatch} />
                <Route path="/aw-dubbed/:key"                  component={AwDubbedDetail} />
                <Route path="/stardima/title/:providerTitleId" component={StardimaTitle} />
                <Route path="/stardima/servers"                component={StardimaServers} />
                <Route path="/stardima/watch"                  component={StardimaWatch} />
                <Route path="/comments"                component={CommentsPage} />
                <Route path="/subscription"            component={Subscription} />
                <Route path="/episodes/:id"            component={EpisodeList} />
                <Route                                 component={NotFound} />
              </Switch>
            </motion.div>
          </AnimatePresence>
        </Suspense>
      </ErrorBoundary>
      <BottomNav />
      <Toaster />
    </>
  );
}

function App() {
  const [sidebarOpen, setSidebarOpen] = useState(false);

  useEffect(() => {
    const saved = localStorage.getItem("pref-theme") || "black";
    applyTheme(saved);
  }, []);

  return (
    <ErrorBoundary resetKey="root">
      <AuthProvider>
        <WouterRouter base={import.meta.env.BASE_URL.replace(/\/$/, "")}>
          <Router onMenuClick={() => setSidebarOpen(true)} />
          <Sidebar open={sidebarOpen} onClose={() => setSidebarOpen(false)} />
          <WebAppDownloadModal />
        </WouterRouter>
      </AuthProvider>
    </ErrorBoundary>
  );
}

export default App;
