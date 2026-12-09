import { KoperasiProfile, DEFAULT_KOPERASI_PROFILE } from '../services/settingsService';
import {
  PosPaperWidth,
  PosPrinterConfig,
  PosPrinterMode,
  writeBluetoothChunks,
} from '../services/posPrinterService';
import { resolveValidDate } from './receiptGenerator';

export interface PosPrintableReceiptItem {
  id?: string;
  name: string;
  qty: number;
  unit?: string;
  price: number;
  subtotal?: number;
}

export interface PosPrintableReceipt {
  saleNumber: string;
  transactionDate?: string | Date;
  createdAt?: string | Date;
  cashierName: string;
  memberName?: string | null;
  memberNrp?: string | null;
  memberSatker?: string | null;
  items: PosPrintableReceiptItem[];
  subtotal: number;
  discount: number;
  discountPercentage?: number;
  total: number;
  paidCash?: number;
  paidDeposit?: number;
  paidCredit?: number;
  changeAmount?: number;
  profile?: Partial<KoperasiProfile>;
  testInfo?: {
    modeLabel: string;
    paperWidth: PosPaperWidth;
    copies: 1 | 2;
    printedAtText: string;
  };
}

export interface PrintPosReceiptOptions {
  fallbackToBrowser?: boolean;
}

export interface PrintPosReceiptResult {
  ok: boolean;
  modeUsed: PosPrinterMode;
  fallbackUsed?: boolean;
  message: string;
  url?: string;
}

const ESC = 0x1b;
const GS = 0x1d;
const LF = 0x0a;

const CMD_INIT = [ESC, 0x40]; // ESC @
const CMD_ALIGN_LEFT = [ESC, 0x61, 0x00]; // ESC a 0
const CMD_ALIGN_CENTER = [ESC, 0x61, 0x01]; // ESC a 1
const CMD_BOLD_ON = [ESC, 0x45, 0x01]; // ESC E 1
const CMD_BOLD_OFF = [ESC, 0x45, 0x00]; // ESC E 0
const CMD_PARTIAL_CUT = [GS, 0x56, 0x42, 0x00]; // GS V 66 0
const CMD_OPEN_CASH_DRAWER = [ESC, 0x70, 0x00, 0x19, 0xfa]; // ESC p 0 25 250

export function getReceiptColumns(paperWidth: PosPaperWidth): number {
  return paperWidth === '80mm' ? 48 : 32;
}

/**
 * Mengonversi teks menjadi karakter ASCII yang aman untuk printer thermal ESC/POS (0x20-0x7E)
 * tanpa menghapus spasi penyusunan kolom.
 */
export function sanitizeThermalText(input: string): string {
  const normalized = String(input ?? '')
    .replace(/\u00a0/g, ' ')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\u2026/g, '...')
    .replace(/\u2022/g, '*')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '');

  let result = '';
  for (let i = 0; i < normalized.length; i++) {
    const code = normalized.charCodeAt(i);
    if (code >= 0x20 && code <= 0x7e) {
      result += normalized[i];
    } else if (code === 0x09 || code === 0x0a || code === 0x0d) {
      result += ' ';
    } else {
      result += ' ';
    }
  }
  return result;
}

/**
 * Memecah teks panjang agar rapi sesuai lebar kolom kertas thermal (32 atau 48 karakter).
 */
export function wrapThermalText(text: string, maxWidth: number): string[] {
  const safeWidth = Math.max(8, Math.floor(maxWidth));
  const rawParagraphs = String(text ?? '').split(/\r?\n/);
  const lines: string[] = [];

  for (const paragraph of rawParagraphs) {
    const clean = sanitizeThermalText(paragraph).replace(/\s+/g, ' ').trim();
    if (!clean) {
      continue;
    }

    const words = clean.split(' ');
    let current = '';

    for (const word of words) {
      if (!word) continue;

      if (word.length > safeWidth) {
        if (current) {
          lines.push(current);
          current = '';
        }
        for (let i = 0; i < word.length; i += safeWidth) {
          lines.push(word.slice(i, i + safeWidth));
        }
        continue;
      }

      const candidate = current ? `${current} ${word}` : word;
      if (candidate.length <= safeWidth) {
        current = candidate;
      } else {
        if (current) {
          lines.push(current);
        }
        current = word;
      }
    }

    if (current) {
      lines.push(current);
    }
  }

  return lines.length > 0 ? lines : [''];
}

/**
 * Meratakan teks 2 kolom (kiri-kanan) pada satu baris thermal.
 */
export function formatTwoColumnLine(left: string, right: string, width: number): string {
  const safeWidth = Math.max(8, Math.floor(width));
  const cleanLeft = sanitizeThermalText(left).replace(/\s+/g, ' ').trim();
  const cleanRight = sanitizeThermalText(right).replace(/\s+/g, ' ').trim();

  if (!cleanRight) {
    return cleanLeft.slice(0, safeWidth);
  }

  if (cleanRight.length >= safeWidth) {
    return cleanRight.slice(0, safeWidth);
  }

  const maxLeftLen = safeWidth - cleanRight.length - 1;
  const trimmedLeft =
    cleanLeft.length > maxLeftLen ? cleanLeft.slice(0, Math.max(0, maxLeftLen)) : cleanLeft;
  const spaces = Math.max(1, safeWidth - trimmedLeft.length - cleanRight.length);
  return `${trimmedLeft}${' '.repeat(spaces)}${cleanRight}`;
}

function formatRupiah(amount: number = 0): string {
  const rounded = Math.round(Number(amount) || 0);
  const absFormatted = Math.abs(rounded)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return `${rounded < 0 ? '-' : ''}Rp ${absFormatted}`;
}

function padTwo(value: number): string {
  return String(value).padStart(2, '0');
}

function parseTimestampValue(value: string | Date): Date {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
      return resolveValidDate(trimmed);
    }
    const parsed = new Date(trimmed);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed;
    }
    // Handle "YYYY-MM-DD HH:mm:ss" in Safari/strict JS if needed
    const spaceNormalized = trimmed.replace(' ', 'T');
    const retry = new Date(spaceNormalized);
    if (!Number.isNaN(retry.getTime())) {
      return retry;
    }
  }
  return resolveValidDate(value);
}

function formatDateTimeLabel(
  transactionDate?: string | Date,
  createdAt?: string | Date
): string {
  const hasExplicitTime =
    transactionDate instanceof Date ||
    (typeof transactionDate === 'string' &&
      (transactionDate.includes('T') || transactionDate.includes(':')));

  if (hasExplicitTime && transactionDate) {
    const dt = parseTimestampValue(transactionDate);
    return `${padTwo(dt.getDate())}/${padTwo(dt.getMonth() + 1)}/${dt.getFullYear()} ${padTwo(dt.getHours())}:${padTwo(dt.getMinutes())}`;
  }

  if (createdAt) {
    const dt = parseTimestampValue(createdAt);
    return `${padTwo(dt.getDate())}/${padTwo(dt.getMonth() + 1)}/${dt.getFullYear()} ${padTwo(dt.getHours())}:${padTwo(dt.getMinutes())}`;
  }

  if (transactionDate) {
    const dt = resolveValidDate(transactionDate);
    return `${padTwo(dt.getDate())}/${padTwo(dt.getMonth() + 1)}/${dt.getFullYear()}`;
  }

  const now = new Date();
  return `${padTwo(now.getDate())}/${padTwo(now.getMonth() + 1)}/${now.getFullYear()} ${padTwo(now.getHours())}:${padTwo(now.getMinutes())}`;
}

function resolveProfile(profile?: Partial<KoperasiProfile>) {
  return {
    nama_koperasi: profile?.nama_koperasi || DEFAULT_KOPERASI_PROFILE.nama_koperasi,
    alamat: profile?.alamat || DEFAULT_KOPERASI_PROFILE.alamat,
    telepon:
      profile?.telepon !== undefined ? profile.telepon : DEFAULT_KOPERASI_PROFILE.telepon,
    terminal_name:
      profile?.terminal_name !== undefined
        ? profile.terminal_name
        : DEFAULT_KOPERASI_PROFILE.terminal_name,
    footer_notes:
      profile?.footer_notes !== undefined
        ? profile.footer_notes
        : DEFAULT_KOPERASI_PROFILE.footer_notes,
  };
}

function pushAsciiLine(buffer: number[], line: string): void {
  const safe = sanitizeThermalText(line);
  for (let i = 0; i < safe.length; i++) {
    buffer.push(safe.charCodeAt(i));
  }
  buffer.push(LF);
}

function pushWrappedLines(buffer: number[], text: string, width: number): void {
  const wrapped = wrapThermalText(text, width);
  for (const line of wrapped) {
    pushAsciiLine(buffer, line);
  }
}

function pushMetaLine(
  buffer: number[],
  paddedPrefix: string,
  value: string,
  width: number
): void {
  const cleanValue = sanitizeThermalText(value).replace(/\s+/g, ' ').trim() || '-';
  const availableFirstLine = Math.max(8, width - paddedPrefix.length);
  const valueLines = wrapThermalText(cleanValue, availableFirstLine);
  pushAsciiLine(buffer, `${paddedPrefix}${valueLines[0]}`);
  const indent = ' '.repeat(Math.min(paddedPrefix.length, Math.max(0, width - 8)));
  for (let i = 1; i < valueLines.length; i++) {
    pushAsciiLine(buffer, `${indent}${valueLines[i]}`);
  }
}

/**
 * Membangun payload byte ESC/POS standar untuk printer thermal 58mm (32 kol) / 80mm (48 kol).
 */
export function buildEscPosReceiptBytes(
  receipt: PosPrintableReceipt,
  config: Pick<PosPrinterConfig, 'paperWidth' | 'openCashDrawer'>
): Uint8Array {
  const width = getReceiptColumns(config.paperWidth);
  const divider = '-'.repeat(width);
  const profile = resolveProfile(receipt.profile);
  const bytes: number[] = [];

  bytes.push(...CMD_INIT);

  // Header koperasi (Center)
  bytes.push(...CMD_ALIGN_CENTER);
  bytes.push(...CMD_BOLD_ON);
  pushWrappedLines(bytes, profile.nama_koperasi, width);
  bytes.push(...CMD_BOLD_OFF);

  if (profile.alamat) {
    pushWrappedLines(bytes, profile.alamat, width);
  }

  const contactParts: string[] = [];
  if (profile.telepon) contactParts.push(`Telp: ${profile.telepon}`);
  if (profile.terminal_name) contactParts.push(profile.terminal_name);
  if (contactParts.length > 0) {
    pushWrappedLines(bytes, contactParts.join(' | '), width);
  }

  // Metadata transaksi (Left)
  bytes.push(...CMD_ALIGN_LEFT);
  pushAsciiLine(bytes, divider);
  pushMetaLine(bytes, 'No. Nota: ', receipt.saleNumber || '-', width);
  pushMetaLine(
    bytes,
    'Tanggal : ',
    formatDateTimeLabel(receipt.transactionDate, receipt.createdAt),
    width
  );
  pushMetaLine(bytes, 'Kasir   : ', receipt.cashierName || 'Kasir Utama', width);

  const buyerName = receipt.memberName
    ? `${receipt.memberName}${receipt.memberNrp ? ` (${receipt.memberNrp})` : ''}`
    : 'Umum';
  pushMetaLine(bytes, 'Pembeli : ', buyerName, width);

  if (receipt.memberSatker) {
    pushMetaLine(bytes, 'Satker  : ', receipt.memberSatker, width);
  }

  if (receipt.testInfo) {
    pushAsciiLine(bytes, divider);
    bytes.push(...CMD_BOLD_ON);
    pushAsciiLine(bytes, 'DETAIL UJI COBA PRINTER');
    bytes.push(...CMD_BOLD_OFF);
    pushMetaLine(bytes, 'Mode    : ', receipt.testInfo.modeLabel, width);
    pushMetaLine(bytes, 'Kertas  : ', receipt.testInfo.paperWidth, width);
    pushMetaLine(bytes, 'Salinan : ', `${receipt.testInfo.copies} rangkap`, width);
    pushMetaLine(bytes, 'Waktu   : ', receipt.testInfo.printedAtText, width);
  }

  // Daftar item
  pushAsciiLine(bytes, divider);
  bytes.push(...CMD_BOLD_ON);
  pushAsciiLine(bytes, formatTwoColumnLine('ITEM', 'TOTAL', width));
  bytes.push(...CMD_BOLD_OFF);
  pushAsciiLine(bytes, divider);

  for (const item of receipt.items || []) {
    pushWrappedLines(bytes, item.name, width);
    const unitLabel = item.unit ? ` ${item.unit}` : '';
    const leftQty = `${item.qty}${unitLabel} x ${formatRupiah(item.price)}`;
    const itemSubtotal = item.subtotal !== undefined ? item.subtotal : item.qty * item.price;
    pushAsciiLine(bytes, formatTwoColumnLine(leftQty, formatRupiah(itemSubtotal), width));
  }

  // Ringkasan total
  pushAsciiLine(bytes, divider);
  pushAsciiLine(bytes, formatTwoColumnLine('Subtotal', formatRupiah(receipt.subtotal), width));

  if ((receipt.discount || 0) > 0) {
    const pct =
      receipt.discountPercentage ??
      (receipt.subtotal > 0 ? Math.round((receipt.discount / receipt.subtotal) * 100) : 0);
    const discLabel = pct > 0 ? `Diskon Anggota (${pct}%)` : 'Diskon Anggota';
    pushAsciiLine(
      bytes,
      formatTwoColumnLine(discLabel, `- ${formatRupiah(receipt.discount)}`, width)
    );
  }

  bytes.push(...CMD_BOLD_ON);
  pushAsciiLine(bytes, formatTwoColumnLine('TOTAL', formatRupiah(receipt.total), width));
  bytes.push(...CMD_BOLD_OFF);

  // Rincian pembayaran split
  const paidCash = receipt.paidCash || 0;
  const paidDeposit = receipt.paidDeposit || 0;
  const paidCredit = receipt.paidCredit || 0;
  const hasPaymentSection =
    paidCash > 0 ||
    paidDeposit > 0 ||
    paidCredit > 0 ||
    receipt.changeAmount !== undefined;

  if (hasPaymentSection) {
    pushAsciiLine(bytes, divider);
    bytes.push(...CMD_BOLD_ON);
    pushAsciiLine(bytes, 'PEMBAYARAN');
    bytes.push(...CMD_BOLD_OFF);

    if (paidCash > 0) {
      pushAsciiLine(bytes, formatTwoColumnLine('Tunai', formatRupiah(paidCash), width));
    }
    if (paidDeposit > 0) {
      pushAsciiLine(
        bytes,
        formatTwoColumnLine('Simpanan Belanja', formatRupiah(paidDeposit), width)
      );
    }
    if (paidCredit > 0) {
      pushAsciiLine(bytes, formatTwoColumnLine('Bon Toko', formatRupiah(paidCredit), width));
    }

    const totalPaid = paidCash + paidDeposit + paidCredit;
    const change =
      receipt.changeAmount !== undefined
        ? Math.max(0, receipt.changeAmount)
        : Math.max(0, totalPaid - receipt.total);

    bytes.push(...CMD_BOLD_ON);
    pushAsciiLine(bytes, formatTwoColumnLine('Kembalian', formatRupiah(change), width));
    bytes.push(...CMD_BOLD_OFF);
  }

  // Footer
  pushAsciiLine(bytes, divider);
  bytes.push(...CMD_ALIGN_CENTER);
  if (profile.footer_notes) {
    pushWrappedLines(bytes, profile.footer_notes, width);
  }
  pushAsciiLine(bytes, 'Terima kasih atas kunjungan Anda');
  pushAsciiLine(bytes, 'Simpan struk sebagai bukti sah');

  // Feed + partial cut
  bytes.push(LF, LF, LF, LF);
  bytes.push(...CMD_PARTIAL_CUT);

  if (config.openCashDrawer === true) {
    bytes.push(...CMD_OPEN_CASH_DRAWER);
  }

  return new Uint8Array(bytes);
}

const BASE64_ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function encodeBytesToBase64Fallback(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const hasB1 = i + 1 < bytes.length;
    const hasB2 = i + 2 < bytes.length;
    const b1 = hasB1 ? bytes[i + 1] : 0;
    const b2 = hasB2 ? bytes[i + 2] : 0;
    const triplet = (b0 << 16) | (b1 << 8) | b2;

    out += BASE64_ALPHABET[(triplet >> 18) & 0x3f];
    out += BASE64_ALPHABET[(triplet >> 12) & 0x3f];
    out += hasB1 ? BASE64_ALPHABET[(triplet >> 6) & 0x3f] : '=';
    out += hasB2 ? BASE64_ALPHABET[triplet & 0x3f] : '=';
  }
  return out;
}

/**
 * Mengonversi Uint8Array menjadi string Base64 secara aman untuk RawBT URI.
 */
export function bytesToBase64(bytes: Uint8Array): string {
  if (typeof btoa === 'function') {
    const chunkSize = 0x8000;
    let binary = '';
    for (let i = 0; i < bytes.length; i += chunkSize) {
      const slice = bytes.subarray(i, i + chunkSize);
      binary += String.fromCharCode(...slice);
    }
    return btoa(binary);
  }
  return encodeBytesToBase64Fallback(bytes);
}

function escapeHtml(text: string): string {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function buildBrowserReceiptBodyHtml(receipt: PosPrintableReceipt): string {
  const profile = resolveProfile(receipt.profile);
  const contactParts: string[] = [];
  if (profile.telepon) contactParts.push(`Telp: ${profile.telepon}`);
  if (profile.terminal_name) contactParts.push(profile.terminal_name);

  const buyerName = receipt.memberName
    ? `${receipt.memberName}${receipt.memberNrp ? ` (${receipt.memberNrp})` : ''}`
    : 'Umum';

  const itemsHtml = (receipt.items || [])
    .map((item) => {
      const unitLabel = item.unit ? ` ${item.unit}` : '';
      const qtyLine = `${item.qty}${unitLabel} x ${formatRupiah(item.price)}`;
      const itemSubtotal = item.subtotal !== undefined ? item.subtotal : item.qty * item.price;
      return `
        <div class="item">
          <div class="item-name">${escapeHtml(item.name)}</div>
          <div class="row">
            <span>${escapeHtml(qtyLine)}</span>
            <span>${escapeHtml(formatRupiah(itemSubtotal))}</span>
          </div>
        </div>
      `;
    })
    .join('');

  const pct =
    receipt.discountPercentage ??
    (receipt.subtotal > 0 ? Math.round((receipt.discount / receipt.subtotal) * 100) : 0);
  const discountLabel = pct > 0 ? `Diskon Anggota (${pct}%)` : 'Diskon Anggota';

  const paidCash = receipt.paidCash || 0;
  const paidDeposit = receipt.paidDeposit || 0;
  const paidCredit = receipt.paidCredit || 0;
  const hasPaymentSection =
    paidCash > 0 ||
    paidDeposit > 0 ||
    paidCredit > 0 ||
    receipt.changeAmount !== undefined;

  const totalPaid = paidCash + paidDeposit + paidCredit;
  const change =
    receipt.changeAmount !== undefined
      ? Math.max(0, receipt.changeAmount)
      : Math.max(0, totalPaid - receipt.total);

  return `
    <div class="receipt-copy">
      <div class="center bold title">${escapeHtml(profile.nama_koperasi)}</div>
      ${profile.alamat ? `<div class="center small">${escapeHtml(profile.alamat)}</div>` : ''}
      ${contactParts.length > 0 ? `<div class="center small">${escapeHtml(contactParts.join(' | '))}</div>` : ''}
      <div class="divider"></div>
      <div class="meta">
        <div>No. Nota: ${escapeHtml(receipt.saleNumber || '-')}</div>
        <div>Tanggal : ${escapeHtml(formatDateTimeLabel(receipt.transactionDate, receipt.createdAt))}</div>
        <div>Kasir   : ${escapeHtml(receipt.cashierName || 'Kasir Utama')}</div>
        <div>Pembeli : ${escapeHtml(buyerName)}</div>
        ${receipt.memberSatker ? `<div>Satker  : ${escapeHtml(receipt.memberSatker)}</div>` : ''}
      </div>
      ${
        receipt.testInfo
          ? `
        <div class="divider"></div>
        <div class="bold">DETAIL UJI COBA PRINTER</div>
        <div class="meta">
          <div>Mode    : ${escapeHtml(receipt.testInfo.modeLabel)}</div>
          <div>Kertas  : ${escapeHtml(receipt.testInfo.paperWidth)}</div>
          <div>Salinan : ${escapeHtml(String(receipt.testInfo.copies))} rangkap</div>
          <div>Waktu   : ${escapeHtml(receipt.testInfo.printedAtText)}</div>
        </div>
      `
          : ''
      }
      <div class="divider"></div>
      <div class="row bold"><span>ITEM</span><span>TOTAL</span></div>
      <div class="divider"></div>
      ${itemsHtml}
      <div class="divider"></div>
      <div class="row"><span>Subtotal</span><span>${escapeHtml(formatRupiah(receipt.subtotal))}</span></div>
      ${
        (receipt.discount || 0) > 0
          ? `<div class="row"><span>${escapeHtml(discountLabel)}</span><span>- ${escapeHtml(formatRupiah(receipt.discount))}</span></div>`
          : ''
      }
      <div class="row bold total-row"><span>TOTAL</span><span>${escapeHtml(formatRupiah(receipt.total))}</span></div>
      ${
        hasPaymentSection
          ? `
        <div class="divider"></div>
        <div class="bold">PEMBAYARAN</div>
        ${paidCash > 0 ? `<div class="row"><span>Tunai</span><span>${escapeHtml(formatRupiah(paidCash))}</span></div>` : ''}
        ${paidDeposit > 0 ? `<div class="row"><span>Simpanan Belanja</span><span>${escapeHtml(formatRupiah(paidDeposit))}</span></div>` : ''}
        ${paidCredit > 0 ? `<div class="row"><span>Bon Toko</span><span>${escapeHtml(formatRupiah(paidCredit))}</span></div>` : ''}
        <div class="row bold"><span>Kembalian</span><span>${escapeHtml(formatRupiah(change))}</span></div>
      `
          : ''
      }
      <div class="divider"></div>
      ${profile.footer_notes ? `<div class="center small">${escapeHtml(profile.footer_notes)}</div>` : ''}
      <div class="center small" style="margin-top:4px;">Terima kasih atas kunjungan Anda</div>
      <div class="center small">Simpan struk sebagai bukti sah</div>
    </div>
  `;
}

export function buildBrowserReceiptHtml(
  receipt: PosPrintableReceipt,
  config: Pick<PosPrinterConfig, 'paperWidth' | 'copies'>
): string {
  const copiesCount = config.copies === 2 ? 2 : 1;
  const paperWidth = config.paperWidth === '80mm' ? '80mm' : '58mm';
  const fontSize = paperWidth === '80mm' ? '12px' : '11px';
  const padding = paperWidth === '80mm' ? '4mm' : '3mm';

  const bodyCopy = buildBrowserReceiptBodyHtml(receipt);
  const copiesHtml = Array.from({ length: copiesCount }, () => bodyCopy).join('');

  return `<!DOCTYPE html>
<html lang="id">
<head>
  <meta charset="utf-8" />
  <title>Struk ${escapeHtml(receipt.saleNumber || 'POS')}</title>
  <style>
    @page {
      size: ${paperWidth} auto;
      margin: 0;
    }
    * {
      box-sizing: border-box;
    }
    html, body {
      margin: 0;
      padding: 0;
      width: ${paperWidth};
      background: #ffffff;
      color: #000000;
      font-family: 'Courier New', Courier, monospace;
      font-size: ${fontSize};
      line-height: 1.35;
    }
    .receipt-copy {
      width: ${paperWidth};
      padding: ${padding};
      page-break-after: always;
    }
    .receipt-copy:last-child {
      page-break-after: auto;
    }
    .center {
      text-align: center;
    }
    .bold {
      font-weight: 700;
    }
    .title {
      font-size: 1.05em;
      margin-bottom: 2px;
    }
    .small {
      font-size: 0.9em;
    }
    .divider {
      border-top: 1px dashed #000000;
      margin: 5px 0;
    }
    .row {
      display: flex;
      justify-content: space-between;
      gap: 8px;
    }
    .item {
      margin-bottom: 4px;
    }
    .item-name {
      font-weight: 600;
      word-break: break-word;
    }
    .meta {
      white-space: pre-wrap;
      word-break: break-word;
    }
    .total-row {
      margin-top: 2px;
      font-size: 1.05em;
    }
  </style>
</head>
<body>
  ${copiesHtml}
</body>
</html>`;
}

/**
 * Mencetak struk melalui dialog cetak browser menggunakan iframe tersembunyi (atau fallback window).
 */
export async function printReceiptViaBrowser(
  receipt: PosPrintableReceipt,
  config: PosPrinterConfig
): Promise<void> {
  if (typeof document === 'undefined' || !document.body) {
    throw new Error('Cetak browser hanya tersedia di lingkungan browser.');
  }

  const html = buildBrowserReceiptHtml(receipt, config);

  const iframe = document.createElement('iframe');
  iframe.setAttribute('aria-hidden', 'true');
  iframe.style.position = 'fixed';
  iframe.style.right = '0';
  iframe.style.bottom = '0';
  iframe.style.width = '0';
  iframe.style.height = '0';
  iframe.style.border = '0';
  iframe.style.opacity = '0';
  iframe.style.pointerEvents = 'none';

  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    try {
      iframe.parentNode?.removeChild(iframe);
    } catch {
      // Ignore DOM cleanup errors
    }
  };

  try {
    document.body.appendChild(iframe);
    const frameWindow = iframe.contentWindow;
    const frameDoc = iframe.contentDocument || frameWindow?.document;

    if (!frameWindow || !frameDoc) {
      cleanup();
      throw new Error('Iframe cetak tidak tersedia');
    }

    frameDoc.open();
    frameDoc.write(html);
    frameDoc.close();

    frameWindow.addEventListener?.('afterprint', () => {
      setTimeout(cleanup, 300);
    });
    setTimeout(cleanup, 60000);

    frameWindow.focus?.();
    if (typeof frameWindow.print !== 'function') {
      throw new Error('Fungsi print iframe tidak tersedia');
    }
    frameWindow.print();
  } catch {
    cleanup();
    if (typeof window !== 'undefined' && typeof window.open === 'function') {
      const popup = window.open('', '_blank', 'width=400,height=650');
      if (popup && popup.document) {
        popup.document.open();
        popup.document.write(html);
        popup.document.close();
        popup.focus?.();
        popup.print?.();
        return;
      }
    }
    throw new Error('Gagal membuka dialog cetak browser. Periksa izin popup browser Anda.');
  }
}

function concatUint8Arrays(chunks: Uint8Array[]): Uint8Array {
  const totalLength = chunks.reduce((sum, arr) => sum + arr.length, 0);
  const merged = new Uint8Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.length;
  }
  return merged;
}

export function buildRawbtPrintUrl(
  receipt: PosPrintableReceipt,
  config: Pick<PosPrinterConfig, 'paperWidth' | 'copies' | 'openCashDrawer'>
): string {
  const copiesCount = config.copies === 2 ? 2 : 1;
  const copyPayloads: Uint8Array[] = [];

  for (let i = 0; i < copiesCount; i++) {
    copyPayloads.push(
      buildEscPosReceiptBytes(receipt, {
        paperWidth: config.paperWidth,
        openCashDrawer: i === 0 ? config.openCashDrawer : false,
      })
    );
  }

  const combined = concatUint8Arrays(copyPayloads);
  return `rawbt:base64,${bytesToBase64(combined)}`;
}

function dispatchRawbtUrl(url: string): void {
  if (typeof document !== 'undefined' && document.body) {
    const link = document.createElement('a');
    link.href = url;
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    return;
  }

  if (typeof window !== 'undefined' && window.location) {
    window.location.href = url;
    return;
  }

  throw new Error('Redirect RawBT hanya dapat dijalankan di browser Android.');
}

/**
 * Dispatcher utama pencetakan struk POS sesuai mode printer kasir aktif.
 */
export async function printPosReceipt(
  receipt: PosPrintableReceipt,
  config: PosPrinterConfig,
  options: PrintPosReceiptOptions = {}
): Promise<PrintPosReceiptResult> {
  const copiesCount = config.copies === 2 ? 2 : 1;

  if (config.mode === 'browser') {
    try {
      await printReceiptViaBrowser(receipt, config);
      return {
        ok: true,
        modeUsed: 'browser',
        fallbackUsed: false,
        message: 'Dialog cetak browser dibuka.',
      };
    } catch (err) {
      return {
        ok: false,
        modeUsed: 'browser',
        fallbackUsed: false,
        message:
          err instanceof Error ? err.message : 'Gagal membuka dialog cetak browser.',
      };
    }
  }

  if (config.mode === 'rawbt') {
    try {
      const rawbtUrl = buildRawbtPrintUrl(receipt, config);
      dispatchRawbtUrl(rawbtUrl);
      return {
        ok: true,
        modeUsed: 'rawbt',
        fallbackUsed: false,
        message: 'Struk dikirim ke aplikasi RawBT.',
        url: rawbtUrl,
      };
    } catch (err) {
      return {
        ok: false,
        modeUsed: 'rawbt',
        fallbackUsed: false,
        message: err instanceof Error ? err.message : 'Gagal mengirim struk ke RawBT.',
      };
    }
  }

  // Mode 'bluetooth'
  try {
    for (let i = 0; i < copiesCount; i++) {
      const escPosBytes = buildEscPosReceiptBytes(receipt, {
        paperWidth: config.paperWidth,
        openCashDrawer: i === 0 ? config.openCashDrawer : false,
      });
      await writeBluetoothChunks(escPosBytes);
    }
    return {
      ok: true,
      modeUsed: 'bluetooth',
      fallbackUsed: false,
      message: `Struk berhasil dicetak (${copiesCount} rangkap) via Bluetooth.`,
    };
  } catch (err) {
    const errMsg =
      err instanceof Error ? err.message : 'Gagal mencetak ke printer Bluetooth.';

    if (options.fallbackToBrowser) {
      try {
        await printReceiptViaBrowser(receipt, config);
        return {
          ok: true,
          modeUsed: 'browser',
          fallbackUsed: true,
          message: `${errMsg} Dialihkan ke dialog cetak browser.`,
        };
      } catch (browserErr) {
        const browserMsg =
          browserErr instanceof Error
            ? browserErr.message
            : 'Dialog cetak browser juga gagal dibuka.';
        return {
          ok: false,
          modeUsed: 'bluetooth',
          fallbackUsed: true,
          message: `${errMsg} Fallback cetak browser gagal: ${browserMsg}`,
        };
      }
    }

    return {
      ok: false,
      modeUsed: 'bluetooth',
      fallbackUsed: false,
      message: errMsg,
    };
  }
}

const MODE_LABELS: Record<PosPrinterMode, string> = {
  browser: 'Browser Print',
  bluetooth: 'Web Bluetooth ESC/POS',
  rawbt: 'RawBT Android',
};

/**
 * Mencetak struk uji coba berisi informasi konfigurasi printer kasir saat ini.
 */
export async function printTestReceipt(
  config: PosPrinterConfig,
  cashierName: string,
  profile?: Partial<KoperasiProfile>
): Promise<PrintPosReceiptResult> {
  const now = new Date();
  const printedAtText = `${padTwo(now.getDate())}/${padTwo(now.getMonth() + 1)}/${now.getFullYear()} ${padTwo(now.getHours())}:${padTwo(now.getMinutes())}:${padTwo(now.getSeconds())}`;

  const testReceipt: PosPrintableReceipt = {
    saleNumber: 'TEST-PRINTER',
    transactionDate: now,
    cashierName: cashierName || 'Kasir Utama',
    memberName: 'UJI COBA KONEKSI',
    items: [
      {
        name: 'Contoh Barang Uji Cetak',
        qty: 1,
        unit: 'pcs',
        price: 10000,
      },
    ],
    subtotal: 10000,
    discount: 0,
    total: 10000,
    paidCash: 10000,
    changeAmount: 0,
    profile,
    testInfo: {
      modeLabel: MODE_LABELS[config.mode] || config.mode,
      paperWidth: config.paperWidth,
      copies: config.copies === 2 ? 2 : 1,
      printedAtText,
    },
  };

  return printPosReceipt(testReceipt, config);
}
