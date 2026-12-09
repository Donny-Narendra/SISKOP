export type PosPrinterMode = 'browser' | 'bluetooth' | 'rawbt';
export type PosPaperWidth = '58mm' | '80mm';

export interface PosPrinterConfig {
  mode: PosPrinterMode;
  paperWidth: PosPaperWidth;
  autoPrint: boolean;
  copies: 1 | 2;
  openCashDrawer: boolean;
  bluetoothDeviceName?: string | null;
  bluetoothDeviceId?: string | null;
}

export interface BluetoothConnectionStatus {
  supported: boolean;
  connected: boolean;
  deviceName: string | null;
  deviceId: string | null;
}

export interface BluetoothCharacteristicPropertiesLike {
  write?: boolean;
  writeWithoutResponse?: boolean;
}

export interface BluetoothRemoteGATTCharacteristicLike {
  uuid?: string;
  properties?: BluetoothCharacteristicPropertiesLike;
  writeValueWithoutResponse?: (value: BufferSource) => Promise<void>;
  writeValueWithResponse?: (value: BufferSource) => Promise<void>;
  writeValue?: (value: BufferSource) => Promise<void>;
}

export interface BluetoothRemoteGATTServiceLike {
  uuid?: string;
  getCharacteristics: () => Promise<BluetoothRemoteGATTCharacteristicLike[]>;
}

export interface BluetoothRemoteGATTServerLike {
  connected?: boolean;
  connect: () => Promise<BluetoothRemoteGATTServerLike>;
  disconnect?: () => void;
  getPrimaryServices?: () => Promise<BluetoothRemoteGATTServiceLike[]>;
  getPrimaryService?: (service: string) => Promise<BluetoothRemoteGATTServiceLike>;
}

export interface BluetoothDeviceLike {
  id?: string;
  name?: string;
  gatt?: BluetoothRemoteGATTServerLike;
  addEventListener?: (type: string, listener: () => void) => void;
  removeEventListener?: (type: string, listener: () => void) => void;
}

export interface BluetoothNavigatorLike {
  requestDevice: (options: {
    acceptAllDevices?: boolean;
    filters?: Array<Record<string, unknown>>;
    optionalServices?: string[];
  }) => Promise<BluetoothDeviceLike>;
}

export const THERMAL_PRINTER_SERVICE_UUIDS: readonly string[] = [
  '000018f0-0000-1000-8000-00805f9b34fb',
  'e7810a71-73ae-499d-8c15-faa9aef0c3f2',
  '49535343-fe7d-4ae5-8fa9-9fafd205e455',
  '0000ff00-0000-1000-8000-00805f9b34fb',
  '0000ffe0-0000-1000-8000-00805f9b34fb',
  '00001101-0000-1000-8000-00805f9b34fb',
];

export const DEFAULT_POS_PRINTER_CONFIG: PosPrinterConfig = {
  mode: 'browser',
  paperWidth: '58mm',
  autoPrint: false,
  copies: 1,
  openCashDrawer: false,
  bluetoothDeviceName: null,
  bluetoothDeviceId: null,
};

const PRINTER_STORAGE_KEY_PREFIX = 'siskop_pos_printer_v1_';

let activeDevice: BluetoothDeviceLike | null = null;
let activeServer: BluetoothRemoteGATTServerLike | null = null;
let activeCharacteristic: BluetoothRemoteGATTCharacteristicLike | null = null;
let disconnectListener: (() => void) | null = null;
const statusListeners = new Set<(status: BluetoothConnectionStatus) => void>();

function getStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
    if (typeof localStorage !== 'undefined') {
      return localStorage;
    }
  } catch {
    // Ignore storage access errors in restricted environments
  }
  return null;
}

function getBluetoothNavigator(): BluetoothNavigatorLike | null {
  try {
    if (typeof navigator !== 'undefined') {
      const bt = (navigator as Navigator & { bluetooth?: BluetoothNavigatorLike }).bluetooth;
      if (bt && typeof bt.requestDevice === 'function') {
        return bt;
      }
    }
  } catch {
    // Ignore navigator access errors
  }
  return null;
}

function isValidMode(value: unknown): value is PosPrinterMode {
  return value === 'browser' || value === 'bluetooth' || value === 'rawbt';
}

function isValidPaperWidth(value: unknown): value is PosPaperWidth {
  return value === '58mm' || value === '80mm';
}

function sanitizePrinterConfig(raw: unknown): PosPrinterConfig {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_POS_PRINTER_CONFIG };
  }
  const obj = raw as Record<string, unknown>;

  const mode = isValidMode(obj.mode) ? obj.mode : DEFAULT_POS_PRINTER_CONFIG.mode;
  const paperWidth = isValidPaperWidth(obj.paperWidth)
    ? obj.paperWidth
    : DEFAULT_POS_PRINTER_CONFIG.paperWidth;
  const autoPrint =
    typeof obj.autoPrint === 'boolean' ? obj.autoPrint : DEFAULT_POS_PRINTER_CONFIG.autoPrint;
  const copies: 1 | 2 = obj.copies === 2 ? 2 : 1;
  const openCashDrawer =
    typeof obj.openCashDrawer === 'boolean'
      ? obj.openCashDrawer
      : DEFAULT_POS_PRINTER_CONFIG.openCashDrawer;
  const bluetoothDeviceName =
    typeof obj.bluetoothDeviceName === 'string' && obj.bluetoothDeviceName.trim()
      ? obj.bluetoothDeviceName.trim()
      : null;
  const bluetoothDeviceId =
    typeof obj.bluetoothDeviceId === 'string' && obj.bluetoothDeviceId.trim()
      ? obj.bluetoothDeviceId.trim()
      : null;

  return {
    mode,
    paperWidth,
    autoPrint,
    copies,
    openCashDrawer,
    bluetoothDeviceName,
    bluetoothDeviceId,
  };
}

/**
 * Menghasilkan key localStorage unik per akun kasir pada perangkat saat ini.
 */
export function getPrinterStorageKey(userId?: string | null): string {
  const normalized = typeof userId === 'string' ? userId.trim() : '';
  return `${PRINTER_STORAGE_KEY_PREFIX}${normalized || 'default'}`;
}

/**
 * Membaca konfigurasi printer lokal untuk userId tertentu (0 request jaringan/D1).
 */
export function loadPrinterConfig(userId?: string | null): PosPrinterConfig {
  try {
    const storage = getStorage();
    if (!storage) {
      return { ...DEFAULT_POS_PRINTER_CONFIG };
    }
    const raw = storage.getItem(getPrinterStorageKey(userId));
    if (!raw) {
      return { ...DEFAULT_POS_PRINTER_CONFIG };
    }
    return sanitizePrinterConfig(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_POS_PRINTER_CONFIG };
  }
}

/**
 * Menyimpan konfigurasi printer ke localStorage khusus akun kasir pada perangkat saat ini.
 */
export function savePrinterConfig(
  userId: string | null | undefined,
  config: PosPrinterConfig
): PosPrinterConfig {
  const sanitized = sanitizePrinterConfig(config);
  try {
    const storage = getStorage();
    if (storage) {
      storage.setItem(getPrinterStorageKey(userId), JSON.stringify(sanitized));
    }
  } catch (err) {
    console.warn('Gagal menyimpan konfigurasi printer ke localStorage:', err);
  }
  return sanitized;
}

export function isWebBluetoothSupported(): boolean {
  return getBluetoothNavigator() !== null;
}

export function getBluetoothConnectionStatus(): BluetoothConnectionStatus {
  const supported = isWebBluetoothSupported();
  const gattConnected = activeServer
    ? activeServer.connected !== false
    : activeDevice?.gatt?.connected !== false;
  const connected = Boolean(activeDevice && activeCharacteristic && gattConnected);

  return {
    supported,
    connected,
    deviceName: connected ? activeDevice?.name?.trim() || 'Printer Bluetooth' : null,
    deviceId: connected ? activeDevice?.id || null : null,
  };
}

function notifyBluetoothStatusListeners(): void {
  const snapshot = getBluetoothConnectionStatus();
  statusListeners.forEach((listener) => {
    try {
      listener(snapshot);
    } catch {
      // Prevent broken listener from blocking remaining subscribers
    }
  });
}

function cleanupSessionState(notify: boolean): void {
  if (activeDevice && disconnectListener && activeDevice.removeEventListener) {
    try {
      activeDevice.removeEventListener('gattserverdisconnected', disconnectListener);
    } catch {
      // Ignore cleanup errors
    }
  }
  activeDevice = null;
  activeServer = null;
  activeCharacteristic = null;
  disconnectListener = null;

  if (notify) {
    notifyBluetoothStatusListeners();
  }
}

/**
 * Berlangganan perubahan status koneksi printer Web Bluetooth di sesi aktif.
 */
export function subscribeBluetoothStatus(
  listener: (status: BluetoothConnectionStatus) => void
): () => void {
  statusListeners.add(listener);
  return () => {
    statusListeners.delete(listener);
  };
}

async function resolveGattServices(
  server: BluetoothRemoteGATTServerLike
): Promise<BluetoothRemoteGATTServiceLike[]> {
  if (typeof server.getPrimaryServices === 'function') {
    try {
      const services = await server.getPrimaryServices();
      if (services && services.length > 0) {
        return services;
      }
    } catch {
      // Fallback to probing known thermal printer service UUIDs individually
    }
  }

  const found: BluetoothRemoteGATTServiceLike[] = [];
  if (typeof server.getPrimaryService === 'function') {
    for (const uuid of THERMAL_PRINTER_SERVICE_UUIDS) {
      try {
        const svc = await server.getPrimaryService(uuid);
        if (svc) {
          found.push(svc);
        }
      } catch {
        // Ignore UUIDs not exposed by this device
      }
    }
  }
  return found;
}

async function findWritableCharacteristic(
  server: BluetoothRemoteGATTServerLike
): Promise<BluetoothRemoteGATTCharacteristicLike | null> {
  const services = await resolveGattServices(server);
  let fallbackWriteChar: BluetoothRemoteGATTCharacteristicLike | null = null;

  for (const service of services) {
    let chars: BluetoothRemoteGATTCharacteristicLike[] = [];
    try {
      chars = await service.getCharacteristics();
    } catch {
      continue;
    }
    for (const char of chars) {
      if (char.properties?.writeWithoutResponse) {
        return char;
      }
      if (char.properties?.write && !fallbackWriteChar) {
        fallbackWriteChar = char;
      }
    }
  }

  return fallbackWriteChar;
}

/**
 * Memilih dan menghubungkan printer thermal melalui Web Bluetooth API.
 */
export async function connectBluetoothPrinter(): Promise<BluetoothConnectionStatus> {
  const bt = getBluetoothNavigator();
  if (!bt) {
    throw new Error(
      'Web Bluetooth API tidak didukung di browser ini. Gunakan Chrome/Edge/Android atau pilih mode cetak Browser / RawBT.'
    );
  }

  if (activeServer && activeServer.connected !== false) {
    try {
      activeServer.disconnect?.();
    } catch {
      // Ignore prior disconnect errors
    }
  }
  cleanupSessionState(false);

  const device = await bt.requestDevice({
    acceptAllDevices: true,
    optionalServices: [...THERMAL_PRINTER_SERVICE_UUIDS],
  });

  if (!device.gatt) {
    throw new Error('Perangkat Bluetooth yang dipilih tidak menyediakan layanan GATT.');
  }

  const server = await device.gatt.connect();
  const writableChar = await findWritableCharacteristic(server);

  if (!writableChar) {
    try {
      server.disconnect?.();
    } catch {
      // Ignore disconnect error on unsupported device
    }
    throw new Error(
      'Printer Bluetooth tidak memiliki characteristic tulis (write/writeWithoutResponse) yang kompatibel.'
    );
  }

  activeDevice = device;
  activeServer = server;
  activeCharacteristic = writableChar;
  disconnectListener = () => {
    cleanupSessionState(true);
  };
  device.addEventListener?.('gattserverdisconnected', disconnectListener);

  notifyBluetoothStatusListeners();
  return getBluetoothConnectionStatus();
}

/**
 * Memutuskan koneksi printer Web Bluetooth pada sesi aktif.
 */
export function disconnectBluetoothPrinter(): void {
  try {
    if (activeServer && activeServer.connected !== false) {
      activeServer.disconnect?.();
    } else if (activeDevice?.gatt && activeDevice.gatt.connected !== false) {
      activeDevice.gatt.disconnect?.();
    }
  } catch {
    // Ignore hardware disconnect errors
  }
  cleanupSessionState(true);
}

async function writeSingleBluetoothChunk(
  characteristic: BluetoothRemoteGATTCharacteristicLike,
  chunk: Uint8Array<ArrayBuffer>
): Promise<void> {
  if (
    characteristic.properties?.writeWithoutResponse &&
    typeof characteristic.writeValueWithoutResponse === 'function'
  ) {
    await characteristic.writeValueWithoutResponse(chunk);
    return;
  }
  if (
    characteristic.properties?.write &&
    typeof characteristic.writeValueWithResponse === 'function'
  ) {
    await characteristic.writeValueWithResponse(chunk);
    return;
  }
  if (typeof characteristic.writeValueWithoutResponse === 'function') {
    await characteristic.writeValueWithoutResponse(chunk);
    return;
  }
  if (typeof characteristic.writeValueWithResponse === 'function') {
    await characteristic.writeValueWithResponse(chunk);
    return;
  }
  if (typeof characteristic.writeValue === 'function') {
    await characteristic.writeValue(chunk);
    return;
  }
  throw new Error('Characteristic printer Bluetooth tidak mendukung pengiriman data.');
}

/**
 * Mengirim payload ESC/POS ke printer Bluetooth secara bertahap (chunk 128 byte, jeda 20ms).
 */
export async function writeBluetoothChunks(
  bytes: Uint8Array,
  chunkSize: number = 128,
  delayMs: number = 20
): Promise<void> {
  const status = getBluetoothConnectionStatus();
  if (!status.connected || !activeCharacteristic) {
    throw new Error(
      'Printer Bluetooth belum terhubung. Silakan sambungkan printer dari tombol Pengaturan Printer.'
    );
  }

  if (bytes.length === 0) {
    return;
  }

  const safeChunkSize = Math.max(1, Math.floor(chunkSize));
  const safeDelayMs = Math.max(0, Math.floor(delayMs));

  for (let offset = 0; offset < bytes.length; offset += safeChunkSize) {
    const end = Math.min(offset + safeChunkSize, bytes.length);
    const chunk = new Uint8Array(bytes.subarray(offset, end));
    await writeSingleBluetoothChunk(activeCharacteristic, chunk);

    if (end < bytes.length && safeDelayMs > 0) {
      await new Promise<void>((resolve) => setTimeout(resolve, safeDelayMs));
    }
  }
}
