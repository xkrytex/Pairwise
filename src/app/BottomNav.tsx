import { Icon, type IconName } from '../ui/icons';
import type { Tab } from './navigation';

export type BottomNavProps = {
  activeTab: Tab;
  hasStack?: boolean;
  onSelectTab: (tab: Tab) => void;
  onCatat: (opener: HTMLElement) => void;
};

type NavTabItem = {
  tab: Tab;
  label: string;
  icon: IconName;
};

const LEFT_TABS: readonly NavTabItem[] = [
  { tab: 'home', label: 'Beranda', icon: 'home' },
  { tab: 'plan', label: 'Rencana', icon: 'plan' },
];

const RIGHT_TABS: readonly NavTabItem[] = [
  { tab: 'save', label: 'Tabungan', icon: 'save' },
  { tab: 'report', label: 'Laporan', icon: 'report' },
];

export function BottomNav({
  activeTab,
  hasStack = false,
  onSelectTab,
  onCatat,
}: BottomNavProps) {
  const renderTab = ({ tab, label, icon }: NavTabItem) => (
    <button
      key={tab}
      type="button"
      aria-label={label}
      aria-current={!hasStack && activeTab === tab ? 'page' : undefined}
      onClick={() => onSelectTab(tab)}
    >
      <Icon name={icon} />
      <span className="lbl-t" aria-hidden="true">
        {label}
      </span>
    </button>
  );

  return (
    <nav className="nav" id="nav" aria-label="Menu utama">
      {LEFT_TABS.map(renderTab)}
      <button
        type="button"
        id="catatBtn"
        className="catat"
        onClick={(event) => onCatat(event.currentTarget)}
      >
        Catat
      </button>
      {RIGHT_TABS.map(renderTab)}
    </nav>
  );
}
