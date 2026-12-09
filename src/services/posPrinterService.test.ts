import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  DEFAULT_POS_PRINTER_CONFIG,
  THERMAL_PRINTER_SERVICE_UUIDS,
  getPrinterStorageKey,
  loadPrinterConfig,
  savePrinterConfig,
  isWebBluetoothSupported,
  connectBluetoothPrinter,
  disconnectBluetoothPrinter,
  getBluetoothConnectionStatus,
  subscribeBluetoothStatus,
  writeBluetoothChunks,
  type PosPrinterConfig,
  type BluetoothDeviceLike,
} from './posPrinterService';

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

describe('posPrinterService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorageMock.clear();
    disconnectBluetoothPrinter();
    vi.unstubAllGlobals();
  });

  afterEach(() => {
    disconnectBluetoothPrinter();
    vi.unstubAllGlobals();
  });

  describe('getPrinterStorageKey', () => {
    it('mengembalikan key spesifik userId dan fallback ke default saat kosong/null', () => {
      expect(getPrinterStorageKey('user-a')).toBe('siskop_pos_printer_v1_user-a');
      expect(getPrinterStorageKey('  kasir-02  ')).toBe('siskop_pos_printer_v1_kasir-02');
      expect(getPrinterStorageKey(null)).toBe('siskop_pos_printer_v1_default');
      expect(getPrinterStorageKey(undefined)).toBe('siskop_pos_printer_v1_default');
      expect(getPrinterStorageKey('')).toBe('siskop_pos_printer_v1_default');
      expect(getPrinterStorageKey('   ')).toBe('siskop_pos_printer_v1_default');
    });
  });

  describe('localStorage isolation & validation', () => {
    it('mengisolasi konfigurasi printer antar userId berbeda dan default tanpa request jaringan', () => {
      const fetchSpy = vi.fn();
      vi.stubGlobal('fetch', fetchSpy);

      const configA: PosPrinterConfig = {
        mode: 'bluetooth',
        paperWidth: '80mm',
        autoPrint: true,
        copies: 2,
        openCashDrawer: true,
        bluetoothDeviceName: 'RPP02N-KasirA',
        bluetoothDeviceId: 'bt-a',
      };

      const configB: PosPrinterConfig = {
        mode: 'rawbt',
        paperWidth: '58mm',
        autoPrint: false,
        copies: 1,
        openCashDrawer: false,
        bluetoothDeviceName: null,
        bluetoothDeviceId: null,
      };

      savePrinterConfig('user-a', configA);
      savePrinterConfig('user-b', configB);

      expect(loadPrinterConfig('user-a')).toEqual(configA);
      expect(loadPrinterConfig('user-b')).toEqual(configB);
      expect(loadPrinterConfig(null)).toEqual(DEFAULT_POS_PRINTER_CONFIG);

      expect(mockStorage['siskop_pos_printer_v1_user-a']).toBeDefined();
      expect(mockStorage['siskop_pos_printer_v1_user-b']).toBeDefined();
      expect(mockStorage['siskop_pos_printer_v1_default']).toBeUndefined();
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('melakukan sanitasi dan fallback ke default jika JSON localStorage rusak atau bernilai tidak valid', () => {
      mockStorage[getPrinterStorageKey('user-corrupt')] = '{not-valid-json';
      expect(loadPrinterConfig('user-corrupt')).toEqual(DEFAULT_POS_PRINTER_CONFIG);

      mockStorage[getPrinterStorageKey('user-invalid')] = JSON.stringify({
        mode: 'serial-dot-matrix',
        paperWidth: '110mm',
        autoPrint: 'yes',
        copies: 9,
        openCashDrawer: 'true',
        bluetoothDeviceName: '   ',
        bluetoothDeviceId: 123,
      });

      expect(loadPrinterConfig('user-invalid')).toEqual({
        mode: 'browser',
        paperWidth: '58mm',
        autoPrint: false,
        copies: 1,
        openCashDrawer: false,
        bluetoothDeviceName: null,
        bluetoothDeviceId: null,
      });
    });
  });

  describe('Web Bluetooth session & writeBluetoothChunks', () => {
    it('melempar error yang jelas saat writeBluetoothChunks dipanggil sebelum terhubung', async () => {
      expect(getBluetoothConnectionStatus().connected).toBe(false);
      await expect(writeBluetoothChunks(new Uint8Array([0x1b, 0x40]))).rejects.toThrow(
        /Printer Bluetooth belum terhubung/i
      );
    });

    it('menghubungkan Web Bluetooth, memberi notifikasi subscriber, dan memecah payload > 256 byte menjadi chunk berurutan', async () => {
      const writtenChunks: number[][] = [];
      let disconnectedCallback: (() => void) | null = null;

      const writeValueWithoutResponse = vi.fn(async (chunk: BufferSource) => {
        const view = chunk as Uint8Array;
        writtenChunks.push(Array.from(view));
      });

      const serverDisconnect = vi.fn();
      const mockServer = {
        connected: true,
        disconnect: serverDisconnect,
        connect: vi.fn(),
        getPrimaryServices: vi.fn(async () => [
          {
            uuid: THERMAL_PRINTER_SERVICE_UUIDS[0],
            getCharacteristics: vi.fn(async () => [
              {
                uuid: 'char-write-no-resp',
                properties: { writeWithoutResponse: true, write: true },
                writeValueWithoutResponse,
              },
            ]),
          },
        ]),
      };
      mockServer.connect.mockResolvedValue(mockServer);

      const mockDevice: BluetoothDeviceLike = {
        id: 'dev-pos-58',
        name: 'Thermal-58BT',
        addEventListener: vi.fn((type: string, listener: () => void) => {
          if (type === 'gattserverdisconnected') {
            disconnectedCallback = listener;
          }
        }),
        removeEventListener: vi.fn(),
        gatt: mockServer,
      };

      const requestDevice = vi.fn(async () => mockDevice);
      vi.stubGlobal('navigator', { bluetooth: { requestDevice } });

      expect(isWebBluetoothSupported()).toBe(true);

      const statusEvents: boolean[] = [];
      const unsubscribe = subscribeBluetoothStatus((status) => {
        statusEvents.push(status.connected);
      });

      const status = await connectBluetoothPrinter();
      expect(requestDevice).toHaveBeenCalledWith({
        acceptAllDevices: true,
        optionalServices: [...THERMAL_PRINTER_SERVICE_UUIDS],
      });
      expect(status).toEqual({
        supported: true,
        connected: true,
        deviceName: 'Thermal-58BT',
        deviceId: 'dev-pos-58',
      });
      expect(statusEvents).toEqual([true]);

      // Build 300-byte payload (> 256 bytes) -> 128 + 128 + 44
      const payload = new Uint8Array(300);
      for (let i = 0; i < payload.length; i++) {
        payload[i] = i % 256;
      }

      await writeBluetoothChunks(payload, 128, 0);

      expect(writeValueWithoutResponse).toHaveBeenCalledTimes(3);
      expect(writtenChunks.map((c) => c.length)).toEqual([128, 128, 44]);
      expect(writtenChunks.flat()).toEqual(Array.from(payload));

      // Simulate physical printer disconnect event
      expect(disconnectedCallback).not.toBeNull();
      disconnectedCallback?.();
      expect(getBluetoothConnectionStatus().connected).toBe(false);
      expect(statusEvents).toEqual([true, false]);

      unsubscribe();
    });
  });
});
