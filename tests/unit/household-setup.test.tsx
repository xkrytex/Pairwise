import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { Household } from '../../src/household/household';

const mocks = vi.hoisted(() => ({
  createHousehold: vi.fn(),
  createMember: vi.fn(),
  resetMemberPassword: vi.fn(),
}));

vi.mock('../../src/household/household', () => ({
  createHousehold: mocks.createHousehold,
}));

vi.mock('../../src/household/members', () => ({
  createMember: mocks.createMember,
  resetMemberPassword: mocks.resetMemberPassword,
}));

import { HouseholdSetup } from '../../src/dev/HouseholdSetup';

function makeHousehold(overrides: Partial<Household> = {}): Household {
  return {
    id: 'hh-1',
    name: 'Keluarga Harmoni',
    payday: 25,
    timezone: 'Asia/Jakarta',
    role: 'admin',
    settings: {
      setupDone: true,
      savePct: 20,
      windfallPct: 50,
      periodMode: 'payday',
    },
    members: [
      {
        userId: 'user-1',
        displayName: 'Suami',
        role: 'admin',
        incomeKind: 'fixed',
        monthlyAllowance: null,
      },
      {
        userId: 'user-2',
        displayName: 'Istri',
        role: 'member',
        incomeKind: 'fixed',
        monthlyAllowance: null,
      },
    ],
    ...overrides,
  };
}

beforeEach(() => {
  mocks.createHousehold.mockReset().mockResolvedValue('hh-1');
  mocks.createMember.mockReset().mockResolvedValue({
    ok: true,
    userId: 'user-3',
  });
  mocks.resetMemberPassword.mockReset().mockResolvedValue({ ok: true });
});

afterEach(() => {
  cleanup();
});

describe('HouseholdSetup', () => {
  test('renders create-household form when household is null and creates household', async () => {
    const onHouseholdUpdated = vi.fn().mockResolvedValue(undefined);
    render(
      <HouseholdSetup
        household={null}
        onHouseholdUpdated={onHouseholdUpdated}
      />,
    );

    fireEvent.change(screen.getByLabelText('Nama rumah tangga'), {
      target: { value: 'Keluarga Harmoni' },
    });
    fireEvent.change(screen.getByLabelText('Nama tampilan'), {
      target: { value: 'Suami' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Buat rumah tangga' }));

    await waitFor(() => {
      expect(mocks.createHousehold).toHaveBeenCalledWith(
        'Keluarga Harmoni',
        'Suami',
      );
      expect(onHouseholdUpdated).toHaveBeenCalledTimes(1);
    });
  });

  test('renders member creation form only for admin and shows reset button only on non-admin members', () => {
    const { rerender } = render(
      <HouseholdSetup
        household={makeHousehold()}
        onHouseholdUpdated={vi.fn()}
      />,
    );

    expect(screen.getByRole('button', { name: 'Buat akun' })).toBeTruthy();
    expect(
      screen.getAllByRole('button', { name: 'Atur ulang kata sandi' }),
    ).toHaveLength(1);

    rerender(
      <HouseholdSetup
        household={makeHousehold({ role: 'member' })}
        onHouseholdUpdated={vi.fn()}
      />,
    );

    expect(screen.queryByRole('button', { name: 'Buat akun' })).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Atur ulang kata sandi' }),
    ).toBeNull();
  });

  test('creates member, shows feedback, clears inputs including password, and refreshes household', async () => {
    const onHouseholdUpdated = vi.fn().mockResolvedValue(undefined);
    render(
      <HouseholdSetup
        household={makeHousehold()}
        onHouseholdUpdated={onHouseholdUpdated}
      />,
    );

    const nameInput = screen.getByLabelText(
      'Nama tampilan anggota',
    ) as HTMLInputElement;
    const emailInput = screen.getByLabelText(
      'Email anggota',
    ) as HTMLInputElement;
    const passwordInput = screen.getByLabelText(
      'Kata sandi awal',
    ) as HTMLInputElement;

    fireEvent.change(nameInput, { target: { value: 'Anak' } });
    fireEvent.change(emailInput, { target: { value: 'anak@example.com' } });
    fireEvent.change(passwordInput, { target: { value: 'SandiKuat123' } });
    fireEvent.click(screen.getByRole('button', { name: 'Buat akun' }));

    await waitFor(() => {
      expect(mocks.createMember).toHaveBeenCalledWith(
        'hh-1',
        'anak@example.com',
        'Anak',
        'SandiKuat123',
      );
      expect(screen.getByRole('status').textContent).toBe(
        'Akun dibuat. Masukkan email dan kata sandi ini di HP anggota.',
      );
    });

    expect(nameInput.value).toBe('');
    expect(emailInput.value).toBe('');
    expect(passwordInput.value).toBe('');
    expect(onHouseholdUpdated).toHaveBeenCalledTimes(1);
  });

  test('shows error alert and clears password when createMember returns error', async () => {
    mocks.createMember.mockResolvedValueOnce({
      ok: false,
      message: 'Email ini sudah dipakai akun lain. Pakai email lain.',
    });
    render(
      <HouseholdSetup
        household={makeHousehold()}
        onHouseholdUpdated={vi.fn()}
      />,
    );

    const passwordInput = screen.getByLabelText(
      'Kata sandi awal',
    ) as HTMLInputElement;

    fireEvent.change(screen.getByLabelText('Nama tampilan anggota'), {
      target: { value: 'Istri' },
    });
    fireEvent.change(screen.getByLabelText('Email anggota'), {
      target: { value: 'istri@example.com' },
    });
    fireEvent.change(passwordInput, { target: { value: 'SandiKuat123' } });
    fireEvent.click(screen.getByRole('button', { name: 'Buat akun' }));

    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toBe(
        'Email ini sudah dipakai akun lain. Pakai email lain.',
      );
    });
    expect(passwordInput.value).toBe('');
  });

  test('opens inline password reset form, handles errors, cancel, and success', async () => {
    render(
      <HouseholdSetup
        household={makeHousehold()}
        onHouseholdUpdated={vi.fn()}
      />,
    );

    fireEvent.click(
      screen.getByRole('button', { name: 'Atur ulang kata sandi' }),
    );
    const resetInput = screen.getByLabelText(
      'Kata sandi baru',
    ) as HTMLInputElement;

    mocks.resetMemberPassword.mockResolvedValueOnce({
      ok: false,
      message: 'Kata sandi minimal 8 karakter.',
    });
    fireEvent.change(resetInput, { target: { value: 'pendek' } });
    fireEvent.click(screen.getByRole('button', { name: 'Simpan kata sandi' }));

    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toBe(
        'Kata sandi minimal 8 karakter.',
      );
    });
    expect(resetInput.value).toBe('');

    fireEvent.click(screen.getByRole('button', { name: 'Batal' }));
    expect(screen.queryByLabelText('Kata sandi baru')).toBeNull();

    fireEvent.click(
      screen.getByRole('button', { name: 'Atur ulang kata sandi' }),
    );
    const nextResetInput = screen.getByLabelText(
      'Kata sandi baru',
    ) as HTMLInputElement;
    fireEvent.change(nextResetInput, { target: { value: 'SandiBaru123' } });
    fireEvent.click(screen.getByRole('button', { name: 'Simpan kata sandi' }));

    await waitFor(() => {
      expect(mocks.resetMemberPassword).toHaveBeenLastCalledWith(
        'hh-1',
        'user-2',
        'SandiBaru123',
      );
      expect(screen.getByRole('status').textContent).toBe(
        'Kata sandi diganti.',
      );
    });

    expect(screen.queryByLabelText('Kata sandi baru')).toBeNull();
  });
});
