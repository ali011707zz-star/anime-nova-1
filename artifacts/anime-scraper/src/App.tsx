import { Switch, Route, useLocation, Router as WouterRouter } from "wouter";
import { Suspense, lazy, useState, useEffect, Component, type ReactNode } from "react";
import { Toaster } from "@/components/ui/toaster";
import { Header } from "@/components/layout/Header";
import { BottomNav } from "@/components/layout/BottomNav";
import { Sidebar } from "@/components/layout/Sidebar";
import { Footer } from "@/components/layout/Footer";
import { AuthProvider } from "@/lib/auth-context";
import { AnimatePresence, motion } from "framer-motion";
import { pingWebAppPresence } from "@/lib/analytics";
import { WebAppDownloadModal } from "@/components/WebAppDownloadModal";
import { applyWebTheme, getSavedWebTheme } from "@/lib/webTheme.mjs";

const Home            = lazy(() => import("@/pages/Home"));
const AnimeDetail     = lazy(() => import("@/pages/AnimeDetail"));
const Watch           = lazy(() => import("@/pages/Watch"));
const WatchById       = lazy(() => import("@/pages/WatchById"));
const Search          = lazy(() => import("@/pages/Search"));
const Schedule        = lazy(() => import("@/pages/Schedule"));
const Latest          = lazy(() => import("@/pages/Latest"));
const Library         = lazy(() => import("@/pages/Library"));
const WatchHistory    = lazy(() => import("@/pages/WatchHistory"));
const Browse          = lazy(() => import("@/pages/Browse"));
const Settings        = lazy(() => import("@/pages/Settings"));
const Profile         = lazy(() => import("@/pages/Profile"));
const NotFound        = lazy(() => import("@/pages/not-found"));
const Updates         = lazy(() => import("@/pages/Updates"));
const AuthPage        = lazy(() => import("@/pages/Auth"));
const AuthCallback    = lazy(() => import("@/pages/AuthCallback"));
const TvActivate      = lazy(() => import("@/pages/TvActivate"));
const DownloadApp     = lazy(() => import("@/pages/DownloadApp"));
const DownloadFilm    = lazy(() => import("@/pages/DownloadFilm"));
const CommentsPage    = lazy(() => import("@/pages/Comments"));
const Subscription    = lazy(() => import("@/pages/Subscription"));
const EpisodeList     = lazy(() => import("@/pages/EpisodeList"));
const AppOnlySection  = lazy(() => import("@/pages/AppOnlySection"));
const Seasons         = lazy(() => import("@/pages/Seasons"));
const Stats           = lazy(() => import("@/pages/Stats"));
const Upcoming        = lazy(() => import("@/pages/Upcoming"));

function WatchWrapper() {
  const [searchKey, setSearchKey] = useState(() => window.location.search);
  const [location] = useLocation();
  useEffect(() => {
    setSearchKey(window.location.search);
  }, [location]);
  useEffect(() => {
    const onPop = () => setSearchKey(window.location.search);
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
  return <Watch key={searchKey} />;
}

class ErrorBoundary extends Component<
  { children: ReactNode; resetKey?: string },
  { hasError: boolean; error: string }
> {
  constructor(props: any) {
    super(props);
    this.state = { hasError: false, error: "" };
  }
  static getDerivedStateFromError(error: Error) {
    return { hasError: true, error: error.message || "خطأ غير متوقع" };
  }
  componentDidUpdate(prevProps: { resetKey?: string }) {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false, error: "" });
    }
  }
  render() {
    if (this.state.hasError) {
      return (
        <div
          className="min-h-[70vh] flex flex-col items-center justify-center p-6 text-center gap-4"
          style={{ backgroundColor: "var(--bg-base)", color: "var(--text-main)" }}
          dir="rtl"
        >
          <p className="font-extrabold text-lg">حدث خطأ أثناء تحميل الصفحة</p>
          <p className="text-xs max-w-sm" style={{ color: "var(--text-muted)" }}>
            {this.state.error}
          </p>
          <div className="flex gap-3">
            <button
              type="button"
              onClick={() => {
                this.setState({ hasError: false, error: "" });
                window.location.reload();
              }}
              className="px-5 py-2.5 rounded-xl font-bold text-sm nova-btn-primary"
            >
              إعادة المحاولة
            </button>
            <button
              type="button"
              onClick={() => {
                this.setState({ hasError: false, error: "" });
                window.location.href = "/";
              }}
              className="px-5 py-2.5 rounded-xl font-bold text-sm border"
              style={{
                backgroundColor: "var(--bg-card)",
                borderColor: "var(--border-subtle)",
                color: "var(--text-main)",
              }}
            >
              الرئيسية
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

function PageLoader() {
  return (
    <div
      className="min-h-[65vh] flex items-center justify-center"
      style={{ backgroundColor: "var(--bg-base)" }}
    >
      <div className="relative w-9 h-9">
        <div
          className="w-9 h-9 border-2 rounded-full opacity-20"
          style={{ borderColor: "var(--accent-primary)" }}
        />
        <div
          className="w-9 h-9 border-2 border-t-transparent rounded-full animate-spin absolute inset-0"
          style={{ borderColor: "var(--accent-primary)", borderTopColor: "transparent" }}
        />
      </div>
    </div>
  );
}

const NO_GLOBAL_HEADER = ["/watch", "/comments", "/auth", "/tv", "/film", "/app", "/download"];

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

function ScrollToTop() {
  const [location] = useLocation();
  useEffect(() => {
    window.scrollTo({ top: 0, left: 0, behavior: "auto" });
  }, [location]);
  return null;
}

function Router({ onMenuClick }: { onMenuClick: () => void }) {
  const [location] = useLocation();
  const hideHeader = NO_GLOBAL_HEADER.some((r) => location.startsWith(r));

  return (
    <div className="min-h-screen flex flex-col" style={{ backgroundColor: "var(--bg-base)" }}>
      <StartPageRedirect />
      <HistoryTracker />
      <ScrollToTop />
      {!hideHeader && <Header onMenuClick={onMenuClick} />}
      <div className="flex-1">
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
                  <Route path="/" component={Home} />
                  <Route path="/anime/:id" component={AnimeDetail} />
                  <Route path="/watch/:id" component={WatchById} />
                  <Route path="/watch" component={WatchWrapper} />
                  <Route path="/search" component={Search} />
                  <Route path="/schedule" component={Schedule} />
                  <Route path="/latest" component={Latest} />
                  <Route path="/seasons" component={Seasons} />
                  <Route path="/stats" component={Stats} />
                  <Route path="/upcoming" component={Upcoming} />
                  <Route path="/library" component={Library} />
                  <Route path="/history" component={WatchHistory} />
                  <Route path="/browse" component={Browse} />
                  <Route path="/updates" component={Updates} />
                  <Route path="/settings" component={Settings} />
                  <Route path="/profile" component={Profile} />
                  <Route path="/auth/callback" component={AuthCallback} />
                  <Route path="/auth" component={AuthPage} />
                  <Route path="/tv" component={TvActivate} />
                  <Route path="/download">{() => <DownloadApp />}</Route>
                  <Route path="/app">{() => <DownloadApp />}</Route>
                  <Route path="/film" component={DownloadFilm} />
                  <Route path="/comments" component={CommentsPage} />
                  <Route path="/subscription" component={Subscription} />
                  <Route path="/episodes/:id" component={EpisodeList} />

                  {/* المانجا والمانهوا — حصري للتطبيق */}
                  <Route path="/manga/:id/*rest">{() => <AppOnlySection forcedCategory="manga" />}</Route>
                  <Route path="/manga/:id">{() => <AppOnlySection forcedCategory="manga" />}</Route>
                  <Route path="/manga">{() => <AppOnlySection forcedCategory="manga" />}</Route>

                  {/* جميع أقسام الكرتون وسبيستون والأنيميشن — حصري للتطبيق */}
                  <Route path="/spacetoon">{() => <AppOnlySection forcedCategory="spacetoon" />}</Route>
                  <Route path="/animation">{() => <AppOnlySection forcedCategory="animation" />}</Route>
                  <Route path="/cartoon">{() => <AppOnlySection forcedCategory="cartoon" />}</Route>
                  <Route path="/dubbed-anime/episodes/:slug">{() => <AppOnlySection forcedCategory="cartoon" />}</Route>
                  <Route path="/dubbed-anime/:slug">{() => <AppOnlySection forcedCategory="cartoon" />}</Route>
                  <Route path="/dubbed/watch">{() => <AppOnlySection forcedCategory="cartoon" />}</Route>
                  <Route path="/dubbed/:key">{() => <AppOnlySection forcedCategory="cartoon" />}</Route>
                  <Route path="/dubbed">{() => <AppOnlySection forcedCategory="cartoon" />}</Route>
                  <Route path="/aw-dubbed/watch">{() => <AppOnlySection forcedCategory="cartoon" />}</Route>
                  <Route path="/aw-dubbed/:key">{() => <AppOnlySection forcedCategory="cartoon" />}</Route>
                  <Route path="/aw-dubbed">{() => <AppOnlySection forcedCategory="cartoon" />}</Route>
                  <Route path="/stardima/title/:providerTitleId">{() => <AppOnlySection forcedCategory="cartoon" />}</Route>
                  <Route path="/stardima/servers">{() => <AppOnlySection forcedCategory="cartoon" />}</Route>
                  <Route path="/stardima/watch">{() => <AppOnlySection forcedCategory="cartoon" />}</Route>

                  <Route component={NotFound} />
                </Switch>
              </motion.div>
            </AnimatePresence>
          </Suspense>
        </ErrorBoundary>
      </div>
      <Footer />
      <BottomNav />
      <Toaster />
    </div>
  );
}

function App() {
  const [sidebarOpen, setSidebarOpen] = useState(false);

  useEffect(() => {
    applyWebTheme(getSavedWebTheme());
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
