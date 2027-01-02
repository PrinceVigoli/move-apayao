import { lazy, Suspense, useEffect, useLayoutEffect } from 'react';
import { Route, Switch, Router as WouterRouter, useLocation } from 'wouter';
import { QueryClientProvider } from '@tanstack/react-query';
import { Toaster } from '@/components/ui/toaster';
import { TooltipProvider } from '@/components/ui/tooltip';

import { PageGuard } from '@/components/page-guard';
import { Shell } from '@/components/shell';
import { FullScreenLoading } from '@/components/query-state';
import { useNewVersion } from '@/hooks/use-new-version';
import { AuthProvider, useAuth } from '@/lib/auth-context';
import { canOpenPath, loginPathFor, normalisePath } from '@/lib/admin-access';
import { updateOpeningScreen } from '@/lib/opening-screen';
import { newQueryClient } from '@/lib/query-client';
import { SOS_LIST_PATH, sosDetailId } from '@/lib/sos';
// These three are there from the start. The way from the alarm to the SOS, and
// what to do then, must need no new file: the line may be broken by then, or
// an update may have taken the file away.
import Help from '@/pages/help';
import SosAlerts from '@/pages/sos-alerts';
import SosDetail from '@/pages/sos-detail';
// This one too: who signs out must be able to sign in again.
import Login from '@/pages/login';

const Overview = lazy(() => import('@/pages/index'));
const TownOverview = lazy(() => import('@/pages/town-overview'));
const Trips = lazy(() => import('@/pages/trips'));
const Drivers = lazy(() => import('@/pages/drivers'));
const ShiftChecks = lazy(() => import('@/pages/shift-checks'));
const Wellness = lazy(() => import('@/pages/wellness'));
const FleetMap = lazy(() => import('@/pages/fleet-map'));
const Trackers = lazy(() => import('@/pages/trackers'));
const Incidents = lazy(() => import('@/pages/incidents'));
const Feedback = lazy(() => import('@/pages/feedback'));
const AccountDeletion = lazy(() => import('@/pages/account-deletion'));
const Analytics = lazy(() => import('@/pages/analytics'));
const Reports = lazy(() => import('@/pages/reports'));
const Environment = lazy(() => import('@/pages/environment'));
const Subscriptions = lazy(() => import('@/pages/subscriptions'));
const Loops = lazy(() => import('@/pages/loops'));
const LoopsStops = lazy(() => import('@/pages/loops-stops'));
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

const queryClient = newQueryClient();

function ProtectedApp() {
  const { isAuthenticated, isLoading, user } = useAuth();
  const [location, navigate] = useLocation();

  // Before anything is drawn: the opening screen must not flash after "Sign out".
  useLayoutEffect(() => {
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
  }, [isLoading, isAuthenticated, user?.role, location, navigate]);

  // Without a session the effect above goes on to the sign-in page.
  if (isLoading || !isAuthenticated) {
    return <FullScreenLoading />;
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
  // the server allows that role, each about the own town only (the list and
  // its reasons stand in lib/admin-access.ts), and Help, which asks the server
  // for nothing. "/" is a page of its own: the province's Overview asks for
  // numbers of all towns. Any other page is never mounted, so it can't fire
  // 403s; the guard shows "Not available for your role" instead.
  if (user?.role === 'municipal_admin') {
    return (
      <Shell>
        {canOpenPath(user.role, location) ? (
          <Switch>
            <Route path="/" component={TownOverview} />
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
            <Route path="/help" component={Help} />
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
        <Route path="/loops/stops" component={LoopsStops} />
        <Route path="/etrike-routes" component={EtrikeRoutes} />
        <Route path="/charging-stations" component={ChargingStations} />
        <Route path="/terminals" component={Terminals} />
        <Route path="/places" component={Places} />
        <Route path="/users" component={Users} />
        <Route path="/office-phone" component={OfficePhone} />
        <Route path="/audit-logs" component={AuditLogs} />
        <Route path="/fare-policy" component={FarePolicy} />
        <Route path="/help" component={Help} />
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

/** Beside the pages, not in them: when one breaks, a new version may be what repairs it. */
function NewVersion() {
  useNewVersion();
  return null;
}

function App() {
  // Also when the page broke in its first moment, before anything could wait.
  useLayoutEffect(updateOpeningScreen, []);

  return (
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <TooltipProvider>
          <WouterRouter base={import.meta.env.BASE_URL.replace(/\/$/, '')}>
            <NewVersion />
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
