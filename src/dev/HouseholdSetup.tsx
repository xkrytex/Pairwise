import { useState, type FormEvent } from 'react';
import { createHousehold, type Household } from '../household/household';
import { createMember, resetMemberPassword } from '../household/members';
import { extractErrorMessage } from '../sync/transport';

export type HouseholdSetupProps = {
  household: Household | null;
  onHouseholdUpdated: () => Promise<void> | void;
};

export function HouseholdSetup({
  household,
  onHouseholdUpdated,
}: HouseholdSetupProps) {
  const [householdName, setHouseholdName] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [createError, setCreateError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  const [memberDisplayName, setMemberDisplayName] = useState('');
  const [memberEmail, setMemberEmail] = useState('');
  const [initialPassword, setInitialPassword] = useState('');
  const [memberError, setMemberError] = useState<string | null>(null);
  const [memberFeedback, setMemberFeedback] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);

  const [resetTargetUserId, setResetTargetUserId] = useState<string | null>(
    null,
  );
  const [resetPassword, setResetPassword] = useState('');
  const [resetError, setResetError] = useState<string | null>(null);
  const [resetFeedback, setResetFeedback] = useState<string | null>(null);
  const [resetting, setResetting] = useState(false);

  async function handleCreateHousehold(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setCreateError(null);

    const trimmedHousehold = householdName.trim();
    const trimmedDisplay = displayName.trim();
    if (!trimmedHousehold || !trimmedDisplay) {
      setCreateError('Nama rumah tangga dan nama tampilan wajib diisi.');
      return;
    }

    setCreating(true);
    try {
      await createHousehold(trimmedHousehold, trimmedDisplay);
      setHouseholdName('');
      setDisplayName('');
      await onHouseholdUpdated();
    } catch (err) {
      const msg = extractErrorMessage(err);
      setCreateError(
        msg.length > 0 ? msg : 'Gagal membuat rumah tangga. Coba lagi.',
      );
    } finally {
      setCreating(false);
    }
  }

  async function handleAddMember(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!household) {
      return;
    }

    setMemberError(null);
    setMemberFeedback(null);

    const trimmedName = memberDisplayName.trim();
    const trimmedEmail = memberEmail.trim();
    const submittedPassword = initialPassword;
    setInitialPassword('');

    if (!trimmedName || !trimmedEmail || !submittedPassword) {
      setMemberError(
        'Data belum lengkap. Periksa nama, email, dan kata sandi.',
      );
      return;
    }

    setAdding(true);
    try {
      const result = await createMember(
        household.id,
        trimmedEmail,
        trimmedName,
        submittedPassword,
      );
      if (!result.ok) {
        setMemberError(result.message);
        return;
      }
      setMemberDisplayName('');
      setMemberEmail('');
      setMemberFeedback(
        'Akun dibuat. Masukkan email dan kata sandi ini di HP anggota.',
      );
      await onHouseholdUpdated();
    } catch {
      setMemberError('Gagal menyimpan. Coba lagi beberapa saat lagi.');
    } finally {
      setAdding(false);
    }
  }

  function handleOpenReset(userId: string) {
    setResetTargetUserId(userId);
    setResetPassword('');
    setResetError(null);
    setResetFeedback(null);
  }

  function handleCancelReset() {
    setResetTargetUserId(null);
    setResetPassword('');
    setResetError(null);
  }

  async function handleResetPassword(
    event: FormEvent<HTMLFormElement>,
    userId: string,
  ) {
    event.preventDefault();
    if (!household) {
      return;
    }

    setResetError(null);
    setResetFeedback(null);

    const submittedPassword = resetPassword;
    setResetPassword('');

    setResetting(true);
    try {
      const result = await resetMemberPassword(
        household.id,
        userId,
        submittedPassword,
      );
      if (!result.ok) {
        setResetError(result.message);
        return;
      }
      setResetTargetUserId(null);
      setResetFeedback('Kata sandi diganti.');
    } catch {
      setResetError('Gagal menyimpan. Coba lagi beberapa saat lagi.');
    } finally {
      setResetting(false);
    }
  }

  if (household === null) {
    return (
      <section aria-label="Buat rumah tangga">
        <h2>Buat Rumah Tangga</h2>
        <form onSubmit={(event) => void handleCreateHousehold(event)}>
          <div>
            <label htmlFor="household-name">Nama rumah tangga</label>
            <input
              id="household-name"
              type="text"
              value={householdName}
              onChange={(event) => setHouseholdName(event.target.value)}
              required
            />
          </div>
          <div>
            <label htmlFor="member-display-name">Nama tampilan</label>
            <input
              id="member-display-name"
              type="text"
              value={displayName}
              onChange={(event) => setDisplayName(event.target.value)}
              required
            />
          </div>
          <button type="submit" disabled={creating}>
            {creating ? 'Menyimpan...' : 'Buat rumah tangga'}
          </button>
        </form>
        {createError ? <p role="alert">{createError}</p> : null}
      </section>
    );
  }

  return (
    <section aria-label="Anggota rumah tangga">
      <h2>Anggota Rumah Tangga</h2>
      {household.members.length === 0 ? (
        <p>Belum ada anggota.</p>
      ) : (
        <ul>
          {household.members.map((member) => {
            const isResetOpen =
              household.role === 'admin' &&
              member.role !== 'admin' &&
              resetTargetUserId === member.userId;

            return (
              <li key={member.userId}>
                <span>
                  {member.displayName || member.userId} ({member.role})
                </span>
                {household.role === 'admin' && member.role !== 'admin' ? (
                  <>
                    {' '}
                    <button
                      type="button"
                      onClick={() => handleOpenReset(member.userId)}
                      disabled={resetting}
                    >
                      Atur ulang kata sandi
                    </button>
                    {isResetOpen ? (
                      <form
                        onSubmit={(event) =>
                          void handleResetPassword(event, member.userId)
                        }
                      >
                        <div>
                          <label htmlFor={`reset-password-${member.userId}`}>
                            Kata sandi baru
                          </label>
                          <input
                            id={`reset-password-${member.userId}`}
                            type="password"
                            minLength={8}
                            autoComplete="new-password"
                            value={resetPassword}
                            onChange={(event) =>
                              setResetPassword(event.target.value)
                            }
                            required
                          />
                        </div>
                        <button type="submit" disabled={resetting}>
                          {resetting ? 'Menyimpan...' : 'Simpan kata sandi'}
                        </button>
                        <button
                          type="button"
                          onClick={handleCancelReset}
                          disabled={resetting}
                        >
                          Batal
                        </button>
                        {resetError ? <p role="alert">{resetError}</p> : null}
                      </form>
                    ) : null}
                  </>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
      {resetFeedback ? <p role="status">{resetFeedback}</p> : null}

      {household.role === 'admin' ? (
        <div>
          <h3>Tambah Anggota</h3>
          <form onSubmit={(event) => void handleAddMember(event)}>
            <div>
              <label htmlFor="add-member-name">Nama tampilan anggota</label>
              <input
                id="add-member-name"
                type="text"
                value={memberDisplayName}
                onChange={(event) => setMemberDisplayName(event.target.value)}
                required
              />
            </div>
            <div>
              <label htmlFor="add-member-email">Email anggota</label>
              <input
                id="add-member-email"
                type="email"
                value={memberEmail}
                onChange={(event) => setMemberEmail(event.target.value)}
                required
              />
            </div>
            <div>
              <label htmlFor="add-member-password">Kata sandi awal</label>
              <input
                id="add-member-password"
                type="password"
                minLength={8}
                autoComplete="new-password"
                value={initialPassword}
                onChange={(event) => setInitialPassword(event.target.value)}
                required
              />
            </div>
            <button type="submit" disabled={adding}>
              {adding ? 'Membuat...' : 'Buat akun'}
            </button>
          </form>
          {memberError ? <p role="alert">{memberError}</p> : null}
          {memberFeedback ? <p role="status">{memberFeedback}</p> : null}
        </div>
      ) : null}
    </section>
  );
}
