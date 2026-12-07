import { useState, type FormEvent } from 'react';
import {
  addMember,
  createHousehold,
  type Household,
} from '../household/household';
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

  const [memberEmail, setMemberEmail] = useState('');
  const [memberDisplayName, setMemberDisplayName] = useState('');
  const [memberError, setMemberError] = useState<string | null>(null);
  const [memberFeedback, setMemberFeedback] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);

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

    const trimmedEmail = memberEmail.trim();
    const trimmedName = memberDisplayName.trim();
    if (!trimmedEmail || !trimmedName) {
      setMemberError('Email anggota dan nama tampilan wajib diisi.');
      return;
    }

    setAdding(true);
    try {
      const result = await addMember(household.id, trimmedEmail, trimmedName);
      if (!result.ok) {
        setMemberError(result.message);
        return;
      }
      setMemberEmail('');
      setMemberDisplayName('');
      setMemberFeedback('Anggota berhasil ditambahkan.');
      await onHouseholdUpdated();
    } finally {
      setAdding(false);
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
          {household.members.map((member) => (
            <li key={member.userId}>
              {member.displayName || member.userId} ({member.role})
            </li>
          ))}
        </ul>
      )}

      {household.role === 'admin' ? (
        <div>
          <h3>Tambah Anggota</h3>
          <form onSubmit={(event) => void handleAddMember(event)}>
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
              <label htmlFor="add-member-name">Nama tampilan anggota</label>
              <input
                id="add-member-name"
                type="text"
                value={memberDisplayName}
                onChange={(event) => setMemberDisplayName(event.target.value)}
                required
              />
            </div>
            <button type="submit" disabled={adding}>
              {adding ? 'Menambahkan...' : 'Tambah anggota'}
            </button>
          </form>
          {memberError ? <p role="alert">{memberError}</p> : null}
          {memberFeedback ? <p role="status">{memberFeedback}</p> : null}
        </div>
      ) : null}
    </section>
  );
}
