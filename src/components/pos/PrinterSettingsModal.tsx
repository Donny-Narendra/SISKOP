import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  Bluetooth,
  Check,
  CheckCircle2,
  FileText,
  Monitor,
  Printer,
  Save,
  Smartphone,
  Unplug,
  UserCheck,
  WifiOff,
  X,
} from 'lucide-react';
import { useFeedback } from '../../context/FeedbackContext';
import {
  BluetoothConnectionStatus,
  PosPaperWidth,
  PosPrinterConfig,
  PosPrinterMode,
  connectBluetoothPrinter,
  disconnectBluetoothPrinter,
  getBluetoothConnectionStatus,
  savePrinterConfig,
  subscribeBluetoothStatus,
} from '../../services/posPrinterService';
import { KoperasiProfile } from '../../services/settingsService';
import { PrintPosReceiptResult, printTestReceipt } from '../../utils/posReceiptPrinter';

export interface PrinterSettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  userId?: string | null;
  cashierName: string;
  config: PosPrinterConfig;
  onSave: (nextConfig: PosPrinterConfig) => void;
  koperasiProfile?: KoperasiProfile | null;
}

type ShowToastFn = (message: string, type?: 'success' | 'error' | 'warning' | 'info') => void;

export function updatePrinterDraft(
  prev: PosPrinterConfig,
  patch: Partial<PosPrinterConfig>
): PosPrinterConfig {
  return {
    ...prev,
    ...patch,
  };
}

export function savePrinterSettingsDraft(params: {
  userId?: string | null;
  draftConfig: PosPrinterConfig;
  onSave: (nextConfig: PosPrinterConfig) => void;
  onClose?: () => void;
  showToast?: ShowToastFn;
}): PosPrinterConfig {
  const saved = savePrinterConfig(params.userId, params.draftConfig);
  params.onSave(saved);
  params.showToast?.('Pengaturan printer lokal untuk perangkat ini berhasil disimpan.', 'success');
  params.onClose?.();
  return saved;
}

export async function triggerPrinterTestReceipt(params: {
  draftConfig: PosPrinterConfig;
  cashierName: string;
  koperasiProfile?: KoperasiProfile | null;
  showToast?: ShowToastFn;
}): Promise<PrintPosReceiptResult> {
  try {
    const result = await printTestReceipt(
      params.draftConfig,
      params.cashierName,
      params.koperasiProfile ?? undefined
    );
    if (result.ok) {
      params.showToast?.(result.message || 'Tes cetak struk berhasil dikirim.', 'success');
    } else {
      params.showToast?.(result.message || 'Tes cetak struk gagal.', 'error');
    }
    return result;
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Gagal menjalankan tes cetak struk.';
    params.showToast?.(message, 'error');
    return {
      ok: false,
      modeUsed: params.draftConfig.mode,
      fallbackUsed: false,
      message,
    };
  }
}

const MODE_OPTIONS: Array<{
  mode: PosPrinterMode;
  title: string;
  subtitle: string;
  description: string;
}> = [
  {
    mode: 'browser',
    title: 'Driver Printer Sistem (PC / Laptop)',
    subtitle: 'USB / LAN / Shared OS Driver',
    description: 'Cetak lewat dialog cetak browser menggunakan driver printer thermal Windows/macOS.',
  },
  {
    mode: 'bluetooth',
    title: 'Bluetooth Langsung (Tablet / HP / Laptop)',
    subtitle: 'Web Bluetooth ESC/POS Direct',
    description:
      'Kirim perintah ESC/POS langsung ke printer thermal Bluetooth tanpa aplikasi tambahan.',
  },
  {
    mode: 'rawbt',
    title: 'RawBT Bluetooth (Android)',
    subtitle: 'Android RawBT ESC/POS Intent',
    description:
      'Kirim payload ESC/POS Base64 langsung ke aplikasi RawBT di HP atau Tablet Android.',
  },
];

export default function PrinterSettingsModal({
  isOpen,
  onClose,
  userId,
  cashierName,
  config,
  onSave,
  koperasiProfile,
}: PrinterSettingsModalProps) {
  const { showToast } = useFeedback();
  const [draftConfig, setDraftConfig] = useState<PosPrinterConfig>(config);
  const [btStatus, setBtStatus] = useState<BluetoothConnectionStatus>(() =>
    getBluetoothConnectionStatus()
  );
  const [isConnectingBt, setIsConnectingBt] = useState(false);
  const [isTestingPrint, setIsTestingPrint] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    setDraftConfig(config);
    setBtStatus(getBluetoothConnectionStatus());
    const unsubscribe = subscribeBluetoothStatus((nextStatus) => {
      setBtStatus(nextStatus);
    });
    return unsubscribe;
  }, [isOpen, config]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const isDrawerEligible = draftConfig.mode === 'bluetooth' || draftConfig.mode === 'rawbt';

  const handleSelectMode = (mode: PosPrinterMode) => {
    setDraftConfig((prev) => updatePrinterDraft(prev, { mode }));
  };

  const handleSelectPaperWidth = (paperWidth: PosPaperWidth) => {
    setDraftConfig((prev) => updatePrinterDraft(prev, { paperWidth }));
  };

  const handleSelectCopies = (copies: 1 | 2) => {
    setDraftConfig((prev) => updatePrinterDraft(prev, { copies }));
  };

  const handleToggleAutoPrint = () => {
    setDraftConfig((prev) => updatePrinterDraft(prev, { autoPrint: !prev.autoPrint }));
  };

  const handleToggleCashDrawer = () => {
    if (!isDrawerEligible) return;
    setDraftConfig((prev) => updatePrinterDraft(prev, { openCashDrawer: !prev.openCashDrawer }));
  };

  const handleConnectBluetooth = async () => {
    if (isConnectingBt) return;
    setIsConnectingBt(true);
    try {
      const nextStatus = await connectBluetoothPrinter();
      setBtStatus(nextStatus);
      setDraftConfig((prev) =>
        updatePrinterDraft(prev, {
          mode: 'bluetooth',
          bluetoothDeviceName: nextStatus.deviceName,
          bluetoothDeviceId: nextStatus.deviceId,
        })
      );
      showToast(
        `Berhasil terhubung ke ${nextStatus.deviceName || 'Printer Bluetooth'}.`,
        'success'
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Gagal menghubungkan printer Bluetooth.';
      const isCancelled =
        err instanceof Error &&
        (err.name === 'NotFoundError' ||
          err.name === 'AbortError' ||
          msg.toLowerCase().includes('cancel'));
      showToast(
        isCancelled ? 'Pemilihan perangkat Bluetooth dibatalkan.' : msg,
        isCancelled ? 'info' : 'error'
      );
    } finally {
      setIsConnectingBt(false);
    }
  };

  const handleDisconnectBluetooth = () => {
    disconnectBluetoothPrinter();
    setBtStatus(getBluetoothConnectionStatus());
    showToast('Koneksi printer Bluetooth diputuskan.', 'info');
  };

  const handleTestPrint = async () => {
    if (isTestingPrint) return;
    setIsTestingPrint(true);
    try {
      await triggerPrinterTestReceipt({
        draftConfig,
        cashierName,
        koperasiProfile,
        showToast,
      });
    } finally {
      setIsTestingPrint(false);
    }
  };

  const handleSave = () => {
    savePrinterSettingsDraft({
      userId,
      draftConfig,
      onSave,
      onClose,
      showToast,
    });
  };

  const renderModeIcon = (mode: PosPrinterMode) => {
    if (mode === 'browser') return <Monitor className="w-5 h-5" />;
    if (mode === 'bluetooth') return <Bluetooth className="w-5 h-5" />;
    return <Smartphone className="w-5 h-5" />;
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="printer-settings-modal-title"
        className="bg-surface-container-lowest rounded-2xl border border-outline-variant/60 shadow-2xl w-full max-w-2xl overflow-hidden flex flex-col max-h-[94vh]"
      >
        {/* Header */}
        <div className="bg-primary-container text-surface-container-lowest px-5 py-4 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-white/10 flex items-center justify-center shrink-0">
              <Printer className="w-5 h-5 text-secondary-fixed" />
            </div>
            <div className="min-w-0">
              <h2
                id="printer-settings-modal-title"
                className="font-title-md text-title-md text-surface-container-lowest truncate"
              >
                Pengaturan Printer Kasir
              </h2>
              <p className="text-xs text-surface-container-lowest/75 truncate">
                Konfigurasi printer thermal independen per akun kasir &amp; perangkat
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Tutup Pengaturan Printer"
            className="p-1.5 rounded-lg text-surface-container-lowest/80 hover:text-surface-container-lowest hover:bg-white/10 transition cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-4 sm:p-5 overflow-y-auto custom-scrollbar space-y-5 flex-1">
          {/* Cashier Identity & Local Isolation Banner */}
          <div
            data-testid="printer-local-identity-banner"
            className="rounded-xl bg-blue-50/90 border border-blue-200 px-4 py-3 flex items-start gap-3 text-xs text-slate-700"
          >
            <div className="w-8 h-8 rounded-lg bg-blue-600 text-white flex items-center justify-center shrink-0 mt-0.5">
              <UserCheck className="w-4 h-4" />
            </div>
            <div className="space-y-1 min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-semibold text-slate-900">Kasir Aktif:</span>
                <span className="px-2 py-0.5 rounded-md bg-blue-600/10 border border-blue-300 font-semibold text-blue-900">
                  {cashierName || 'Kasir POS'}
                </span>
              </div>
              <p className="text-slate-600 leading-relaxed">
                Pengaturan ini disimpan <strong>lokal di perangkat &amp; browser ini</strong>{' '}
                (<code className="font-mono text-[11px] bg-white/80 px-1 py-0.5 rounded border border-blue-200">localStorage</code>) khusus untuk akun Anda, sehingga tidak memengaruhi printer kasir atau perangkat lain (0 query server).
              </p>
            </div>
          </div>

          {/* 3 Connection Mode Cards */}
          <div className="space-y-2.5">
            <label className="block text-xs font-bold uppercase tracking-wider text-slate-600">
              1. Pilih Mode Koneksi Printer
            </label>
            <div className="grid grid-cols-1 gap-2.5">
              {MODE_OPTIONS.map((option) => {
                const selected = draftConfig.mode === option.mode;
                return (
                  <button
                    key={option.mode}
                    type="button"
                    data-testid={`printer-mode-${option.mode}`}
                    aria-pressed={selected}
                    onClick={() => handleSelectMode(option.mode)}
                    className={`w-full text-left rounded-xl border p-3.5 transition cursor-pointer flex items-start gap-3 ${
                      selected
                        ? 'bg-emerald-50/80 border-emerald-500 ring-2 ring-emerald-500/20 shadow-xs'
                        : 'bg-white border-slate-200 hover:border-slate-300 hover:bg-slate-50/70'
                    }`}
                  >
                    <div
                      className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                        selected
                          ? 'bg-emerald-600 text-white'
                          : 'bg-slate-100 text-slate-600'
                      }`}
                    >
                      {renderModeIcon(option.mode)}
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-sm text-slate-900">
                          {option.title}
                        </span>
                        {selected && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-600 text-white text-[10px] font-bold shrink-0">
                            <Check className="w-3 h-3" />
                            Dipilih
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] font-mono text-slate-500 mt-0.5">
                        {option.subtitle}
                      </div>
                      <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                        {option.description}
                      </p>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Live Web Bluetooth Panel */}
          {draftConfig.mode === 'bluetooth' && (
            <div
              data-testid="bluetooth-connection-panel"
              className="rounded-xl border border-slate-200 bg-slate-50/80 p-4 space-y-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Bluetooth className="w-4 h-4 text-blue-600" />
                  <span className="text-xs font-bold uppercase tracking-wide text-slate-700">
                    Status Koneksi Bluetooth
                  </span>
                </div>
                {btStatus.connected ? (
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-100 text-emerald-800 border border-emerald-300 text-xs font-semibold">
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    Terhubung: {btStatus.deviceName || 'Printer Bluetooth'}
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-amber-100 text-amber-800 border border-amber-300 text-xs font-semibold">
                    <WifiOff className="w-3.5 h-3.5" />
                    Terputus
                  </span>
                )}
              </div>

              {!btStatus.supported && (
                <div
                  data-testid="bluetooth-unsupported-notice"
                  className="rounded-lg bg-amber-50 border border-amber-200 p-3 flex items-start gap-2.5 text-xs text-amber-900"
                >
                  <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                  <div>
                    <div className="font-semibold">
                      Web Bluetooth tidak tersedia di browser ini
                    </div>
                    <p className="text-amber-800 mt-0.5 leading-relaxed">
                      Browser seperti Safari iOS atau koneksi non-HTTPS tidak mendukung Web
                      Bluetooth API. Gunakan Google Chrome / Microsoft Edge pada HTTPS, atau
                      pilih mode <strong>Driver Printer Sistem</strong> /{' '}
                      <strong>RawBT Bluetooth (Android)</strong>.
                    </p>
                  </div>
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  data-testid="btn-connect-bluetooth"
                  onClick={handleConnectBluetooth}
                  disabled={!btStatus.supported || isConnectingBt}
                  className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:bg-slate-300 disabled:text-slate-500 disabled:cursor-not-allowed text-white text-xs font-semibold transition cursor-pointer"
                >
                  <Bluetooth className="w-4 h-4" />
                  <span>
                    {isConnectingBt
                      ? 'Menghubungkan Printer...'
                      : 'Cari & Sambungkan Printer Bluetooth'}
                  </span>
                </button>

                {btStatus.connected && (
                  <button
                    type="button"
                    data-testid="btn-disconnect-bluetooth"
                    onClick={handleDisconnectBluetooth}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-rose-300 bg-white hover:bg-rose-50 text-rose-700 text-xs font-semibold transition cursor-pointer"
                  >
                    <Unplug className="w-3.5 h-3.5" />
                    <span>Putuskan</span>
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Paper Size & Copies Controls */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-2">
              <label className="block text-xs font-bold uppercase tracking-wider text-slate-600">
                2. Ukuran Kertas Thermal
              </label>
              <div className="grid grid-cols-2 gap-2">
                {(['58mm', '80mm'] as const).map((width) => {
                  const active = draftConfig.paperWidth === width;
                  return (
                    <button
                      key={width}
                      type="button"
                      data-testid={`paper-width-${width}`}
                      aria-pressed={active}
                      onClick={() => handleSelectPaperWidth(width)}
                      className={`px-3 py-2.5 rounded-xl border text-xs font-semibold transition cursor-pointer text-center ${
                        active
                          ? 'bg-primary text-surface-container-lowest border-primary shadow-xs'
                          : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      <div className="font-mono text-sm font-bold">{width}</div>
                      <div
                        className={`text-[10px] mt-0.5 ${
                          active ? 'text-surface-container-lowest/80' : 'text-slate-500'
                        }`}
                      >
                        {width === '58mm' ? '32 Karakter/Baris' : '48 Karakter/Baris'}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-2">
              <label className="block text-xs font-bold uppercase tracking-wider text-slate-600">
                3. Jumlah Salinan Struk
              </label>
              <div className="grid grid-cols-2 gap-2">
                {([1, 2] as const).map((copyCount) => {
                  const active = draftConfig.copies === copyCount;
                  return (
                    <button
                      key={copyCount}
                      type="button"
                      data-testid={`copies-${copyCount}`}
                      aria-pressed={active}
                      onClick={() => handleSelectCopies(copyCount)}
                      className={`px-3 py-2.5 rounded-xl border text-xs font-semibold transition cursor-pointer text-center ${
                        active
                          ? 'bg-primary text-surface-container-lowest border-primary shadow-xs'
                          : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      <div className="font-mono text-sm font-bold">{copyCount}x</div>
                      <div
                        className={`text-[10px] mt-0.5 ${
                          active ? 'text-surface-container-lowest/80' : 'text-slate-500'
                        }`}
                      >
                        {copyCount === 1 ? '1 Lembar' : '2 Rangkap'}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Toggles: Auto Print & Cash Drawer */}
          <div className="space-y-2.5">
            <label className="block text-xs font-bold uppercase tracking-wider text-slate-600">
              4. Otomatisasi &amp; Perangkat Tambahan
            </label>

            <div className="rounded-xl border border-slate-200 divide-y divide-slate-200 bg-white overflow-hidden">
              {/* Auto Print */}
              <div className="p-3.5 flex items-center justify-between gap-4">
                <div className="min-w-0">
                  <div className="text-sm font-semibold text-slate-900">
                    Cetak Otomatis Setelah Bayar
                  </div>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Langsung mencetak struk segera setelah checkout kasir berhasil.
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={draftConfig.autoPrint}
                  aria-label="Cetak Otomatis Setelah Bayar"
                  data-testid="toggle-auto-print"
                  onClick={handleToggleAutoPrint}
                  className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors ${
                    draftConfig.autoPrint ? 'bg-emerald-600' : 'bg-slate-300'
                  }`}
                >
                  <span
                    className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow-xs transition ${
                      draftConfig.autoPrint ? 'translate-x-5' : 'translate-x-0'
                    }`}
                  />
                </button>
              </div>

              {/* Open Cash Drawer */}
              <div className="p-3.5 space-y-2">
                <div className="flex items-center justify-between gap-4">
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-slate-900">
                      Buka Laci Kasir (Cash Drawer)
                    </div>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Kirim pulsa pembuka laci uang otomatis (ESC/POS) saat mencetak struk.
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={isDrawerEligible ? draftConfig.openCashDrawer : false}
                    aria-label="Buka Laci Kasir (Cash Drawer)"
                    data-testid="toggle-cash-drawer"
                    disabled={!isDrawerEligible}
                    onClick={handleToggleCashDrawer}
                    className={`relative inline-flex h-6 w-11 shrink-0 rounded-full border-2 border-transparent transition-colors ${
                      !isDrawerEligible
                        ? 'bg-slate-200 cursor-not-allowed opacity-60'
                        : draftConfig.openCashDrawer
                          ? 'bg-emerald-600 cursor-pointer'
                          : 'bg-slate-300 cursor-pointer'
                    }`}
                  >
                    <span
                      className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow-xs transition ${
                        isDrawerEligible && draftConfig.openCashDrawer
                          ? 'translate-x-5'
                          : 'translate-x-0'
                      }`}
                    />
                  </button>
                </div>

                {!isDrawerEligible && (
                  <p
                    data-testid="cash-drawer-browser-note"
                    className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1.5"
                  >
                    Catatan: Pulsa laci kasir ESC/POS hanya aktif untuk mode{' '}
                    <strong>Bluetooth Langsung</strong> atau <strong>RawBT (Android)</strong>.
                    Pada mode Driver Printer Sistem, pengaturan buka laci mengikuti driver OS.
                  </p>
                )}
              </div>
            </div>
          </div>
        </div>

        {/* Footer Actions */}
        <div className="px-5 py-3.5 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2.5 shrink-0">
          <button
            type="button"
            data-testid="btn-test-print"
            onClick={handleTestPrint}
            disabled={isTestingPrint}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-100 disabled:opacity-60 text-slate-800 text-xs font-semibold transition cursor-pointer"
          >
            <FileText className="w-4 h-4 text-primary" />
            <span>{isTestingPrint ? 'Mengirim Tes Cetak...' : 'Tes Cetak Struk'}</span>
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl border border-slate-300 text-slate-700 hover:bg-slate-100 text-xs font-medium transition cursor-pointer"
            >
              Batal
            </button>
            <button
              type="button"
              data-testid="btn-save-printer-settings"
              onClick={handleSave}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold transition shadow-sm cursor-pointer"
            >
              <Save className="w-4 h-4" />
              <span>Simpan Pengaturan</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
