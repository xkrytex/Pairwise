import { useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { useConnection } from '../app/connection';
import { isStandalone, useInstallPrompt } from '../app/install';
import { useNavigation } from '../app/navigation';
import { getAppDatabase } from '../auth/session';
import type { AppDatabase } from '../db/database';
import {
  activeMembers,
  updateHouseholdSetup,
  type Household,
  type HouseholdMember,
} from '../household/household';
import { listMembers } from '../household/members';
import { formatTime } from '../lib/dates';
import { formatRupiah } from '../lib/money';
import { getSupabase } from '../lib/supabase';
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
  useToast,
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

const MIN_SAVE_PCT = 5;
const MAX_SAVE_PCT = 50;
const MIN_WINDFALL_PCT = 5;
const MAX_WINDFALL_PCT = 100;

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
  const { say } = useToast();
  const [themePref, setThemePref] = useThemePref();
  const connection = useConnection(syncStore);
  const syncStatus = useSyncStatus(syncStore);
  useInstallPrompt();

  const [shareOverride, setShareOverride] = useState<{
    sourceSavePct: number;
    sourceWindfallPct: number;
    savePct: number;
    windfallPct: number;
  } | null>(null);
  const [savingPct, setSavingPct] = useState(false);
  const savingPctRef = useRef(false);
  const routineMinusRef = useRef<HTMLButtonElement | null>(null);
  const routinePlusRef = useRef<HTMLButtonElement | null>(null);
  const windfallMinusRef = useRef<HTMLButtonElement | null>(null);
  const windfallPlusRef = useRef<HTMLButtonElement | null>(null);

  const hasMatchingOverride =
    shareOverride !== null &&
    shareOverride.sourceSavePct === household.settings.savePct &&
    shareOverride.sourceWindfallPct === household.settings.windfallPct;
  const savePct = hasMatchingOverride
    ? shareOverride.savePct
    : household.settings.savePct;
  const windfallPct = hasMatchingOverride
    ? shareOverride.windfallPct
    : household.settings.windfallPct;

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

  const members = useMemo(() => {
    const source =
      refreshed &&
      refreshed.householdId === household.id &&
      refreshed.sourceMembers === household.members
        ? refreshed.members
        : household.members;
    return activeMembers(source);
  }, [refreshed, household.id, household.members]);

  const outboxCount = useLiveQuery(async () => {
    try {
      return await activeDb.outbox.count();
    } catch {
      return null;
    }
  }, [activeDb]);

  const weeklyMeta = useLiveQuery(async () => {
    try {
      const row = await activeDb.meta.get('weekly:on');
      return row?.value === '0' ? false : true;
    } catch {
      return true;
    }
  }, [activeDb]);
  const [weeklyOverride, setWeeklyOverride] = useState<{
    db: AppDatabase;
    sourceValue: boolean;
    value: boolean;
  } | null>(null);
  const currentWeeklyMeta = weeklyMeta ?? true;
  const weeklyOn =
    weeklyOverride &&
    weeklyOverride.db === activeDb &&
    weeklyOverride.sourceValue === currentWeeklyMeta
      ? weeklyOverride.value
      : currentWeeklyMeta;

  async function handleToggleWeekly() {
    const next = !weeklyOn;
    const sourceValue = currentWeeklyMeta;
    setWeeklyOverride({ db: activeDb, sourceValue, value: next });
    try {
      await activeDb.meta.put({ key: 'weekly:on', value: next ? '1' : '0' });
    } catch (err) {
      console.error(err);
      if (mountedRef.current) {
        setWeeklyOverride(null);
        say('Pengaturan pengingat belum tersimpan. Coba lagi.');
      }
    }
  }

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

  async function handleMembersChanged() {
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
      // Member change succeeded; parent household reload is best-effort.
    }
  }

  async function handleStepShare(
    key: 'savePct' | 'windfallPct',
    delta: number,
  ) {
    if (!isAdmin || savingPctRef.current) {
      return;
    }

    const isRoutine = key === 'savePct';
    const current = isRoutine ? savePct : windfallPct;
    const min = isRoutine ? MIN_SAVE_PCT : MIN_WINDFALL_PCT;
    const max = isRoutine ? MAX_SAVE_PCT : MAX_WINDFALL_PCT;
    const next = Math.max(min, Math.min(max, current + delta));
    if (next === current) {
      return;
    }

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      say('Perlu internet untuk mengubah porsi tabungan.');
      return;
    }

    savingPctRef.current = true;
    setSavingPct(true);
    const prevSavePct = savePct;
    const prevWindfallPct = windfallPct;
    const sourceSavePct = household.settings.savePct;
    const sourceWindfallPct = household.settings.windfallPct;
    setShareOverride({
      sourceSavePct,
      sourceWindfallPct,
      savePct: isRoutine ? next : prevSavePct,
      windfallPct: isRoutine ? prevWindfallPct : next,
    });

    if (next <= min) {
      (isRoutine ? routinePlusRef : windfallPlusRef).current?.focus();
    } else if (next >= max) {
      (isRoutine ? routineMinusRef : windfallMinusRef).current?.focus();
    }

    try {
      const client = getSupabase();
      await updateHouseholdSetup(
        client,
        household.id,
        {
          settings: isRoutine ? { savePct: next } : { windfallPct: next },
        },
        activeDb,
      );
      try {
        await onHouseholdUpdated?.();
      } catch {
        // Share update persisted; parent household reload is best-effort.
      }
    } catch (err) {
      console.error(err);
      if (mountedRef.current) {
        setShareOverride({
          sourceSavePct,
          sourceWindfallPct,
          savePct: prevSavePct,
          windfallPct: prevWindfallPct,
        });
        say('Porsi tabungan belum tersimpan. Coba lagi sebentar lagi.');
      }
    } finally {
      savingPctRef.current = false;
      if (mountedRef.current) {
        setSavingPct(false);
      }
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
                          currentUserId={currentUserId}
                          isAdmin={isAdmin}
                          subtitle={subtitle}
                          onRemoved={handleMembersChanged}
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
                      <span className="vh">, atur ulang kata sandi atau hapus</span>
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
                      onCreated={handleMembersChanged}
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
          <h2>Tabungan bawaan</h2>
          {isAdmin ? (
            <Card>
              <div className="row num">
                <span className="lft full">
                  <span className="name" id="spL">
                    Porsi dari uang masuk rutin
                  </span>
                  <span className="meta">
                    Disarankan 20%. Kalau berat, mulai 10% dan naikkan 2% setiap
                    gaji naik.
                  </span>
                </span>
                <span
                  className="full stepper"
                  role="group"
                  aria-labelledby="spL"
                  aria-busy={savingPct || undefined}
                >
                  <button
                    ref={routineMinusRef}
                    type="button"
                    aria-label="Kurangi Porsi dari uang masuk rutin 5%"
                    disabled={savePct <= MIN_SAVE_PCT}
                    aria-disabled={savingPct || undefined}
                    onClick={() => void handleStepShare('savePct', -5)}
                  >
                    −
                  </button>
                  <output aria-live="polite">{savePct}%</output>
                  <button
                    ref={routinePlusRef}
                    type="button"
                    aria-label="Tambah Porsi dari uang masuk rutin 5%"
                    disabled={savePct >= MAX_SAVE_PCT}
                    aria-disabled={savingPct || undefined}
                    onClick={() => void handleStepShare('savePct', 5)}
                  >
                    +
                  </button>
                </span>
              </div>
              <div className="row num">
                <span className="lft full">
                  <span className="name" id="wpL">
                    Porsi dari uang tak terduga
                  </span>
                  <span className="meta">THR, bonus, dan hadiah.</span>
                </span>
                <span
                  className="full stepper"
                  role="group"
                  aria-labelledby="wpL"
                  aria-busy={savingPct || undefined}
                >
                  <button
                    ref={windfallMinusRef}
                    type="button"
                    aria-label="Kurangi Porsi dari uang tak terduga 5%"
                    disabled={windfallPct <= MIN_WINDFALL_PCT}
                    aria-disabled={savingPct || undefined}
                    onClick={() => void handleStepShare('windfallPct', -5)}
                  >
                    −
                  </button>
                  <output aria-live="polite">{windfallPct}%</output>
                  <button
                    ref={windfallPlusRef}
                    type="button"
                    aria-label="Tambah Porsi dari uang tak terduga 5%"
                    disabled={windfallPct >= MAX_WINDFALL_PCT}
                    aria-disabled={savingPct || undefined}
                    onClick={() => void handleStepShare('windfallPct', 5)}
                  >
                    +
                  </button>
                </span>
              </div>
            </Card>
          ) : (
            <Card className="p">
              <p className="plain">
                {`Porsi dari uang masuk rutin ${savePct}%. Porsi dari uang tak terduga ${windfallPct}%. Hanya admin yang bisa mengubahnya.`}
              </p>
            </Card>
          )}
        </div>

        <div className="section">
          <h2>Pengingat</h2>
          <Card>
            <div className="sw-row">
              <span>
                <span className="name" id="sw-weekly">
                  Ringkasan mingguan
                </span>
                <span className="meta">Di Beranda, Senin sampai Rabu.</span>
              </span>
              <button
                type="button"
                className="switch"
                role="switch"
                aria-checked={weeklyOn}
                aria-labelledby="sw-weekly"
                onClick={() => void handleToggleWeekly()}
              />
            </div>
          </Card>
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
