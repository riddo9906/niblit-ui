import { Suspense, lazy } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import AppShell from './components/AppShell';
import LiveDesktopPanel from './components/LiveDesktopPanel';
import { EventBusProvider } from './events/eventBus';
import { LiveDesktopProvider } from './state/liveDesktopStore';
import { RuntimeStoreProvider } from './state/runtimeStore';

const LauncherPage = lazy(() => import('./pages/LauncherPage'));
const SearchPage = lazy(() => import('./pages/SearchPage'));
const ActivityPage = lazy(() => import('./pages/ActivityPage'));
const DesktopCommanderPage = lazy(() => import('./pages/DesktopCommanderPage'));
const DomainWorkspacePage = lazy(() => import('./pages/DomainWorkspacePage'));
const OverviewPage = lazy(() => import('./pages/OverviewPage'));
const StackStatusPage = lazy(() => import('./pages/StackStatusPage'));
const CognitivePage = lazy(() => import('./pages/CognitivePage'));
const InferencePage = lazy(() => import('./pages/InferencePage'));
const ExecutionPage = lazy(() => import('./pages/ExecutionPage'));
const ChatPage = lazy(() => import('./pages/ChatPage'));
const FilesPage = lazy(() => import('./pages/FilesPage'));
const MemoryPage = lazy(() => import('./pages/MemoryPage'));
const ApprovalsPage = lazy(() => import('./pages/ApprovalsPage'));
const TradingPage = lazy(() => import('./pages/TradingPage'));
const CommandsPage = lazy(() => import('./pages/CommandsPage'));
const SettingsPage = lazy(() => import('./pages/SettingsPage'));
const ArchitecturePage = lazy(() => import('./pages/ArchitecturePage'));
const ControlPlanePage = lazy(() => import('./pages/ControlPlanePage'));
const DeveloperPage = lazy(() => import('./pages/DeveloperPage'));
const MarketDeskPage = lazy(() => import('./pages/MarketDeskPage'));
const McsPage = lazy(() => import('./pages/McsPage'));
const IntelPage = lazy(() => import('./pages/IntelPage'));
const BrowserPage = lazy(() => import('./pages/BrowserPage'));
const CapabilitiesPage = lazy(() => import('./pages/CapabilitiesPage'));
const DeskPage = lazy(() => import('./pages/DeskPage'));
const SpatialPage = lazy(() => import('./pages/SpatialPage'));
const HarnessesPage = lazy(() => import('./pages/HarnessesPage'));
const PlaybookPage = lazy(() => import('./pages/PlaybookPage'));
const CollabRoomPage = lazy(() => import('./pages/CollabRoomPage'));
const ConsoleHubPage = lazy(() => import('./consoles/ConsoleHubPage'));
const ConsoleWindowPage = lazy(() => import('./consoles/ConsoleWindowPage'));

function App() {
  const winConsole = (window as Window & { __NIBLIT_CONSOLE_ID__?: string }).__NIBLIT_CONSOLE_ID__;
  const requestedConsole = new URLSearchParams(window.location.search).get('console') ?? winConsole ?? null;
  const consoleRoute = ['bountyforge', 'governed-mcp', 'doctor', 'auth-command'].includes(requestedConsole ?? '')
    ? requestedConsole
    : null;
  const homeElement = consoleRoute ? <Navigate to={`/console/${consoleRoute}`} replace /> : <LauncherPage />;
  return (
    <EventBusProvider>
      <RuntimeStoreProvider>
        <LiveDesktopProvider>
          <AppShell>
            <Suspense fallback={<div className="panel">Loading view…</div>}>
              <Routes>
                <Route path="/" element={homeElement} />
                <Route path="/index.html" element={homeElement} />
                <Route path="/status" element={<StackStatusPage />} />
                <Route path="/overview" element={<OverviewPage />} />
                <Route path="/search" element={<SearchPage />} />
                <Route path="/activity" element={<ActivityPage />} />
                <Route path="/desktop" element={<DesktopCommanderPage />} />
                <Route path="/workspace/:id" element={<DomainWorkspacePage />} />
                <Route path="/models" element={<ControlPlanePage />} />
                <Route path="/cognitive" element={<CognitivePage />} />
                <Route path="/inference" element={<InferencePage />} />
                <Route path="/execution" element={<ExecutionPage />} />
                <Route path="/chat" element={<ChatPage />} />
                <Route path="/files" element={<FilesPage />} />
                <Route path="/memory" element={<MemoryPage />} />
                <Route path="/approvals" element={<ApprovalsPage />} />
                <Route path="/trading" element={<TradingPage />} />
                <Route path="/commands" element={<CommandsPage />} />
                <Route path="/settings" element={<SettingsPage />} />
                <Route path="/architecture" element={<ArchitecturePage />} />
                <Route path="/desk" element={<DeskPage />} />
                <Route path="/spatial" element={<SpatialPage />} />
                <Route path="/harnesses" element={<HarnessesPage />} />
                <Route path="/playbook" element={<PlaybookPage />} />
                <Route path="/collab-room" element={<CollabRoomPage />} />
                <Route path="/control" element={<ControlPlanePage />} />
                <Route path="/developer" element={<DeveloperPage />} />
                <Route path="/market" element={<MarketDeskPage />} />
                <Route path="/mcs" element={<McsPage />} />
                <Route path="/intel" element={<IntelPage />} />
                <Route path="/browser" element={<BrowserPage />} />
                <Route path="/capabilities" element={<CapabilitiesPage />} />
                <Route path="/consoles" element={<ConsoleHubPage />} />
                <Route path="/console/:consoleId" element={<ConsoleWindowPage />} />
                <Route path="/live" element={<DesktopCommanderPage />} />
                <Route path="*" element={consoleRoute ? <Navigate to={`/console/${consoleRoute}`} replace /> : <Navigate to="/" replace />} />
              </Routes>
            </Suspense>
          </AppShell>
          <LiveDesktopPanel />
        </LiveDesktopProvider>
      </RuntimeStoreProvider>
    </EventBusProvider>
  );
}

export default App;
