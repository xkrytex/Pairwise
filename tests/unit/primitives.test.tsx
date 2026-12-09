import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AmountField,
  Card,
  Chips,
  Confirm,
  DangerQuiet,
  Hero,
  Notice,
  PasswordField,
  Row,
  SegmentedControl,
  Sheet,
  SheetProvider,
  ToastProvider,
  useSheet,
  useToast,
} from '../../src/ui/primitives';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('Sheet', () => {
  it('sets inert on #app-root, traps Tab/Shift+Tab, closes once on Esc, and restores focus to opener', async () => {
    const user = userEvent.setup();
    const onCloseSpy = vi.fn();

    function Harness() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <div id="app-root">
            <button type="button" onClick={() => setOpen(true)}>
              Buka sheet
            </button>
          </div>
          <Sheet
            open={open}
            titleId="testSheetTitle"
            onClose={() => {
              onCloseSpy();
              setOpen(false);
            }}
          >
            <h2 id="testSheetTitle">Judul Sheet</h2>
            <input aria-label="Kolom pertama" />
            <button type="button">Tombol kedua</button>
            <button type="button" onClick={() => setOpen(false)}>
              Tombol terakhir
            </button>
          </Sheet>
        </>
      );
    }

    render(<Harness />);

    const opener = screen.getByRole('button', { name: 'Buka sheet' });
    const appRoot = document.getElementById('app-root')!;
    expect(appRoot.hasAttribute('inert')).toBe(false);

    await user.click(opener);

    expect(appRoot.hasAttribute('inert')).toBe(true);
    const dialog = screen.getByRole('dialog');
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(dialog.getAttribute('aria-labelledby')).toBe('testSheetTitle');

    const firstInput = screen.getByLabelText('Kolom pertama');
    const secondBtn = screen.getByRole('button', { name: 'Tombol kedua' });
    const lastBtn = screen.getByRole('button', { name: 'Tombol terakhir' });

    expect(document.activeElement).toBe(firstInput);

    await user.tab();
    expect(document.activeElement).toBe(secondBtn);

    await user.tab();
    expect(document.activeElement).toBe(lastBtn);

    await user.tab();
    expect(document.activeElement).toBe(firstInput);

    await user.tab({ shift: true });
    expect(document.activeElement).toBe(lastBtn);

    await user.keyboard('{Escape}');

    expect(onCloseSpy).toHaveBeenCalledTimes(1);
    expect(appRoot.hasAttribute('inert')).toBe(false);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it('closes when clicking the veil and restores focus via data-restore when original opener is replaced', async () => {
    const user = userEvent.setup();

    function RestoreHarness() {
      const [open, setOpen] = useState(false);
      const [version, setVersion] = useState(1);

      return (
        <>
          <div id="app-root">
            <button
              key={version}
              type="button"
              data-restore="tx-1"
              onClick={() => {
                setOpen(true);
                setVersion(2);
              }}
            >
              Catatan {version}
            </button>
          </div>
          <Sheet open={open} titleId="restoreTitle" onClose={() => setOpen(false)}>
            <h2 id="restoreTitle">Rincian</h2>
            <button type="button">Tutup</button>
          </Sheet>
        </>
      );
    }

    const { container } = render(<RestoreHarness />);
    await user.click(screen.getByRole('button', { name: 'Catatan 1' }));

    const veil = container.querySelector('.veil.on');
    expect(veil).not.toBeNull();
    await user.click(veil!);

    const rebuiltOpener = screen.getByRole('button', { name: 'Catatan 2' });
    expect(document.activeElement).toBe(rebuiltOpener);
  });

  it('supports SheetProvider/useSheet outside #app-root, pushes history, closes on popstate, and swaps nested sheets seamlessly', async () => {
    const user = userEvent.setup();
    const pushStateSpy = vi.spyOn(window.history, 'pushState');
    const backSpy = vi.spyOn(window.history, 'back').mockImplementation(() => {});

    function InnerContent() {
      const { openSheet, closeSheet, isOpen } = useSheet();
      return (
        <div id="app-root" data-sheet-open={String(isOpen)}>
          <button
            type="button"
            onClick={(e) =>
              openSheet(
                <>
                  <h2 id="sheetTitle">Sheet Satu</h2>
                  <button
                    type="button"
                    onClick={() =>
                      openSheet(
                        <>
                          <h2 id="sheetTitle">Sheet Dua</h2>
                          <button type="button" onClick={closeSheet}>
                            Selesai
                          </button>
                        </>,
                      )
                    }
                  >
                    Lanjut ke Dua
                  </button>
                </>,
                e.currentTarget,
              )
            }
          >
            Buka Context Sheet
          </button>
        </div>
      );
    }

    render(
      <SheetProvider>
        <InnerContent />
      </SheetProvider>,
    );

    const trigger = screen.getByRole('button', { name: 'Buka Context Sheet' });
    await user.click(trigger);

    expect(pushStateSpy).toHaveBeenCalledTimes(1);
    expect(pushStateSpy).toHaveBeenCalledWith(
      { pairwiseSheet: expect.any(Number) },
      '',
    );

    const appRoot = document.getElementById('app-root')!;
    const dialog = screen.getByRole('dialog');
    expect(appRoot.contains(dialog)).toBe(false);
    expect(appRoot.hasAttribute('inert')).toBe(true);
    expect(screen.getByRole('heading', { name: 'Sheet Satu' })).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Lanjut ke Dua' }));
    expect(pushStateSpy).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('heading', { name: 'Sheet Dua' })).toBeTruthy();

    act(() => {
      window.dispatchEvent(new PopStateEvent('popstate', { state: null }));
    });
    expect(backSpy).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(trigger);

    await user.click(trigger);
    expect(screen.getByRole('dialog')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Lanjut ke Dua' }));
    await user.click(screen.getByRole('button', { name: 'Selesai' }));
    expect(backSpy).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('keeps newly opened sheet open across synchronous closeSheet(); openSheet() and delayed async popstate', async () => {
    const user = userEvent.setup();
    const pushStateSpy = vi.spyOn(window.history, 'pushState');
    const replaceStateSpy = vi.spyOn(window.history, 'replaceState');
    const backSpy = vi.spyOn(window.history, 'back').mockImplementation(() => {});

    function RaceHarness() {
      const { openSheet, closeSheet } = useSheet();
      return (
        <div id="app-root">
          <button
            type="button"
            onClick={(e) =>
              openSheet(
                <>
                  <h2 id="sheetTitle">Sheet Awal</h2>
                  <button type="button" onClick={closeSheet}>
                    Tutup Awal
                  </button>
                </>,
                e.currentTarget,
              )
            }
          >
            Buka Awal
          </button>
          <button
            type="button"
            onClick={(e) => {
              closeSheet();
              openSheet(
                <>
                  <h2 id="sheetTitle">Sheet Baru Sinkron</h2>
                  <button type="button" onClick={closeSheet}>
                    Tutup Baru
                  </button>
                </>,
                e.currentTarget,
              );
            }}
          >
            Tutup Lalu Buka
          </button>
          <button
            type="button"
            onClick={(e) =>
              openSheet(
                <>
                  <h2 id="sheetTitle">Sheet Setelah Back</h2>
                  <button type="button" onClick={closeSheet}>
                    Tutup Setelah Back
                  </button>
                </>,
                e.currentTarget,
              )
            }
          >
            Buka Baru
          </button>
        </div>
      );
    }

    render(
      <SheetProvider>
        <RaceHarness />
      </SheetProvider>,
    );

    // Case 1: synchronous closeSheet(); openSheet(...) cancels pending back and reuses history entry.
    await user.click(screen.getByRole('button', { name: 'Buka Awal' }));
    expect(pushStateSpy).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Tutup Lalu Buka' }));
    await act(async () => {
      await Promise.resolve();
    });

    expect(backSpy).not.toHaveBeenCalled();
    expect(pushStateSpy).toHaveBeenCalledTimes(1);
    expect(replaceStateSpy).toHaveBeenCalledWith(
      { pairwiseSheet: expect.any(Number) },
      '',
    );
    expect(
      screen.getByRole('heading', { name: 'Sheet Baru Sinkron' }),
    ).toBeTruthy();

    // Case 2: back() already ran, new sheet opens, then delayed popstate from the older back arrives.
    await user.click(screen.getByRole('button', { name: 'Tutup Baru' }));
    expect(backSpy).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Buka Baru' }));
    expect(
      screen.getByRole('heading', { name: 'Sheet Setelah Back' }),
    ).toBeTruthy();

    act(() => {
      window.dispatchEvent(new PopStateEvent('popstate', { state: null }));
    });
    expect(
      screen.getByRole('heading', { name: 'Sheet Setelah Back' }),
    ).toBeTruthy();

    // Subsequent user back still closes the newer sheet.
    act(() => {
      window.dispatchEvent(new PopStateEvent('popstate', { state: null }));
    });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('resets scrollTop to 0 when opening and when swapping sheet content', async () => {
    const user = userEvent.setup();

    function ScrollHarness() {
      const { openSheet, closeSheet } = useSheet();
      return (
        <div id="app-root">
          <button
            type="button"
            onClick={(e) =>
              openSheet(
                <>
                  <h2 id="sheetTitle">Panjang Satu</h2>
                  <button
                    type="button"
                    onClick={() =>
                      openSheet(
                        <>
                          <h2 id="sheetTitle">Panjang Dua</h2>
                          <button type="button" onClick={closeSheet}>
                            Tutup
                          </button>
                        </>,
                      )
                    }
                  >
                    Tukar Isi
                  </button>
                </>,
                e.currentTarget,
              )
            }
          >
            Buka Scroll
          </button>
        </div>
      );
    }

    render(
      <SheetProvider>
        <ScrollHarness />
      </SheetProvider>,
    );

    await user.click(screen.getByRole('button', { name: 'Buka Scroll' }));
    const dialog = screen.getByRole('dialog');
    dialog.scrollTop = 180;
    expect(dialog.scrollTop).toBe(180);

    await user.click(screen.getByRole('button', { name: 'Tukar Isi' }));
    expect(screen.getByRole('heading', { name: 'Panjang Dua' })).toBeTruthy();
    expect(dialog.scrollTop).toBe(0);

    dialog.scrollTop = 120;
    await user.click(screen.getByRole('button', { name: 'Tutup' }));
    await act(async () => {
      window.dispatchEvent(new PopStateEvent('popstate', { state: null }));
    });
    await user.click(screen.getByRole('button', { name: 'Buka Scroll' }));
    expect(screen.getByRole('dialog').scrollTop).toBe(0);
  });
});

describe('Toast', () => {
  it('shows message in role="status" and dismisses after 5500ms', () => {
    vi.useFakeTimers();

    function ToastHarness() {
      const { say } = useToast();
      return (
        <button type="button" onClick={() => say('Catatan tersimpan.')}>
          Simpan
        </button>
      );
    }

    render(
      <ToastProvider>
        <ToastHarness />
      </ToastProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Simpan' }));

    const status = screen.getByRole('status');
    expect(status.textContent).toContain('Catatan tersimpan.');
    expect(status.classList.contains('on')).toBe(true);
    expect(status.classList.contains('low')).toBe(false);

    act(() => {
      vi.advanceTimersByTime(5499);
    });
    expect(screen.getByRole('status').textContent).toContain('Catatan tersimpan.');

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.getByRole('status').textContent).toBe('');
    expect(screen.getByRole('status').classList.contains('on')).toBe(false);
  });

  it('resets the 5500ms timer when say() is called again', () => {
    vi.useFakeTimers();

    function ResetHarness() {
      const { say } = useToast();
      return (
        <>
          <button type="button" onClick={() => say('Pertama')}>
            Satu
          </button>
          <button type="button" onClick={() => say('Kedua')}>
            Dua
          </button>
        </>
      );
    }

    render(
      <ToastProvider>
        <ResetHarness />
      </ToastProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Satu' }));
    act(() => {
      vi.advanceTimersByTime(4000);
    });

    fireEvent.click(screen.getByRole('button', { name: 'Dua' }));
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(screen.getByRole('status').textContent).toContain('Kedua');

    act(() => {
      vi.advanceTimersByTime(3500);
    });
    expect(screen.getByRole('status').textContent).toBe('');
  });

  it('runs action callback and dismisses toast when action button is clicked, and supports top position', async () => {
    const user = userEvent.setup();
    const undoSpy = vi.fn();

    function ActionToastHarness() {
      const { say } = useToast();
      return (
        <button
          type="button"
          onClick={() =>
            say('Catatan dihapus.', { label: 'Batalkan', run: undoSpy })
          }
        >
          Hapus
        </button>
      );
    }

    render(
      <ToastProvider position="top">
        <ActionToastHarness />
      </ToastProvider>,
    );

    await user.click(screen.getByRole('button', { name: 'Hapus' }));

    const status = screen.getByRole('status');
    expect(status.classList.contains('low')).toBe(true);
    expect(status.textContent).toContain('Catatan dihapus.');

    const undoBtn = screen.getByRole('button', { name: 'Batalkan' });
    await user.click(undoBtn);

    expect(undoSpy).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('status').textContent).toBe('');
  });

  it('allows dynamic toast positioning via setPosition when position prop is omitted', async () => {
    const user = userEvent.setup();

    function PositionHarness() {
      const { setPosition } = useToast();
      return (
        <>
          <button type="button" onClick={() => setPosition('top')}>
            Atas
          </button>
          <button type="button" onClick={() => setPosition('above-nav')}>
            Bawah
          </button>
        </>
      );
    }

    render(
      <ToastProvider>
        <PositionHarness />
      </ToastProvider>,
    );

    expect(screen.getByRole('status').classList.contains('low')).toBe(false);
    await user.click(screen.getByRole('button', { name: 'Atas' }));
    expect(screen.getByRole('status').classList.contains('low')).toBe(true);
    await user.click(screen.getByRole('button', { name: 'Bawah' }));
    expect(screen.getByRole('status').classList.contains('low')).toBe(false);
  });
});

describe('AmountField', () => {
  it('reads "1,2jt" as "Terbaca Rp1.200.000" and leaves reading empty for "abc"', async () => {
    const user = userEvent.setup();

    function AmountHarness() {
      const [val, setVal] = useState('');
      return (
        <AmountField
          id="amt"
          label="Jumlah"
          value={val}
          onChange={setVal}
          hint="Contoh: 38rb atau 1,5jt"
        />
      );
    }

    render(<AmountHarness />);

    const input = screen.getByLabelText('Jumlah') as HTMLInputElement;
    expect(input.getAttribute('inputmode')).toBe('decimal');
    expect(input.classList.contains('amount')).toBe(true);

    const liveRegion = document.querySelector('.read[aria-live="polite"]');
    expect(liveRegion).not.toBeNull();
    expect(liveRegion?.textContent).toBe('');

    await user.type(input, '1,2jt');
    expect(liveRegion?.textContent).toBe('Terbaca Rp1.200.000');

    await user.clear(input);
    await user.type(input, 'abc');
    expect(liveRegion?.textContent).toBe('');

    await user.clear(input);
    await user.type(input, '0');
    expect(liveRegion?.textContent).toBe('Terbaca Rp0');
  });

  it('renders error alert and aria-invalid when error prop is provided', () => {
    render(
      <AmountField
        id="amt-err"
        label="Jumlah"
        value=""
        onChange={() => {}}
        error="Tulis jumlahnya dulu."
      />,
    );

    const input = screen.getByLabelText('Jumlah');
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByRole('alert').textContent).toBe('Tulis jumlahnya dulu.');
  });
});

describe('PasswordField', () => {
  it('toggles input type and aria-pressed while keeping aria-label fixed at "Tampilkan kata sandi"', async () => {
    const user = userEvent.setup();

    function PwHarness() {
      const [pw, setPw] = useState('rahasia123');
      return (
        <PasswordField
          id="lpw"
          label="Kata sandi"
          value={pw}
          onChange={setPw}
          autoComplete="current-password"
        />
      );
    }

    render(<PwHarness />);

    const input = screen.getByLabelText('Kata sandi') as HTMLInputElement;
    const toggle = screen.getByRole('button', { name: 'Tampilkan kata sandi' });

    expect(input.type).toBe('password');
    expect(input.autocomplete).toBe('current-password');
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    expect(toggle.getAttribute('aria-label')).toBe('Tampilkan kata sandi');

    const eyeMarkup = toggle.innerHTML;

    await user.click(toggle);

    expect(input.type).toBe('text');
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    expect(toggle.getAttribute('aria-label')).toBe('Tampilkan kata sandi');
    expect(toggle.innerHTML).not.toBe(eyeMarkup);

    await user.click(toggle);

    expect(input.type).toBe('password');
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    expect(toggle.getAttribute('aria-label')).toBe('Tampilkan kata sandi');
  });
});

describe('Row', () => {
  it('renders as a single button with accessible name containing title and amount when onClick is provided', async () => {
    const user = userEvent.setup();
    const clickSpy = vi.fn();

    render(
      <Row
        title="Bakso"
        meta="Dapur, Tunai, Kamu"
        right="Rp25.000"
        onClick={clickSpy}
        restoreKey="tx-bakso"
      />,
    );

    const buttons = screen.getAllByRole('button');
    expect(buttons).toHaveLength(1);

    const btn = buttons[0];
    expect(btn.classList.contains('row')).toBe(true);
    expect(btn.classList.contains('rowbtn')).toBe(true);
    expect(btn.getAttribute('data-restore')).toBe('tx-bakso');
    const chev = btn.querySelector('svg.chev');
    expect(chev).not.toBeNull();
    expect(chev?.getAttribute('aria-hidden')).toBe('true');

    const matched = screen.getByRole('button', {
      name: /Bakso.*Rp25\.000/,
    });
    expect(matched).toBe(btn);

    await user.click(btn);
    expect(clickSpy).toHaveBeenCalledTimes(1);
  });

  it('renders .more class and chevron icon when more={true}', () => {
    render(
      <Row
        title="Riwayat lengkap"
        meta="12 catatan periode ini"
        onClick={() => {}}
        more
      />,
    );

    const btn = screen.getByRole('button', { name: /Riwayat lengkap/ });
    expect(btn.classList.contains('row')).toBe(true);
    expect(btn.classList.contains('rowbtn')).toBe(true);
    expect(btn.classList.contains('more')).toBe(true);
    expect(btn.querySelector('svg.chev')).not.toBeNull();
  });

  it('renders a non-button .row with extra slot when onClick is omitted', () => {
    const { container } = render(
      <Row
        title="Listrik"
        meta="10 Des, tertutup rencana"
        right="Rp300.000"
        extra={<button type="button">Tandai dibayar</button>}
      />,
    );

    const rowEl = container.querySelector('div.row');
    expect(rowEl).not.toBeNull();
    expect(rowEl?.classList.contains('rowbtn')).toBe(false);
    expect(
      screen.getByRole('button', { name: 'Tandai dibayar' }),
    ).toBeTruthy();
  });
});

describe('Chips, SegmentedControl, Card, Notice, Hero, DangerQuiet, Confirm', () => {
  it('renders Chips inside fieldset + legend with aria-pressed options', async () => {
    const user = userEvent.setup();
    const onChangeSpy = vi.fn();

    render(
      <Chips
        legend="Kategori"
        options={[
          { value: 'dapur', label: 'Dapur' },
          { value: 'jajan', label: 'Jajan' },
        ]}
        value="dapur"
        onChange={onChangeSpy}
      />,
    );

    const group = screen.getByRole('group', { name: 'Kategori' });
    expect(group.tagName).toBe('FIELDSET');
    expect(group.classList.contains('chips')).toBe(true);

    const dapurBtn = screen.getByRole('button', { name: 'Dapur' });
    const jajanBtn = screen.getByRole('button', { name: 'Jajan' });
    expect(dapurBtn.getAttribute('aria-pressed')).toBe('true');
    expect(jajanBtn.getAttribute('aria-pressed')).toBe('false');

    await user.click(jajanBtn);
    expect(onChangeSpy).toHaveBeenCalledWith('jajan');
  });

  it('renders SegmentedControl with role="group" and aria-pressed buttons', async () => {
    const user = userEvent.setup();
    const onChangeSpy = vi.fn();

    render(
      <SegmentedControl
        label="Tampilan"
        options={[
          { value: 'light', label: 'Terang' },
          { value: 'dark', label: 'Gelap' },
          { value: 'auto', label: 'Ikuti HP' },
        ]}
        value="auto"
        onChange={onChangeSpy}
      />,
    );

    const group = screen.getByRole('group', { name: 'Tampilan' });
    expect(group.classList.contains('seg-ctl')).toBe(true);
    expect(
      screen.getByRole('button', { name: 'Ikuti HP' }).getAttribute('aria-pressed'),
    ).toBe('true');

    await user.click(screen.getByRole('button', { name: 'Gelap' }));
    expect(onChangeSpy).toHaveBeenCalledWith('dark');
  });

  it('supports SegmentedControl labelledBy without label', () => {
    render(
      <>
        <h2 id="segHeading">Penghasilanmu</h2>
        <SegmentedControl
          labelledBy="segHeading"
          options={[
            { value: 'tetap', label: 'Gaji tetap' },
            { value: 'tentu', label: 'Tidak tentu' },
          ]}
          value="tetap"
          onChange={() => {}}
        />
      </>,
    );

    const group = screen.getByRole('group', { name: 'Penghasilanmu' });
    expect(group.getAttribute('aria-labelledby')).toBe('segHeading');
    expect(group.hasAttribute('aria-label')).toBe(false);
  });

  it('renders Card, Notice, Hero, DangerQuiet and Confirm with prototype classes', async () => {
    const user = userEvent.setup();
    const onBack = vi.fn();
    const onSettings = vi.fn();
    const onDelete = vi.fn();
    const onConfirm = vi.fn();
    const onCancel = vi.fn();

    const { container } = render(
      <>
        <Hero
          title="Dompet"
          back
          onBack={onBack}
          onSettings={onSettings}
          tone="save"
          sync={<span className="sync">Tersinkron 06.00</span>}
        >
          <p className="headline md">Rp1.000.000 siap pakai</p>
        </Hero>
        <Card padded>
          <Notice
            title="HP ini tidak tersambung internet"
            tone="red"
            actions={<button type="button">Lihat caranya</button>}
          >
            Catatan tetap tersimpan di HP ini.
          </Notice>
          <DangerQuiet label="Hapus catatan" onClick={onDelete} />
        </Card>
        <Confirm
          title="Hapus catatan?"
          body="Saldo akan berubah kembali."
          confirmLabel="Hapus"
          onConfirm={onConfirm}
          onCancel={onCancel}
        />
      </>,
    );

    const h1 = screen.getByRole('heading', { level: 1, name: 'Dompet' });
    expect(h1.tabIndex).toBe(-1);
    expect(h1.classList.contains('screen-title')).toBe(true);
    expect(container.querySelector('.hero.on-hero.tone-save')).not.toBeNull();
    expect(container.querySelector('.card.p')).not.toBeNull();
    expect(container.querySelector('.notice.red')).not.toBeNull();

    await user.click(screen.getByRole('button', { name: 'Kembali' }));
    expect(onBack).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: 'Atur' }));
    expect(onSettings).toHaveBeenCalledTimes(1);

    const dangerQuiet = screen.getByRole('button', { name: 'Hapus catatan' });
    expect(dangerQuiet.classList.contains('danger-quiet')).toBe(true);
    await user.click(dangerQuiet);
    expect(onDelete).toHaveBeenCalledTimes(1);

    const confirmBtn = screen.getByRole('button', { name: 'Hapus' });
    expect(confirmBtn.classList.contains('danger')).toBe(true);
    await user.click(confirmBtn);
    expect(onConfirm).toHaveBeenCalledTimes(1);

    const cancelBtn = screen.getByRole('button', { name: 'Batal' });
    expect(cancelBtn.classList.contains('secondary')).toBe(true);
    await user.click(cancelBtn);
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('closes SheetProvider automatically when Confirm Batal is clicked without onCancel, and renders login Hero', async () => {
    const user = userEvent.setup();

    function ConfirmHarness() {
      const { openSheet } = useSheet();
      return (
        <div id="app-root">
          <Hero title="Pairwise" tone="login">
            <p className="lead">Catatan uang rumah tangga.</p>
          </Hero>
          <button
            type="button"
            onClick={(e) =>
              openSheet(
                <Confirm
                  title="Hapus?"
                  body="Yakin hapus?"
                  confirmLabel="Ya, hapus"
                  onConfirm={() => {}}
                />,
                e.currentTarget,
              )
            }
          >
            Minta konfirmasi
          </button>
        </div>
      );
    }

    const { container } = render(
      <SheetProvider>
        <ConfirmHarness />
      </SheetProvider>,
    );

    expect(container.querySelector('.hero.login-hero')).not.toBeNull();
    const h1 = screen.getByRole('heading', { level: 1, name: 'Pairwise' });
    expect(h1.classList.contains('headline')).toBe(true);
    expect(h1.classList.contains('screen-title')).toBe(true);
    expect(screen.queryByRole('button', { name: 'Kembali' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Atur' })).toBeNull();

    const openBtn = screen.getByRole('button', { name: 'Minta konfirmasi' });
    await user.click(openBtn);
    expect(screen.getByRole('dialog')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Batal' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(openBtn);
  });
});
