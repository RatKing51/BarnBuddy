import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { BrowserRouter as Router, Link, Navigate, Routes, Route, useLocation } from "react-router";
import Navbar from "./components/Navbar";
import Contact from "./pages/Contact";
import HelpCenter from "./pages/HelpCenter";
import PrivateRoute from "./routes/PrivateRoute";
import PremiumRoute from "./routes/PremiumRoute";
import AdvisorRoute from "./routes/AdvisorRoute";
import "./styles/notifications.css";
import { Slide, ToastContainer } from "react-toastify";
import { LoadingSpinner, PageLoadingBar } from "./components/LoadingSpinner";
import { getSiteContent } from "./api/siteContent";
import { defaultSiteContent } from "./data/siteContent";
import { useAuth } from "./context/AuthContext";
import { ADMIN_CLERK_USER_IDS, ADMIN_EMAILS } from "./config/env";
import Seo from "./seo/Seo";

const DOCS_URL = "https://doc.barnbuddy.pro";
const ANNOUNCEMENT_EVENT = "barnbuddy:announcement-updated";
const MAINTENANCE_EVENT = "barnbuddy:maintenance-updated";
const Login = lazy(() => import("./pages/Login"));
const Landing = lazy(() => import("./pages/Landing"));
const SwitchToBarnBuddy = lazy(() => import("./pages/SwitchToBarnBuddy"));
const FfaLivestockRecords = lazy(() => import("./pages/FfaLivestockRecords"));
const SignUp = lazy(() => import("./pages/SignUp"));
const Dashboard = lazy(() => import("./pages/Dashboard"));
const FfaProjects = lazy(() => import("./pages/FfaProjects"));
const Onboarding = lazy(() => import("./pages/Onboarding"));
const Pricing = lazy(() => import("./pages/Pricing"));
const About = lazy(() => import("./pages/AboutUs"));
const HerdSettings = lazy(() => import("./pages/HerdSettings"));
const AccountSettings = lazy(() => import("./pages/AccountSettings"));
const SettingsImportAssistant = lazy(() => import("./pages/SettingsImportAssistant"));
const TOSandPP = lazy(() => import("./pages/TOSandPP"));
const News = lazy(() => import("./pages/News"));
const Status = lazy(() => import("./pages/Status"));
const AdminContent = lazy(() => import("./pages/AdminContent"));
const AdvisorDashboard = lazy(() => import("./pages/AdvisorDashboard"));
const announcementStyles = {
  blue: {
    shell: "border-sky-300/20 bg-[#0f2650]",
    label: "text-sky-200",
    button: "bg-sky-400 text-[#07111f] hover:bg-sky-300",
  },
  green: {
    shell: "border-emerald-300/20 bg-[#123326]",
    label: "text-emerald-200",
    button: "bg-emerald-300 text-[#07111f] hover:bg-emerald-200",
  },
  yellow: {
    shell: "border-amber-300/25 bg-[#3b2d0a]",
    label: "text-amber-200",
    button: "bg-amber-300 text-[#171001] hover:bg-amber-200",
  },
  red: {
    shell: "border-red-300/25 bg-[#3b1218]",
    label: "text-red-100",
    button: "bg-red-200 text-[#2a0509] hover:bg-red-100",
  },
};

function DocsRedirect() {
  useEffect(() => {
    window.location.replace(DOCS_URL);
  }, []);

  return (
    <main className="grid min-h-screen place-items-center bg-[#0b1730] px-4 text-center text-white">
      <div>
        <p className="text-sm font-semibold uppercase tracking-[0.18em] text-blue-300">BarnBuddy Docs</p>
        <h1 className="mt-3 text-3xl font-semibold">Opening documentation...</h1>
        <p className="mt-3 text-white/70">
          If you are not redirected, <a className="text-blue-300 underline" href={DOCS_URL}>open the docs</a>.
        </p>
      </div>
    </main>
  );
}

function NotFound() {
  return (
    <main className="grid min-h-[70vh] place-items-center bg-[#0b1730] px-4 text-center text-white">
      <div className="max-w-lg">
        <p className="text-sm font-semibold uppercase tracking-[0.18em] text-blue-300">404</p>
        <h1 className="mt-3 text-4xl font-semibold">Page not found</h1>
        <p className="mt-4 text-white/70">Check the address or head back to BarnBuddy to find your page.</p>
        <Link className="mt-6 inline-flex rounded-lg bg-blue-500 px-5 py-3 font-semibold hover:bg-blue-400" to="/">
          Return home
        </Link>
      </div>
    </main>
  );
}

function LegacyLegalRedirect() {
  const location = useLocation();
  return <Navigate replace to={location.hash === "#pp" ? "/privacy" : "/terms"} />;
}

const christmasStart = Date.parse("2026-12-24T00:00:00-06:00");
const christmasEnd = Date.parse("2027-01-01T00:00:00-06:00");
const christmasCode = "CHRISTMAS50";

function ChristmasOffer({ pricing }) {
  const [now, setNow] = useState(Date.now);
  const [copyLabel, setCopyLabel] = useState("Copy code");

  useEffect(() => {
    const boundary = now < christmasStart ? christmasStart : christmasEnd;
    if (now >= christmasEnd) return undefined;

    const refresh = () => setNow(Date.now());
    const timer = window.setTimeout(refresh, Math.min(boundary - now, 2147483647));
    window.addEventListener("pageshow", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("pageshow", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [now]);

  if (now < christmasStart || now >= christmasEnd) return null;

  async function copyCode() {
    try {
      await navigator.clipboard.writeText(christmasCode);
      setCopyLabel("Copied!");
    } catch {
      setCopyLabel("Select the code to copy it");
    }
  }

  return (
    <aside aria-label="Christmas offer" className="border-b border-blue-300/25 bg-[#0f2650] px-4 py-3 text-white">
      <div className="mx-auto flex max-w-6xl flex-col items-center justify-center gap-3 text-center md:flex-row md:gap-6 md:text-left">
        <div className="min-w-0">
          <p className="text-base font-semibold leading-snug">
            Christmas offer · 50% off your first two paid months of BarnBuddy Premium
          </p>
          <p className="mt-1 text-sm leading-5 text-blue-100">
            New subscribers only. $2.50/month for two months, then $5/month. Redeem by Dec 31, 11:59 PM CT.
          </p>
          {pricing && (
            <p className="mt-1 text-sm leading-5 text-white">
              Turn off “Billed annually” and enter the code at checkout. Check the discount before subscribing.
            </p>
          )}
        </div>
        <div className="flex shrink-0 flex-wrap items-center justify-center gap-3">
          <code className="select-all rounded-md border border-dashed border-blue-300/60 px-3 py-2 text-base font-bold tracking-wide text-white">{christmasCode}</code>
          {pricing ? (
            <button type="button" onClick={copyCode} aria-live="polite" className="min-h-11 rounded-lg bg-white px-4 py-2 text-sm font-semibold text-[#101d42] hover:bg-blue-100 focus-visible:outline focus-visible:outline-offset-4">
              {copyLabel}
            </button>
          ) : (
            <Link to="/pricing" className="inline-flex min-h-11 items-center rounded-lg bg-white px-4 py-2 text-sm font-semibold text-[#101d42] hover:bg-blue-100 focus-visible:outline focus-visible:outline-offset-4">
              View offer
            </Link>
          )}
        </div>
      </div>
    </aside>
  );
}

function AppContent() {
  const location = useLocation();
  const { user, subscription } = useAuth();
  const [pageLoading, setPageLoading] = useState(false);
  const [announcement, setAnnouncement] = useState(defaultSiteContent.announcement);
  const [maintenance, setMaintenance] = useState(defaultSiteContent.maintenance);
  const mainContentRef = useRef(null);
  const hiddenPaths = ["/dashboard", "/admin", "/advisor", "/settings/herd", "/settings/account", "/settings/import-assistant"];
  const showShell = !hiddenPaths.some(
    (path) => location.pathname === path || location.pathname.startsWith(`${path}/`)
  );
  const maintenanceAllowedPaths = ["/admin", "/login"];
  const showMaintenance = Boolean(
    maintenance?.enabled &&
      !maintenanceAllowedPaths.some((path) => location.pathname === path || location.pathname.startsWith(`${path}/`))
  );
  const primaryEmail = user?.primaryEmailAddress?.emailAddress?.toLowerCase() || "";
  const isAdmin = Boolean(
    user &&
      ((primaryEmail && ADMIN_EMAILS.includes(primaryEmail)) ||
        (user?.id && ADMIN_CLERK_USER_IDS.includes(user.id)))
  );
  const announcementAudience = announcement?.targetAudience || "all";
  const announcementMatchesAudience =
    announcementAudience === "all" ||
    (announcementAudience === "free" && !subscription?.isPremium && !isAdmin) ||
    (announcementAudience === "premium" && subscription?.isPremium) ||
    (announcementAudience === "admins" && isAdmin);
  const showAnnouncement = showShell && announcement?.enabled && announcementMatchesAudience && (announcement.title || announcement.message);
  const announcementStyle = announcementStyles[announcement?.tone] || announcementStyles.blue;

  useEffect(() => {
    const workspace = mainContentRef.current;
    const viewport = window.visualViewport;
    if (showShell || showMaintenance || !workspace || !viewport) return undefined;

    const clearViewport = () => {
      workspace.removeAttribute("data-keyboard-open");
      workspace.style.removeProperty("--bb-visible-height");
      workspace.style.removeProperty("--bb-visible-top");
    };
    const updateViewport = () => {
      // Mobile keyboards may resize the visual viewport while leaving the layout viewport intact.
      if (viewport.scale !== 1 || document.documentElement.clientHeight - viewport.height < 120) {
        clearViewport();
        return;
      }
      workspace.setAttribute("data-keyboard-open", "");
      workspace.style.setProperty("--bb-visible-height", `${viewport.height}px`);
      workspace.style.setProperty("--bb-visible-top", `${viewport.offsetTop}px`);
    };

    updateViewport();
    viewport.addEventListener("resize", updateViewport);
    viewport.addEventListener("scroll", updateViewport);
    return () => {
      viewport.removeEventListener("resize", updateViewport);
      viewport.removeEventListener("scroll", updateViewport);
      clearViewport();
    };
  }, [showMaintenance, showShell]);

  useEffect(() => {
    const target = location.hash ? document.getElementById(location.hash.slice(1)) : null;
    if (target) {
      const unhandled = window.dispatchEvent(new CustomEvent('barnbuddy:scroll-to', {
        cancelable: true, detail: { id: target.id },
      }));
      if (unhandled) target.scrollIntoView({ block: "start", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
    }
    else window.scrollTo({ top: 0, left: 0, behavior: "instant" });
  }, [location.pathname, location.hash, location.key]);

  function skipToMainContent(event) {
    event.preventDefault();
    const mainContent = document.getElementById("main-content");
    mainContent?.scrollIntoView({ block: "start" });
    window.requestAnimationFrame(() => mainContent?.focus());
  }

  useEffect(() => {
    let cancelled = false;

    async function loadAnnouncement() {
      try {
        const content = await getSiteContent();
        if (!cancelled && content.announcement) {
          setAnnouncement({ ...defaultSiteContent.announcement, ...content.announcement });
        }
        if (!cancelled && content.maintenance) {
          setMaintenance({ ...defaultSiteContent.maintenance, ...content.maintenance });
        }
      } catch (err) {
        console.warn("Using bundled announcement content:", err.message);
      }
    }

    loadAnnouncement();

    function handleAnnouncementUpdate(event) {
      setAnnouncement({ ...defaultSiteContent.announcement, ...(event.detail || {}) });
    }

    function handleMaintenanceUpdate(event) {
      setMaintenance({ ...defaultSiteContent.maintenance, ...(event.detail || {}) });
    }

    function handleStorage(event) {
      if (![ANNOUNCEMENT_EVENT, MAINTENANCE_EVENT].includes(event.key) || !event.newValue) return;
      try {
        const value = JSON.parse(event.newValue);
        if (event.key === ANNOUNCEMENT_EVENT) {
          setAnnouncement({ ...defaultSiteContent.announcement, ...value });
        } else {
          setMaintenance({ ...defaultSiteContent.maintenance, ...value });
        }
      } catch (err) {
        console.warn("Failed to read site content update:", err.message);
      }
    }

    window.addEventListener(ANNOUNCEMENT_EVENT, handleAnnouncementUpdate);
    window.addEventListener(MAINTENANCE_EVENT, handleMaintenanceUpdate);
    window.addEventListener("storage", handleStorage);

    return () => {
      cancelled = true;
      window.removeEventListener(ANNOUNCEMENT_EVENT, handleAnnouncementUpdate);
      window.removeEventListener(MAINTENANCE_EVENT, handleMaintenanceUpdate);
      window.removeEventListener("storage", handleStorage);
    };
  }, []);

  useEffect(() => {
    if (location.pathname.startsWith("/login") || location.pathname.startsWith("/signup")) {
      setPageLoading(false);
      return undefined;
    }

    setPageLoading(true);
    const timer = window.setTimeout(() => setPageLoading(false), 250);
    return () => window.clearTimeout(timer);
  }, [location.pathname]);

  return (
    <>
      {!/^\/news\/[^/]+\/?$/.test(location.pathname) && <Seo />}
      <a className="skip-link" href="#main-content" onClick={skipToMainContent}>Skip to main content</a>
      <PageLoadingBar active={pageLoading} />
      <ToastContainer className="bb-notifications" transition={Slide} autoClose={2600} position="top-right" theme="dark" newestOnTop closeOnClick />
      {showMaintenance ? (
        <main id="main-content" tabIndex="-1" className="grid min-h-screen place-items-center bg-[#07111f] px-4 text-center text-white">
          <section className="w-full max-w-3xl rounded-lg border border-sky-300/20 bg-[#0f2650] p-8 shadow-2xl shadow-black/30 sm:p-10">
            <p className="text-sm font-semibold uppercase tracking-[0.18em] text-sky-200">Maintenance Mode</p>
            <h1 className="mt-4 text-4xl font-semibold leading-tight sm:text-5xl">
              {maintenance.title || defaultSiteContent.maintenance.title}
            </h1>
            <p className="mx-auto mt-5 max-w-2xl text-lg leading-relaxed text-white/78">
              {maintenance.message || defaultSiteContent.maintenance.message}
            </p>
            {maintenance.estimatedReturn && (
              <p className="mt-6 rounded-md border border-white/10 bg-white/8 px-4 py-3 text-sm font-semibold text-sky-100">
                Expected back: {maintenance.estimatedReturn}
              </p>
            )}
          </section>
        </main>
      ) : (
      <>
      {showShell && <Navbar />}
      {!subscription?.isPremium && /^\/(pricing\/?)?$/.test(location.pathname) && (
        <ChristmasOffer pricing={location.pathname !== "/"} />
      )}
      {showAnnouncement && (
        <section aria-live="polite" aria-atomic="true" className={`border-b px-4 py-3 text-white shadow-lg shadow-black/15 sm:py-4 ${announcementStyle.shell}`}>
          <div className="mx-auto flex max-w-7xl flex-col gap-4 md:flex-row md:items-center md:justify-between">
            <div className="max-w-4xl">
              {announcement.title && (
                <p className={`text-sm font-semibold uppercase tracking-[0.18em] ${announcementStyle.label}`}>
                  {announcement.title}
                </p>
              )}
              <p className="mt-1 text-base font-semibold leading-snug sm:text-lg">
                {announcement.message}
              </p>
            </div>
            {announcement.linkText && announcement.linkUrl && (
              <a className={`inline-flex w-fit items-center justify-center rounded-md px-5 py-3 text-sm font-semibold transition ${announcementStyle.button}`} href={announcement.linkUrl}>
                {announcement.linkText}
              </a>
            )}
          </div>
        </section>
      )}
      <div ref={mainContentRef} id="main-content" className={showShell ? "bb-public" : "bb-workspace"} tabIndex="-1">
      <Suspense fallback={(
        <main className="grid min-h-[70vh] place-items-center bg-[#0b1730] text-white">
          <LoadingSpinner label="Loading page..." />
        </main>
      )}>
      <Routes>
        <Route path="/" element={<Landing />} />
        <Route path="/switch-to-barnbuddy" element={<SwitchToBarnBuddy />} />
        <Route path="/ffa-livestock-records" element={<FfaLivestockRecords />} />
        <Route path="/login/*" element={<Login />} />
        <Route path="/signup/*" element={<SignUp />} />
        <Route path="/aboutus" element={<About />} />
        <Route path="/pricing" element={<Pricing />} />
        <Route path="/terms" element={<TOSandPP documentType="terms" />} />
        <Route path="/privacy" element={<TOSandPP documentType="privacy" />} />
        <Route path="/refunds" element={<TOSandPP documentType="refunds" />} />
        <Route path="/cancellation" element={<TOSandPP documentType="cancellation" />} />
        <Route path="/cookies" element={<TOSandPP documentType="cookies" />} />
        <Route path="/data-retention" element={<TOSandPP documentType="data-retention" />} />
        <Route path="/accessibility" element={<TOSandPP documentType="accessibility" />} />
        <Route path="/security" element={<TOSandPP documentType="security" />} />
        <Route path="/termsofserviceandprivacypolicy" element={<LegacyLegalRedirect />} />
        <Route path="/news/:postId?" element={<News />} />
        <Route path="/contact" element={<Contact />} />
        <Route path="/help" element={<HelpCenter />} />
        <Route path="/status" element={<Status />} />
        <Route path="/docs" element={<DocsRedirect />} />

        <Route element={<PrivateRoute />}>
          <Route path="/dashboard/onboarding" element={<Onboarding />} />
          <Route path="/dashboard" element={<Dashboard />} />
          <Route path="/dashboard/animals" element={<Dashboard />} />
          <Route path="/dashboard/animal/:animalId" element={<Dashboard />} />
          <Route element={<PremiumRoute />}>
            <Route path="/dashboard/ffa-projects" element={<FfaProjects />} />
          </Route>
          <Route path="/admin" element={<AdminContent />} />
          <Route element={<AdvisorRoute />}>
            <Route path="/advisor" element={<AdvisorDashboard />} />
          </Route>
          <Route path="/settings/account" element={<AccountSettings />} />
          <Route path="/settings/import-assistant" element={<SettingsImportAssistant />} />
          <Route path="/settings/herd" element={<HerdSettings />} />
        </Route>
        <Route path="*" element={<NotFound />} />
      </Routes>
      </Suspense>
      </div>
      </>
      )}
    </>
  );
}

export default function App() {
  return (
    <Router>
      <AppContent />
    </Router>
  );
}
