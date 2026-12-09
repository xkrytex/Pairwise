import { useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { useConnection } from '../app/connection';
import { isStandalone, useInstallPrompt } from '../app/install';
import { useNavigation } from '../app/navigation';
import { getAppDatabase } from '../auth/session';
import type { AppDatabase } from '../db/database';
import type { Household, HouseholdMember } from '../household/household';
import { listMembers } from '../household/members';
import { formatTime } from '../lib/dates';
import { formatRupiah } from '../lib/money';
import { InstallSheet } from '../sheets/InstallSheet';
import {
  LogoutConfirmSheet,
  MemberNewSheet,
  MemberResetSheet,
} from '../sheets/MemberSheets';
import { RestoreSheet } from '../sheets/RestoreSheet';
import {
  syncStatusStore,
  useSyncStatus,
  type SyncStatusStore,
} from '../sync/status';
import { Icon } from '../ui/icons';
import {
  Card,
  Row,
  SegmentedControl,
  useSheet,
  type SegmentedOption,
} from '../ui/primitives';
import { useThemePref, type ThemePref } from '../ui/theme';

export type SettingsProps = {
  household: Household;
  currentUserId: string;
  userEmail?: string | null;
  onHouseholdUpdated?: () => Promise<void> | void;
  onSignedOut: () => void;
  db?: AppDatabase;
  syncStore?: SyncStatusStore;
};

const THEME_OPTIONS: ReadonlyArray<SegmentedOption<ThemePref>> = [
  { value: 'auto', label: 'Ikuti HP' },
  { value: 'light', label: 'Terang' },
  { value: 'dark', label: 'Gelap' },
];

function safeFormatTime(iso: string, timeZone: string): string | null {
  try {
    return formatTime(iso, timeZone);
  } catch {
    return null;
  }
}

function formatMemberMeta(
  member: HouseholdMember,
  household: Household,
  isMe: boolean,
  userEmail?: string | null,
): string {
  const incomeDesc =
    member.incomeKind === 'irregular'
      ? member.monthlyAllowance !== null && member.monthlyAllowance > 0n
        ? `Penghasilan tidak tetap. Uang bulanan ${formatRupiah(member.monthlyAllowance)}.`
        : 'Penghasilan tidak tetap.'
      : household.settings.periodMode === 'start_day'
        ? `Gaji tetap, periode mulai tanggal ${household.payday}.`
        : `Gaji tetap, gajian tanggal ${household.payday}.`;

  const trimmedEmail = isMe ? userEmail?.trim() : '';
  return trimmedEmail ? `${trimmedEmail}. ${incomeDesc}` : incomeDesc;
}

export function Settings({
  household,
  currentUserId,
  userEmail,
  onHouseholdUpdated,
  onSignedOut,
  db,
  syncStore = syncStatusStore,
}: SettingsProps) {
  const activeDb = db ?? getAppDatabase();
  const { back } = useNavigation();
  const { openSheet, closeSheet } = useSheet();
  const [themePref, setThemePref] = useThemePref();
  const connection = useConnection(syncStore);
  const syncStatus = useSyncStatus(syncStore);
  useInstallPrompt();

  const [refreshed, setRefreshed] = useState<{
    householdId: string;
    sourceMembers: HouseholdMember[];
    members: HouseholdMember[];
  } | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (connection === 'offline') {
      return;
    }

    let active = true;
    void listMembers(household.id)
      .then((fresh) => {
        if (active && Array.isArray(fresh) && fresh.length > 0) {
          setRefreshed({
            householdId: household.id,
            sourceMembers: household.members,
            members: fresh,
          });
        }
      })
      .catch(() => {
        // Keep prop/cached household.members when network refresh fails.
      });

    return () => {
      active = false;
    };
  }, [household.id, household.members, connection]);

  const members = useMemo(
    () =>
      refreshed &&
      refreshed.householdId === household.id &&
      refreshed.sourceMembers === household.members
        ? refreshed.members
        : household.members,
    [refreshed, household.id, household.members],
  );

  const outboxCount = useLiveQuery(async () => {
    try {
      return await activeDb.outbox.count();
    } catch {
      return null;
    }
  }, [activeDb]);

  const pendingCount =
    typeof outboxCount === 'number' ? outboxCount : syncStatus.pending;

  const isAdmin = household.role === 'admin';
  const otherMember = members.find(
    (m) => m.userId !== currentUserId && m.displayName.trim().length > 0,
  );
  const adminMember = members.find(
    (m) => m.role === 'admin' && m.displayName.trim().length > 0,
  );
  const partnerName = isAdmin
    ? otherMember?.displayName.trim() || 'pasangan'
    : adminMember?.displayName.trim() ||
      otherMember?.displayName.trim() ||
      'pasangan';

  const formattedSyncTime =
    syncStatus.lastSyncedAt !== null
      ? safeFormatTime(syncStatus.lastSyncedAt, household.timezone)
      : null;

  const syncMeta =
    connection === 'offline'
      ? `Tidak tersambung. ${pendingCount} catatan menunggu dikirim.`
      : connection === 'stalled'
        ? `Belum tersinkron. ${pendingCount > 0 ? `${pendingCount} catatan menunggu dikirim. ` : ''}${isAdmin ? 'Tekan untuk melihat cara memperbaikinya.' : 'Admin rumah tangga perlu memperbaikinya.'}`
        : formattedSyncTime
          ? `Tersinkron dengan HP ${partnerName} pukul ${formattedSyncTime}.`
          : 'Belum tersinkron.';

  const standalone = isStandalone();

  async function handleMemberCreated() {
    try {
      const fresh = await listMembers(household.id);
      if (mountedRef.current && Array.isArray(fresh) && fresh.length > 0) {
        setRefreshed({
          householdId: household.id,
          sourceMembers: household.members,
          members: fresh,
        });
      }
    } catch {
      // Parent refresh still runs below and existing members remain visible.
    }

    try {
      await onHouseholdUpdated?.();
    } catch {
      // Account creation succeeded; parent household reload is best-effort.
    }
  }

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
        <div className="section" style={{ marginTop: 0 }}>
          <h2>Rumah tangga</h2>
          <Card>
            {members.map((member) => {
              const isMe = member.userId === currentUserId;
              const displayName =
                member.displayName.trim() || (isMe ? 'Kamu' : 'Anggota');
              const initial = displayName.charAt(0).toUpperCase() || '?';
              const title =
                member.role === 'admin'
                  ? `${displayName}, admin`
                  : displayName;
              const subtitle = formatMemberMeta(
                member,
                household,
                isMe,
                userEmail,
              );

              if (isAdmin && !isMe) {
                return (
                  <button
                    key={member.userId}
                    type="button"
                    className="member rowbtn"
                    data-restore={`member-${member.userId}`}
                    onClick={(event) =>
                      openSheet(
                        <MemberResetSheet
                          householdId={household.id}
                          member={member}
                          subtitle={subtitle}
                          onClose={closeSheet}
                        />,
                        event.currentTarget,
                      )
                    }
                  >
                    <span className="avatar" aria-hidden="true">
                      {initial}
                    </span>
                    <span>
                      <span className="name">{title}</span>
                      <span className="meta">{subtitle}</span>
                      <span className="vh">, atur ulang kata sandi</span>
                    </span>
                  </button>
                );
              }

              return (
                <div key={member.userId} className="member">
                  <span className="avatar" aria-hidden="true">
                    {initial}
                  </span>
                  <span>
                    <span className="name">{title}</span>
                    <span className="meta">{subtitle}</span>
                  </span>
                </div>
              );
            })}
          </Card>

          {isAdmin ? (
            <div className="btn-row">
              <button
                type="button"
                className="secondary"
                onClick={(event) =>
                  openSheet(
                    <MemberNewSheet
                      householdId={household.id}
                      onCreated={handleMemberCreated}
                      onClose={closeSheet}
                    />,
                    event.currentTarget,
                  )
                }
              >
                Tambah anggota
              </button>
            </div>
          ) : null}
        </div>

        <div className="section">
          <h2 id="thH">Tampilan</h2>
          <SegmentedControl
            labelledBy="thH"
            options={THEME_OPTIONS}
            value={themePref}
            onChange={setThemePref}
          />
        </div>

        <div className="section">
          <h2>Data</h2>
          <Card>
            <Row
              title="Sinkron antar HP"
              meta={syncMeta}
              onClick={
                connection === 'stalled' && isAdmin
                  ? (event) =>
                      openSheet(
                        <RestoreSheet onClose={closeSheet} />,
                        event.currentTarget,
                      )
                  : undefined
              }
            />
            <Row
              title="Pasang di Layar Utama"
              meta={
                standalone ? (
                  'Sudah terpasang.'
                ) : (
                  <>
                    <span className="warn">Belum terpasang.</span> Data di Safari
                    bisa terhapus setelah 7 hari tidak dibuka.
                  </>
                )
              }
              onClick={(event) =>
                openSheet(
                  <InstallSheet onClose={closeSheet} />,
                  event.currentTarget,
                )
              }
            />
          </Card>

          <div className="btn-row">
            <button
              type="button"
              className="secondary"
              onClick={(event) =>
                openSheet(
                  <LogoutConfirmSheet
                    db={activeDb}
                    initialPending={pendingCount}
                    onSignedOut={onSignedOut}
                    onClose={closeSheet}
                  />,
                  event.currentTarget,
                )
              }
            >
              Keluar dari akun
            </button>
          </div>
        </div>
      </div>
    </>
  );
}
