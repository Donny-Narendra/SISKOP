import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  buildEscPosReceiptBytes,
  bytesToBase64,
  formatTwoColumnLine,
  printPosReceipt,
  printTestReceipt,
  sanitizeThermalText,
  type PosPrintableReceipt,
} from './posReceiptPrinter';
import * as posPrinterService from '../services/posPrinterService';
import type { PosPrinterConfig } from '../services/posPrinterService';

function hasSubsequence(haystack: Uint8Array, needle: number[]): boolean {
  if (needle.length === 0 || haystack.length < needle.length) return false;
  for (let i = 0; i <= haystack.length - needle.length; i++) {
    let match = true;
    for (let j = 0; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) {
        match = false;
        break;
      }
    }
    if (match) return true;
  }
  return false;
}

function bytesToPrintableText(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => (b === 0x0a || (b >= 0x20 && b <= 0x7e) ? String.fromCharCode(b) : ''))
    .join('');
}

const sampleReceipt: PosPrintableReceipt = {
  saleNumber: 'POS2612-0008',
  transactionDate: '2026-12-09T14:25:00',
  cashierName: 'Budi Kasir',
  memberName: 'Andi Pratama',
  memberNrp: '109283',
  memberSatker: 'Polres Ngawi',
  items: [
    { name: 'Beras Premium 5kg', qty: 1, unit: 'sak', price: 75000 },
    { name: 'Kopi Arabika Spesial', qty: 2, unit: 'pcs', price: 15000 },
  ],
  subtotal: 105000,
  discount: 5250,
  discountPercentage: 5,
  total: 99750,
  paidCash: 50000,
  paidDeposit: 30000,
  paidCredit: 25000,
  changeAmount: 5250,
  profile: {
    nama_koperasi: 'KOPERASI PRIMKOPPOL TEST',
    alamat: 'Jl. Pahlawan No. 12, Ngawi',
    telepon: '0351-777888',
    terminal_name: 'Kasir Terminal #02',
    footer_notes: 'Terima kasih telah berbelanja di koperasi',
  },
};

describe('posReceiptPrinter', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  describe('text formatting helpers', () => {
    it('menormalisasi karakter non-ASCII dan menyusun 2 kolom tepat 32/48 karakter', () => {
      expect(sanitizeThermalText('Kopi—Arabika “Spesial”')).toBe('Kopi-Arabika "Spesial"');

      const line32 = formatTwoColumnLine('Subtotal', 'Rp 105.000', 32);
      expect(line32).toHaveLength(32);
      expect(line32.startsWith('Subtotal')).toBe(true);
      expect(line32.endsWith('Rp 105.000')).toBe(true);

      const line48 = formatTwoColumnLine('TOTAL', 'Rp 99.750', 48);
      expect(line48).toHaveLength(48);
      expect(line48.startsWith('TOTAL')).toBe(true);
      expect(line48.endsWith('Rp 99.750')).toBe(true);
    });
  });

  describe('buildEscPosReceiptBytes', () => {
    it('menghasilkan payload 58mm (pemisah 32 char) dengan ESC @, header, nota, pembeli+satker, split payment, dan cut command', () => {
      const bytes = buildEscPosReceiptBytes(sampleReceipt, {
        paperWidth: '58mm',
        openCashDrawer: false,
      });

      // Diawali ESC @ (0x1B 0x40)
      expect(bytes[0]).toBe(0x1b);
      expect(bytes[1]).toBe(0x40);

      // Partial cut GS V 66 0 (0x1D 0x56 0x42 0x00)
      expect(hasSubsequence(bytes, [0x1d, 0x56, 0x42, 0x00])).toBe(true);

      const text = bytesToPrintableText(bytes);
      expect(text).toContain('-'.repeat(32));
      expect(text).not.toContain('-'.repeat(48));
      expect(text).toContain('KOPERASI PRIMKOPPOL TEST');
      expect(text).toContain('POS2612-0008');
      expect(text).toContain('Tanggal : 09/12/2026 14:25');
      expect(text).toContain('Andi Pratama (109283)');
      expect(text).toContain('Satker  : Polres Ngawi');
      expect(text).toContain('Tunai');
      expect(text).toContain('Simpanan Belanja');
      expect(text).toContain('Bon Toko');
      expect(text).toContain('Kembalian');
    });

    it('menghasilkan payload 80mm dengan garis pemisah 48 karakter', () => {
      const bytes = buildEscPosReceiptBytes(sampleReceipt, {
        paperWidth: '80mm',
        openCashDrawer: false,
      });

      const text = bytesToPrintableText(bytes);
      expect(text).toContain('-'.repeat(48));
      expect(text).toContain('KOPERASI PRIMKOPPOL TEST');
      expect(text).toContain('POS2612-0008');
      expect(hasSubsequence(bytes, [0x1d, 0x56, 0x42, 0x00])).toBe(true);
    });

    it('menyertakan pulsa cash drawer 0x1B 0x70 0x00 0x19 0xFA hanya saat openCashDrawer true', () => {
      const drawerPulse = [0x1b, 0x70, 0x00, 0x19, 0xfa];

      const withoutDrawer = buildEscPosReceiptBytes(sampleReceipt, {
        paperWidth: '58mm',
        openCashDrawer: false,
      });
      expect(hasSubsequence(withoutDrawer, drawerPulse)).toBe(false);

      const withDrawer = buildEscPosReceiptBytes(sampleReceipt, {
        paperWidth: '58mm',
        openCashDrawer: true,
      });
      expect(hasSubsequence(withDrawer, drawerPulse)).toBe(true);
    });
  });

  describe('printPosReceipt dispatcher', () => {
    it('mode rawbt menghasilkan URL rawbt:base64,... yang valid mendekode payload ESC/POS', async () => {
      let clickedHref = '';
      const clickMock = vi.fn();
      const fakeAnchor = {
        set href(val: string) {
          clickedHref = val;
        },
        get href() {
          return clickedHref;
        },
        style: { display: '' },
        click: clickMock,
      };

      vi.stubGlobal('document', {
        body: {
          appendChild: vi.fn(),
          removeChild: vi.fn(),
        },
        createElement: vi.fn((tag: string) => {
          if (tag === 'a') return fakeAnchor;
          return {};
        }),
      });

      const config: PosPrinterConfig = {
        mode: 'rawbt',
        paperWidth: '58mm',
        autoPrint: false,
        copies: 1,
        openCashDrawer: true,
      };

      const result = await printPosReceipt(sampleReceipt, config);
      expect(result.ok).toBe(true);
      expect(result.modeUsed).toBe('rawbt');
      expect(clickMock).toHaveBeenCalledTimes(1);
      expect(clickedHref.startsWith('rawbt:base64,')).toBe(true);

      const base64Part = clickedHref.slice('rawbt:base64,'.length);
      const expectedBytes = buildEscPosReceiptBytes(sampleReceipt, {
        paperWidth: '58mm',
        openCashDrawer: true,
      });
      expect(base64Part).toBe(bytesToBase64(expectedBytes));
    });

    it('mode bluetooth memanggil writeBluetoothChunks 1x atau 2x sesuai copies', async () => {
      const writeSpy = vi
        .spyOn(posPrinterService, 'writeBluetoothChunks')
        .mockResolvedValue(undefined);

      const singleCopyConfig: PosPrinterConfig = {
        mode: 'bluetooth',
        paperWidth: '58mm',
        autoPrint: true,
        copies: 1,
        openCashDrawer: true,
      };

      const res1 = await printPosReceipt(sampleReceipt, singleCopyConfig);
      expect(res1.ok).toBe(true);
      expect(res1.modeUsed).toBe('bluetooth');
      expect(writeSpy).toHaveBeenCalledTimes(1);

      writeSpy.mockClear();

      const twoCopiesConfig: PosPrinterConfig = {
        ...singleCopyConfig,
        copies: 2,
      };

      const res2 = await printPosReceipt(sampleReceipt, twoCopiesConfig);
      expect(res2.ok).toBe(true);
      expect(res2.modeUsed).toBe('bluetooth');
      expect(writeSpy).toHaveBeenCalledTimes(2);

      // Pastikan pulsa cash drawer hanya dikirim pada salinan pertama
      const firstCopyBytes = writeSpy.mock.calls[0][0];
      const secondCopyBytes = writeSpy.mock.calls[1][0];
      expect(hasSubsequence(firstCopyBytes, [0x1b, 0x70, 0x00, 0x19, 0xfa])).toBe(true);
      expect(hasSubsequence(secondCopyBytes, [0x1b, 0x70, 0x00, 0x19, 0xfa])).toBe(false);
    });

    it('mode browser membuka iframe tersembunyi dengan CSS @page sesuai ukuran kertas dan copies', async () => {
      let writtenHtml = '';
      const framePrint = vi.fn();
      const fakeIframe = {
        setAttribute: vi.fn(),
        style: {} as Record<string, string>,
        parentNode: { removeChild: vi.fn() },
        contentWindow: {
          focus: vi.fn(),
          print: framePrint,
          addEventListener: vi.fn(),
          document: null,
        },
        contentDocument: {
          open: vi.fn(),
          write: vi.fn((html: string) => {
            writtenHtml = html;
          }),
          close: vi.fn(),
        },
      };

      vi.stubGlobal('document', {
        body: {
          appendChild: vi.fn(),
          removeChild: vi.fn(),
        },
        createElement: vi.fn((tag: string) => {
          if (tag === 'iframe') return fakeIframe;
          return {};
        }),
      });

      const res = await printPosReceipt(sampleReceipt, {
        mode: 'browser',
        paperWidth: '80mm',
        autoPrint: false,
        copies: 2,
        openCashDrawer: false,
      });

      expect(res.ok).toBe(true);
      expect(res.modeUsed).toBe('browser');
      expect(framePrint).toHaveBeenCalledTimes(1);
      expect(writtenHtml).toContain('size: 80mm auto;');
      expect((writtenHtml.match(/class="receipt-copy"/g) || []).length).toBe(2);
    });

    it('printTestReceipt mencetak struk uji coba berisi nama kasir, mode, lebar kertas, salinan, dan waktu cetak', async () => {
      const writeSpy = vi
        .spyOn(posPrinterService, 'writeBluetoothChunks')
        .mockResolvedValue(undefined);

      const res = await printTestReceipt(
        {
          mode: 'bluetooth',
          paperWidth: '80mm',
          autoPrint: false,
          copies: 1,
          openCashDrawer: false,
        },
        'Siti Kasir',
        sampleReceipt.profile
      );

      expect(res.ok).toBe(true);
      expect(writeSpy).toHaveBeenCalledTimes(1);

      const printedText = bytesToPrintableText(writeSpy.mock.calls[0][0]);
      expect(printedText).toContain('Siti Kasir');
      expect(printedText).toContain('Web Bluetooth ESC/POS');
      expect(printedText).toContain('80mm');
      expect(printedText).toContain('1 rangkap');
      expect(printedText).toContain('TEST-PRINTER');
    });

    it('mode bluetooth mengembalikan status gagal informatif atau fallback ke browser saat fallbackToBrowser aktif', async () => {
      vi.spyOn(posPrinterService, 'writeBluetoothChunks').mockRejectedValue(
        new Error('Printer Bluetooth belum terhubung.')
      );

      const btConfig: PosPrinterConfig = {
        mode: 'bluetooth',
        paperWidth: '58mm',
        autoPrint: false,
        copies: 1,
        openCashDrawer: false,
      };

      const failRes = await printPosReceipt(sampleReceipt, btConfig);
      expect(failRes.ok).toBe(false);
      expect(failRes.modeUsed).toBe('bluetooth');
      expect(failRes.fallbackUsed).toBe(false);
      expect(failRes.message).toContain('Printer Bluetooth belum terhubung');

      const framePrint = vi.fn();
      const fakeIframe = {
        setAttribute: vi.fn(),
        style: {} as Record<string, string>,
        parentNode: { removeChild: vi.fn() },
        contentWindow: {
          focus: vi.fn(),
          print: framePrint,
          addEventListener: vi.fn(),
          document: null,
        },
        contentDocument: {
          open: vi.fn(),
          write: vi.fn(),
          close: vi.fn(),
        },
      };

      vi.stubGlobal('document', {
        body: {
          appendChild: vi.fn(),
          removeChild: vi.fn(),
        },
        createElement: vi.fn(() => fakeIframe),
      });

      const fallbackRes = await printPosReceipt(sampleReceipt, btConfig, {
        fallbackToBrowser: true,
      });
      expect(fallbackRes.ok).toBe(true);
      expect(fallbackRes.modeUsed).toBe('browser');
      expect(fallbackRes.fallbackUsed).toBe(true);
      expect(framePrint).toHaveBeenCalledTimes(1);
    });
  });
});
