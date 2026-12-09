import { useContext } from 'react';
import { HouseholdSetup } from '../dev/HouseholdSetup';
import { SyncBadge } from '../dev/SyncBadge';
import { TestLedger } from '../dev/TestLedger';
import type { Household } from '../household/household';
import { Icon } from '../ui/icons';
import {
  Hero,
  SHEET_TITLE_ID,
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
import { SyncChip } from './SyncChip';

export type AppShellProps = {
  household: Household;
  currentUserId: string;
  onHouseholdUpdated: () => Promise<void> | void;
  onSignedOut: () => void;
};

function AppShellContent({
  household,
  currentUserId,
  onHouseholdUpdated,
  onSignedOut,
}: AppShellProps) {
  const { state, params, goTab, push, back } = useNavigation();
  const { openSheet, closeSheet } = useSheet();

  const topStack = state.stack[state.stack.length - 1];

  function handleOpenCatat(opener: HTMLElement) {
    openSheet(
      <>
        <h2 id={SHEET_TITLE_ID}>Catat</h2>
        <p className="plain">Pencatatan cepat hadir di langkah berikutnya.</p>
        <div className="btn-row">
          <button type="button" className="secondary" onClick={closeSheet}>
            Tutup
          </button>
        </div>
      </>,
      opener,
    );
  }

  function renderScreen() {
    if (topStack === 'history') {
      return (
        <>
          <Hero
            title="Riwayat"
            back
            onBack={back}
            onSettings={() => push('settings')}
          />
          <div className="pad">
            <div className="section">
              <p className="plain meta">Riwayat catatan periode ini.</p>
              {params.walletId ? (
                <p className="plain meta">Dompet: {params.walletId}</p>
              ) : null}
            </div>
          </div>
        </>
      );
    }

    if (topStack === 'wallets') {
      return (
        <>
          <Hero
            title="Dompet"
            back
            onBack={back}
            onSettings={() => push('settings')}
          />
          <div className="pad">
            <div className="section">
              <p className="plain meta">Dompet harian dan simpanan terpisah.</p>
            </div>
          </div>
        </>
      );
    }

    if (topStack === 'settings') {
      return (
        <>
          <header className="topbar">
            <button
              type="button"
              className="icon-btn"
              aria-label="Kembali"
              onClick={back}
            >
              <Icon name="back" />
            </button>
            <div className="tt">
              <h1
                tabIndex={-1}
                className="screen-title"
                style={{ fontSize: '1.5rem', fontWeight: 800 }}
              >
                Atur
              </h1>
            </div>
          </header>
          <div className="pad">
            <HouseholdSetup
              household={household}
              onHouseholdUpdated={onHouseholdUpdated}
            />
          </div>
        </>
      );
    }

    if (state.tab === 'plan') {
      return (
        <Hero title="Rencana" onSettings={() => push('settings')}>
          <p className="lead">
            Rencana belanja per kategori hadir di pembaruan berikutnya.
          </p>
        </Hero>
      );
    }

    if (state.tab === 'save') {
      return (
        <Hero title="Tabungan" tone="save" onSettings={() => push('settings')}>
          <p className="lead">
            Tujuan tabungan hadir di pembaruan berikutnya.
          </p>
        </Hero>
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
      <>
        <Hero
          title="Pairwise"
          sync={<SyncChip timeZone={household.timezone} />}
          onSettings={() => push('settings')}
        >
          <p className="lead">{household.name}</p>
        </Hero>
        <div className="pad">
          <div className="btn-row">
            <button
              type="button"
              className="secondary"
              onClick={() => push('wallets')}
            >
              Dompet
            </button>
            <button
              type="button"
              className="secondary"
              onClick={() => push('history')}
            >
              Riwayat
            </button>
          </div>
          <SyncBadge />
          <HouseholdSetup
            household={household}
            onHouseholdUpdated={onHouseholdUpdated}
          />
          <TestLedger
            household={household}
            currentUserId={currentUserId}
            onSignedOut={onSignedOut}
          />
        </div>
      </>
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
