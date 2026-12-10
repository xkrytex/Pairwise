import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  SHEET_TITLE_ID,
  SheetProvider,
  ToastProvider,
} from '../../src/ui/primitives';

const mocks = vi.hoisted(() => ({
  signIn: vi.fn(),
}));

vi.mock('../../src/auth/session', () => ({
  signIn: mocks.signIn,
}));

import { Login } from '../../src/screens/Login';

function renderLogin(onSignedIn = vi.fn()) {
  const result = render(
    <ToastProvider>
      <SheetProvider>
        <div id="app-root" className="app">
          <main className="view">
            <Login onSignedIn={onSignedIn} />
          </main>
        </div>
      </SheetProvider>
    </ToastProvider>,
  );

  return { ...result, onSignedIn };
}

beforeEach(() => {
  mocks.signIn.mockReset().mockResolvedValue({ ok: true });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  Object.defineProperty(navigator, 'onLine', {
    configurable: true,
    value: true,
  });
});

describe('Login', () => {
  test('renders Pairwise title, subtitle, autocomplete attributes, and no bottom navigation', () => {
    const { container } = renderLogin();

    expect(
      screen.getByRole('heading', { level: 1, name: 'Pairwise' }),
    ).toBeTruthy();
    expect(
      screen.getByText('Catatan uang rumah tangga untuk kamu dan pasangan.'),
    ).toBeTruthy();
    expect(
      screen.getByText(
        'Akun dibuat oleh admin rumah tangga. Belum punya akun? Minta admin menambahkanmu dari menu Atur.',
      ),
    ).toBeTruthy();

    const emailInput = screen.getByLabelText('Email') as HTMLInputElement;
    const passwordInput = screen.getByLabelText(
      'Kata sandi',
    ) as HTMLInputElement;
    expect(emailInput.getAttribute('autocomplete')).toBe('email');
    expect(passwordInput.getAttribute('autocomplete')).toBe(
      'current-password',
    );

    expect(screen.queryByRole('navigation')).toBeNull();

    const toastEl = container.querySelector('.toast');
    expect(toastEl).not.toBeNull();
    expect(toastEl?.classList.contains('low')).toBe(true);
  });

  test('shows alert and moves focus to Email when submitting an empty form', () => {
    renderLogin();

    const emailInput = screen.getByLabelText('Email');
    const submitButton = screen.getByRole('button', { name: 'Masuk' });
    submitButton.focus();

    fireEvent.click(submitButton);

    const alert = screen.getByRole('alert');
    expect(alert.textContent).toBe(
      'Tulis email dengan benar. Contoh: nama@gmail.com.',
    );
    expect(document.activeElement).toBe(emailInput);
    expect(mocks.signIn).not.toHaveBeenCalled();
  });

  test('shows alert and moves focus to password when password is shorter than 8 characters', () => {
    renderLogin();

    fireEvent.change(screen.getByLabelText('Email'), {
      target: { value: 'suami@example.com' },
    });
    fireEvent.change(screen.getByLabelText('Kata sandi'), {
      target: { value: '1234567' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Masuk' }));

    const alert = screen.getByRole('alert');
    expect(alert.textContent).toBe('Kata sandi minimal 8 karakter.');
    expect(document.activeElement).toBe(screen.getByLabelText('Kata sandi'));
    expect(mocks.signIn).not.toHaveBeenCalled();
  });

  test('shows plain Indonesian message and never exposes raw Supabase invalid credentials error', async () => {
    mocks.signIn.mockResolvedValueOnce({
      ok: false,
      message: 'Invalid login credentials',
    });

    renderLogin();

    fireEvent.change(screen.getByLabelText('Email'), {
      target: { value: 'suami@example.com' },
    });
    fireEvent.change(screen.getByLabelText('Kata sandi'), {
      target: { value: 'salahsalah' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Masuk' }));

    await waitFor(() => {
      const alert = screen.getByRole('alert');
      expect(alert.textContent).toBeTruthy();
      expect(alert.textContent).not.toContain('Invalid login credentials');
      expect(alert.textContent).toMatch(/email atau kata sandi salah/i);
    });
  });

  test('shows offline Indonesian message on network failure and when offline', async () => {
    mocks.signIn.mockRejectedValueOnce(new TypeError('Failed to fetch'));

    renderLogin();

    fireEvent.change(screen.getByLabelText('Email'), {
      target: { value: 'suami@example.com' },
    });
    fireEvent.change(screen.getByLabelText('Kata sandi'), {
      target: { value: 'rahasia123' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Masuk' }));

    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toBe(
        'Belum tersambung ke internet.',
      );
    });

    Object.defineProperty(navigator, 'onLine', {
      configurable: true,
      value: false,
    });
    fireEvent.click(screen.getByRole('button', { name: 'Masuk' }));

    expect(screen.getByRole('alert').textContent).toBe(
      'Belum tersambung ke internet.',
    );
  });

  test('calls signIn, notifies onSignedIn, and shows top-positioned toast on success', async () => {
    const onSignedIn = vi.fn();
    const { container } = renderLogin(onSignedIn);

    fireEvent.change(screen.getByLabelText('Email'), {
      target: { value: ' suami@example.com ' },
    });
    fireEvent.change(screen.getByLabelText('Kata sandi'), {
      target: { value: 'rahasia123' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Masuk' }));

    await waitFor(() => {
      expect(mocks.signIn).toHaveBeenCalledWith(
        'suami@example.com',
        'rahasia123',
      );
      expect(onSignedIn).toHaveBeenCalledTimes(1);
    });

    const toastEl = container.querySelector('.toast.on.low');
    expect(toastEl).not.toBeNull();
    expect(toastEl?.textContent).toContain('Kamu sudah masuk.');
  });

  test('opens forgot-password sheet with openForgot explanation and restores focus on close', async () => {
    const user = userEvent.setup();
    renderLogin();

    const forgotBtn = screen.getByRole('button', {
      name: 'Lupa kata sandi?',
    });
    await user.click(forgotBtn);

    const dialog = screen.getByRole('dialog');
    expect(dialog.getAttribute('aria-labelledby')).toBe(SHEET_TITLE_ID);
    expect(
      screen.getByRole('heading', { name: 'Lupa kata sandi' }).id,
    ).toBe(SHEET_TITLE_ID);
    expect(
      screen.getByText(
        'Kata sandi anggota diatur ulang oleh admin rumah tangga dari menu Atur. Minta admin membuatkan kata sandi sementara.',
      ),
    ).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Tutup' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(forgotBtn);
  });

  test('displays removed-member notice alert when passed via notice prop', () => {
    const removedMsg =
      'Akunmu sudah dihapus dari rumah tangga ini. Hubungi admin kalau ini keliru.';
    render(
      <ToastProvider>
        <SheetProvider>
          <div id="app-root" className="app">
            <main className="view">
              <Login notice={removedMsg} />
            </main>
          </div>
        </SheetProvider>
      </ToastProvider>,
    );

    expect(screen.getByRole('alert').textContent).toBe(removedMsg);
  });
});
