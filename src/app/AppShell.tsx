import { useContext } from 'react';
import type { Household } from '../household/household';
import { ClosePeriod } from '../screens/ClosePeriod';
import { History } from '../screens/History';
import { Home } from '../screens/Home';
import { Payoff } from '../screens/Payoff';
import { Plan } from '../screens/Plan';
import { Savings } from '../screens/Savings';
import { Settings } from '../screens/Settings';
import { Wallets } from '../screens/Wallets';
import { RecordSheet } from '../sheets/RecordSheet';
import {
  Hero,
  SheetProvider,
  ToastProvider,
  useSheet,
} from '../ui/primitives';
import { BottomNav } from './BottomNav';
import {
  NavigationContext,
  NavigationProvider,
  useNavigation,
} from './navigation';

export type AppShellProps = {
  household: Household;
  currentUserId: string;
  userEmail?: string | null;
  onHouseholdUpdated: () => Promise<void> | void;
  onSignedOut: () => void;
};

function AppShellContent({
  household,
  currentUserId,
  userEmail,
  onHouseholdUpdated,
  onSignedOut,
}: AppShellProps) {
  const { state, params, goTab, push } = useNavigation();
  const { openSheet, closeSheet } = useSheet();

  const topStack = state.stack[state.stack.length - 1];

  function handleOpenCatat(opener: HTMLElement) {
    openSheet(
      <RecordSheet
        mode="new"
        household={household}
        userId={currentUserId}
        onClose={closeSheet}
      />,
      opener,
    );
  }

  function renderScreen() {
    if (topStack === 'history') {
      return (
        <History
          household={household}
          currentUserId={currentUserId}
          walletId={params.walletId}
        />
      );
    }

    if (topStack === 'wallets') {
      return (
        <Wallets
          household={household}
          currentUserId={currentUserId}
        />
      );
    }

    if (topStack === 'settings') {
      return (
        <Settings
          household={household}
          currentUserId={currentUserId}
          userEmail={userEmail}
          onHouseholdUpdated={onHouseholdUpdated}
          onSignedOut={onSignedOut}
        />
      );
    }

    if (topStack === 'close') {
      return (
        <ClosePeriod
          early={params.early === '1'}
          household={household}
          currentUserId={currentUserId}
        />
      );
    }

    if (topStack === 'payoff') {
      return (
        <Payoff
          household={household}
          currentUserId={currentUserId}
        />
      );
    }

    if (state.tab === 'plan') {
      return (
        <Plan
          household={household}
          currentUserId={currentUserId}
          onHouseholdUpdated={onHouseholdUpdated}
        />
      );
    }

    if (state.tab === 'save') {
      return (
        <Savings
          household={household}
          currentUserId={currentUserId}
        />
      );
    }

    if (state.tab === 'report') {
      return (
        <Hero title="Laporan" onSettings={() => push('settings')}>
          <p className="lead">
            Laporan bulanan hadir di pembaruan berikutnya.
          </p>
        </Hero>
      );
    }

    return (
      <Home
        household={household}
        currentUserId={currentUserId}
      />
    );
  }

  return (
    <div id="app-root" className="app">
      <main className="view">{renderScreen()}</main>
      <BottomNav
        activeTab={state.tab}
        hasStack={state.stack.length > 0}
        onSelectTab={goTab}
        onCatat={handleOpenCatat}
      />
    </div>
  );
}

export function AppShell(props: AppShellProps) {
  const existingNav = useContext(NavigationContext);
  const content = (
    <SheetProvider>
      <AppShellContent {...props} />
    </SheetProvider>
  );

  return (
    <ToastProvider position="above-nav">
      {existingNav ? content : <NavigationProvider>{content}</NavigationProvider>}
    </ToastProvider>
  );
}
