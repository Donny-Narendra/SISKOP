import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import PrinterSettingsModal, {
  savePrinterSettingsDraft,
  triggerPrinterTestReceipt,
  updatePrinterDraft,
} from './PrinterSettingsModal';
import {
  DEFAULT_POS_PRINTER_CONFIG,
  disconnectBluetoothPrinter,
  getPrinterStorageKey,
  loadPrinterConfig,
  type PosPrinterConfig,
} from '../../services/posPrinterService';
import * as posReceiptPrinter from '../../utils/posReceiptPrinter';

const mockShowToast = vi.fn();

vi.mock('../../context/FeedbackContext', () => ({
  useFeedback: () => ({
    showToast: mockShowToast,
    showConfirm: vi.fn(),
    showAlert: vi.fn(),
  }),
}));

const mockStorage: Record<string, string> = {};
const localStorageMock = {
  getItem: vi.fn((key: string) => (key in mockStorage ? mockStorage[key] : null)),
  setItem: vi.fn((key: string, value: string) => {
    mockStorage[key] = String(value);
  }),
  removeItem: vi.fn((key: string) => {
    delete mockStorage[key];
  }),
  clear: vi.fn(() => {
    for (const key in mockStorage) {
      delete mockStorage[key];
    }
  }),
};

Object.defineProperty(globalThis, 'localStorage', {
  value: localStorageMock,
  writable: true,
});

describe('PrinterSettingsModal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    localStorageMock.clear();
    disconnectBluetoothPrinter();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    disconnectBluetoothPrinter();
  });

  it('tidak merender apa pun saat isOpen bernilai false', () => {
    const html = renderToStaticMarkup(
      <PrinterSettingsModal
        isOpen={false}
        onClose={vi.fn()}
        userId="kasir-01"
        cashierName="Siti Kasir"
        config={DEFAULT_POS_PRINTER_CONFIG}
        onSave={vi.fn()}
      />
    );
    expect(html).toBe('');
  });

  it('merender identitas kasir aktif, banner lokal perangkat, 3 mode koneksi, kontrol kertas/salinan, dan tombol aksi', () => {
    const html = renderToStaticMarkup(
      <PrinterSettingsModal
        isOpen={true}
        onClose={vi.fn()}
        userId="kasir-01"
        cashierName="Siti Kasir"
        config={DEFAULT_POS_PRINTER_CONFIG}
        onSave={vi.fn()}
      />
    );

    expect(html).toContain('Pengaturan Printer Kasir');
    expect(html).toContain('Siti Kasir');
    expect(html).toContain('localStorage');
    expect(html).toContain('0 query server');
    expect(html).toContain('Driver Printer Sistem (PC / Laptop)');
    expect(html).toContain('Bluetooth Langsung (Tablet / HP / Laptop)');
    expect(html).toContain('RawBT Bluetooth (Android)');
    expect(html).toContain('58mm');
    expect(html).toContain('80mm');
    expect(html).toContain('1x');
    expect(html).toContain('2x');
    expect(html).toContain('Cetak Otomatis Setelah Bayar');
    expect(html).toContain('Buka Laci Kasir (Cash Drawer)');
    expect(html).toContain('data-testid="cash-drawer-browser-note"');
    expect(html).toContain('Tes Cetak Struk');
    expect(html).toContain('Simpan Pengaturan');

    const buttons = html.match(/<button[^>]*>/g) || [];
    expect(buttons.length).toBeGreaterThanOrEqual(8);
    for (const btn of buttons) {
      expect(btn).toContain('type="button"');
    }
  });

  it('menampilkan panel Bluetooth dan info ramah saat Web Bluetooth tidak didukung browser', () => {
    vi.stubGlobal('navigator', {});

    const bluetoothConfig: PosPrinterConfig = {
      ...DEFAULT_POS_PRINTER_CONFIG,
      mode: 'bluetooth',
      paperWidth: '80mm',
      autoPrint: true,
    };

    const html = renderToStaticMarkup(
      <PrinterSettingsModal
        isOpen={true}
        onClose={vi.fn()}
        userId="kasir-bt"
        cashierName="Andi Tablet"
        config={bluetoothConfig}
        onSave={vi.fn()}
      />
    );

    expect(html).toContain('data-testid="bluetooth-connection-panel"');
    expect(html).toContain('Terputus');
    expect(html).toContain('data-testid="bluetooth-unsupported-notice"');
    expect(html).toContain('Cari &amp; Sambungkan Printer Bluetooth');
    expect(html).not.toContain('data-testid="cash-drawer-browser-note"');
  });

  it('mengubah mode (browser -> rawbt), ukuran kertas (58mm -> 80mm), toggle autoPrint, dan menyimpan ke localStorage per userId + memanggil onSave', () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);

    const onSave = vi.fn();
    const onClose = vi.fn();

    let draft: PosPrinterConfig = { ...DEFAULT_POS_PRINTER_CONFIG };
    draft = updatePrinterDraft(draft, { mode: 'rawbt' });
    draft = updatePrinterDraft(draft, { paperWidth: '80mm' });
    draft = updatePrinterDraft(draft, { autoPrint: !draft.autoPrint });
    draft = updatePrinterDraft(draft, { copies: 2, openCashDrawer: true });

    const saved = savePrinterSettingsDraft({
      userId: 'kasir-android-07',
      draftConfig: draft,
      onSave,
      onClose,
      showToast: mockShowToast,
    });

    const expectedConfig: PosPrinterConfig = {
      mode: 'rawbt',
      paperWidth: '80mm',
      autoPrint: true,
      copies: 2,
      openCashDrawer: true,
      bluetoothDeviceName: null,
      bluetoothDeviceId: null,
    };

    expect(saved).toEqual(expectedConfig);
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave).toHaveBeenCalledWith(expectedConfig);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(mockShowToast).toHaveBeenCalledWith(
      expect.stringContaining('berhasil disimpan'),
      'success'
    );

    const storageKey = getPrinterStorageKey('kasir-android-07');
    expect(storageKey).toBe('siskop_pos_printer_v1_kasir-android-07');
    expect(localStorageMock.setItem).toHaveBeenCalledWith(
      storageKey,
      JSON.stringify(expectedConfig)
    );
    expect(loadPrinterConfig('kasir-android-07')).toEqual(expectedConfig);
    expect(loadPrinterConfig('kasir-lain')).toEqual(DEFAULT_POS_PRINTER_CONFIG);
    expect(fetchSpy).not.toHaveBeenCalled();

    const updatedHtml = renderToStaticMarkup(
      <PrinterSettingsModal
        isOpen={true}
        onClose={vi.fn()}
        userId="kasir-android-07"
        cashierName="Rina Android"
        config={saved}
        onSave={vi.fn()}
      />
    );
    expect(updatedHtml).toContain('data-testid="printer-mode-rawbt" aria-pressed="true"');
    expect(updatedHtml).toContain('data-testid="paper-width-80mm" aria-pressed="true"');
    expect(updatedHtml).toMatch(/aria-checked="true"[^>]*data-testid="toggle-auto-print"/);
    expect(updatedHtml).toMatch(/aria-checked="true"[^>]*data-testid="toggle-cash-drawer"/);
  });

  it('menangani status error ketika Tes Cetak Struk gagal', async () => {
    vi.spyOn(posReceiptPrinter, 'printTestReceipt').mockResolvedValue({
      ok: false,
      modeUsed: 'bluetooth',
      fallbackUsed: false,
      message: 'Printer Bluetooth belum terhubung.',
    });

    const result = await triggerPrinterTestReceipt({
      draftConfig: { ...DEFAULT_POS_PRINTER_CONFIG, mode: 'bluetooth' },
      cashierName: 'Budi Kasir',
      showToast: mockShowToast,
    });

    expect(result.ok).toBe(false);
    expect(mockShowToast).toHaveBeenCalledWith('Printer Bluetooth belum terhubung.', 'error');
  });

  it('menjalankan Tes Cetak Struk dengan memanggil printTestReceipt sesuai draftConfig aktif', async () => {
    const testReceiptSpy = vi
      .spyOn(posReceiptPrinter, 'printTestReceipt')
      .mockResolvedValue({
        ok: true,
        modeUsed: 'rawbt',
        fallbackUsed: false,
        message: 'Struk dikirim ke aplikasi RawBT.',
      });

    const activeDraft: PosPrinterConfig = {
      mode: 'rawbt',
      paperWidth: '80mm',
      autoPrint: true,
      copies: 2,
      openCashDrawer: true,
      bluetoothDeviceName: null,
      bluetoothDeviceId: null,
    };

    const profile = {
      id: 1,
      nama_koperasi: 'KOPERASI TEST',
      alamat: 'Jl. Merdeka No. 1',
      telepon: '0811111111',
      terminal_name: 'POS-02',
      footer_notes: 'Terima kasih',
    };

    const result = await triggerPrinterTestReceipt({
      draftConfig: activeDraft,
      cashierName: 'Budi Kasir',
      koperasiProfile: profile,
      showToast: mockShowToast,
    });

    expect(result.ok).toBe(true);
    expect(testReceiptSpy).toHaveBeenCalledTimes(1);
    expect(testReceiptSpy).toHaveBeenCalledWith(activeDraft, 'Budi Kasir', profile);
    expect(mockShowToast).toHaveBeenCalledWith('Struk dikirim ke aplikasi RawBT.', 'success');
  });
});
