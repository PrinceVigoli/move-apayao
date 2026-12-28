import { lazy, Suspense, useEffect } from 'react';
import { Route, Switch, Router as WouterRouter, useLocation } from 'wouter';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Toaster } from '@/components/ui/toaster';
import { TooltipProvider } from '@/components/ui/tooltip';

import { PageGuard } from '@/components/page-guard';
import { Shell } from '@/components/shell';
import { FullScreenLoading } from '@/components/query-state';
import { AuthProvider, useAuth } from '@/lib/auth-context';
import { canOpenPath, homePathFor, loginPathFor, normalisePath } from '@/lib/admin-access';
import { SOS_LIST_PATH, sosDetailId } from '@/lib/sos';

const Overview = lazy(() => import('@/pages/index'));
const Trips = lazy(() => import('@/pages/trips'));
const Drivers = lazy(() => import('@/pages/drivers'));
const ShiftChecks = lazy(() => import('@/pages/shift-checks'));
const Wellness = lazy(() => import('@/pages/wellness'));
const FleetMap = lazy(() => import('@/pages/fleet-map'));
const Trackers = lazy(() => import('@/pages/trackers'));
const Incidents = lazy(() => import('@/pages/incidents'));
const SosAlerts = lazy(() => import('@/pages/sos-alerts'));
const SosDetail = lazy(() => import('@/pages/sos-detail'));
const Feedback = lazy(() => import('@/pages/feedback'));
const AccountDeletion = lazy(() => import('@/pages/account-deletion'));
const Analytics = lazy(() => import('@/pages/analytics'));
const Reports = lazy(() => import('@/pages/reports'));
const Environment = lazy(() => import('@/pages/environment'));
const Subscriptions = lazy(() => import('@/pages/subscriptions'));
const Loops = lazy(() => import('@/pages/loops'));
const EtrikeRoutes = lazy(() => import('@/pages/etrike-routes'));
const ChargingStations = lazy(() => import('@/pages/charging-stations'));
const Terminals = lazy(() => import('@/pages/terminals'));
const Places = lazy(() => import('@/pages/places'));
const Users = lazy(() => import('@/pages/users'));
const AuditLogs = lazy(() => import('@/pages/audit-logs'));
const FarePolicy = lazy(() => import('@/pages/fare-policy'));
const OfficePhone = lazy(() => import('@/pages/office-phone'));
const GisIntelligence = lazy(() => import('@/pages/gis-intelligence'));
const DriverDetail = lazy(() => import('@/pages/driver-detail'));
const NotFound = lazy(() => import('@/pages/not-found'));
const NotAvailable = lazy(() => import('@/pages/not-available'));
const Login = lazy(() => import('@/pages/login'));

// Everything is asked and sent also while the browser thinks that there is no
// internet: a page then says that it can't be loaded and comes back by itself,
// and a change fails at once. The other way a page shows nothing at all, and a
// deletion could be carried out hours later, when nobody thinks of it any more.
const queryClient = new QueryClient({
  defaultOptions: {
    queries: { networkMode: 'always', refetchOnReconnect: true },
    mutations: { networkMode: 'always' },
  },
});

function ProtectedApp() {
  const { isAuthenticated, isLoading, user } = useAuth();
  const [location, navigate] = useLocation();

  useEffect(() => {
    if (!isLoading && !isAuthenticated) {
      // Keep an SOS deep link (e.g. from a push) across sign-in. Other pages
      // start from home, so the next account isn't dropped onto the last
      // account's page after a sign-out.
      const keep = normalisePath(location) === SOS_LIST_PATH || sosDetailId(location) !== null;
      navigate(keep ? loginPathFor(location) : '/login');
    }
  }, [isLoading, isAuthenticated, navigate, location]);

  useEffect(() => {
    if (!isLoading && isAuthenticated && user?.role === 'developer' && location !== '/gis-intelligence') {
      navigate('/gis-intelligence');
    }
    // A municipal admin has no Overview; "/" (where sign-in lands) goes to Drivers.
    if (!isLoading && isAuthenticated && user?.role === 'municipal_admin' && normalisePath(location) === '/') {
      navigate(homePathFor('municipal_admin'), { replace: true });
    }
  }, [isLoading, isAuthenticated, user?.role, location, navigate]);

  if (isLoading) {
    return <FullScreenLoading label="Checking your session" />;
  }

  if (!isAuthenticated) {
    return null;
  }

  // Do not mount provincial-admin pages even briefly for GIS-only developer
  // accounts while the URL redirect effect runs.
  if (user?.role === 'developer') {
    return (
      <Shell>
        <GisIntelligence />
      </Shell>
    );
  }

  // Part 14: a municipal admin may open only the pages backed by the routes
  // the server allows that role (Drivers, driver detail, Shift checks and,
  // since Task 45, SOS alerts and one SOS; since Task 35, Reports, scoped to
  // their town by the server; since the owner's 2026-12-17 ruling, the Fleet
  // Map with their own town's drivers only; the Incidents page, which
  // shows only their own town's SOS history; and Places and Phone numbers,
  // where the server lets them change only what is their own town's). Any other
  // page is never mounted, so it can't fire 403s; the guard shows "Not
  // available for your role" instead.
  if (user?.role === 'municipal_admin') {
    return (
      <Shell>
        {normalisePath(location) === '/' ? null : canOpenPath(user.role, location) ? (
          <Switch>
            <Route path="/drivers" component={Drivers} />
            <Route path="/drivers/:id" component={DriverDetail} />
            <Route path="/shift-checks" component={ShiftChecks} />
            <Route path="/fleet" component={FleetMap} />
            <Route path="/incidents" component={Incidents} />
            <Route path="/sos" component={SosAlerts} />
            <Route path="/sos/:id" component={SosDetail} />
            <Route path="/reports" component={Reports} />
            <Route path="/places" component={Places} />
            <Route path="/office-phone" component={OfficePhone} />
            <Route component={NotAvailable} />
          </Switch>
        ) : (
          <NotAvailable />
        )}
      </Shell>
    );
  }

  return (
    <Shell>
      <Switch>
        <Route path="/" component={Overview} />
        <Route path="/trips" component={Trips} />
        <Route path="/drivers" component={Drivers} />
        <Route path="/drivers/:id" component={DriverDetail} />
        <Route path="/shift-checks" component={ShiftChecks} />
        <Route path="/wellness">
          {/* Never mounted without access, so it can't fire (audited) 403s. */}
          {canOpenPath(user?.role, '/wellness', { canViewWellness: user?.canViewWellness }) ? <Wellness /> : <NotAvailable />}
        </Route>
        <Route path="/fleet" component={FleetMap} />
        <Route path="/trackers" component={Trackers} />
        <Route path="/incidents" component={Incidents} />
        <Route path="/sos" component={SosAlerts} />
        <Route path="/sos/:id" component={SosDetail} />
        <Route path="/feedback" component={Feedback} />
        <Route path="/account-deletion" component={AccountDeletion} />
        <Route path="/analytics" component={Analytics} />
        <Route path="/reports" component={Reports} />
        <Route path="/environment" component={Environment} />
        <Route path="/subscriptions" component={Subscriptions} />
        <Route path="/loops" component={Loops} />
        <Route path="/etrike-routes" component={EtrikeRoutes} />
        <Route path="/charging-stations" component={ChargingStations} />
        <Route path="/terminals" component={Terminals} />
        <Route path="/places" component={Places} />
        <Route path="/users" component={Users} />
        <Route path="/office-phone" component={OfficePhone} />
        <Route path="/audit-logs" component={AuditLogs} />
        <Route path="/fare-policy" component={FarePolicy} />
        <Route path="/gis-intelligence">
          {user?.role === 'superadmin' ? <GisIntelligence /> : <NotFound />}
        </Route>
        <Route component={NotFound} />
      </Switch>
    </Shell>
  );
}

function Router() {
  return (
    <Switch>
      <Route path="/login" component={Login} />
      <Route component={ProtectedApp} />
    </Switch>
  );
}

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <TooltipProvider>
          <WouterRouter base={import.meta.env.BASE_URL.replace(/\/$/, '')}>
            <PageGuard>
              <Suspense fallback={<FullScreenLoading />}>
                <Router />
              </Suspense>
            </PageGuard>
          </WouterRouter>
          <Toaster />
        </TooltipProvider>
      </AuthProvider>
    </QueryClientProvider>
  );
}

export default App;
