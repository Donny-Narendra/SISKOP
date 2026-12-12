import React, { useEffect, useRef, useState } from 'react';
import { apiFetch } from '../../lib/apiClient';
import type { Produk } from '../../services/koperasiService';

interface QuickAddProductModalProps {
  isOpen: boolean;
  initialQuery: string;
  onClose: () => void;
  onCreated: (newProduct: Produk, qtyToCart: number, syncVersion?: number) => void;
}

const QUICK_UNITS = ['buah', 'pcs', 'pack', 'renteng', 'botol'];

export async function submitQuickAddProduct(params: {
  sku?: string;
  name: string;
  sellPrice: number;
  buyPrice: number;
  stock: number;
  unit: string;
  qtyToCart: number;
  onCreated: (newProduct: Produk, qtyToCart: number, syncVersion?: number) => void;
}): Promise<{ product: Produk; syncVersion?: number }> {
  const res = await apiFetch<{ product?: Produk; sync_version?: number | null }>('/api/products', {
    method: 'POST',
    body: JSON.stringify({
      sku: params.sku?.trim() || undefined,
      name: params.name,
      sell_price: params.sellPrice,
      buy_price: params.buyPrice,
      stock: params.stock,
      unit: params.unit,
      min_stock_alert: 0,
      is_active: true,
    }),
  });

  if (!res?.product) {
    throw new Error('Respons server tidak mengembalikan data produk.');
  }

  const syncVersion =
    typeof res.sync_version === 'number' && Number.isFinite(res.sync_version)
      ? res.sync_version
      : undefined;

  params.onCreated(res.product, params.qtyToCart, syncVersion);
  return { product: res.product, syncVersion };
}

export default function QuickAddProductModal({
  isOpen,
  initialQuery,
  onClose,
  onCreated,
}: QuickAddProductModalProps) {
  const [sku, setSku] = useState('');
  const [name, setName] = useState('');
  const [sellPrice, setSellPrice] = useState('');
  const [buyPrice, setBuyPrice] = useState('0');
  const [stock, setStock] = useState('1');
  const [unit, setUnit] = useState('buah');
  const [qtyToCart, setQtyToCart] = useState('1');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const nameInputRef = useRef<HTMLInputElement>(null);
  const sellPriceInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!isOpen) return;

    const trimmed = initialQuery.trim();
    const isBarcode = /^\d{6,18}$/.test(trimmed);

    setSku(isBarcode ? trimmed : '');
    setName(isBarcode ? '' : trimmed);
    setSellPrice('');
    setBuyPrice('0');
    setStock('1');
    setUnit('buah');
    setQtyToCart('1');
    setErrorMsg(null);
    setSubmitting(false);

    const timer = window.setTimeout(() => {
      if (isBarcode || !trimmed) {
        nameInputRef.current?.focus();
      } else {
        sellPriceInputRef.current?.focus();
      }
    }, 60);

    return () => window.clearTimeout(timer);
  }, [isOpen, initialQuery]);

  if (!isOpen) return null;

  const handleQtyChange = (val: string) => {
    setQtyToCart(val);
    const parsedQty = Math.max(1, Math.round(Number(val) || 1));
    const parsedStock = Math.max(0, Math.round(Number(stock) || 0));
    if (parsedQty > parsedStock) {
      setStock(String(parsedQty));
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    const trimmedName = name.trim();
    if (!trimmedName) {
      setErrorMsg('Nama produk wajib diisi.');
      nameInputRef.current?.focus();
      return;
    }

    const parsedSellPrice = Math.round(Number(sellPrice) || 0);
    if (parsedSellPrice <= 0) {
      setErrorMsg('Harga jual wajib lebih dari Rp 0.');
      sellPriceInputRef.current?.focus();
      return;
    }

    const parsedBuyPrice = Math.max(0, Math.round(Number(buyPrice) || 0));
    const parsedQty = Math.max(1, Math.round(Number(qtyToCart) || 1));
    const parsedStock = Math.max(parsedQty, Math.round(Number(stock) || 0));
    const trimmedUnit = unit.trim() || 'buah';

    setSubmitting(true);
    try {
      await submitQuickAddProduct({
        sku,
        name: trimmedName,
        sellPrice: parsedSellPrice,
        buyPrice: parsedBuyPrice,
        stock: parsedStock,
        unit: trimmedUnit,
        qtyToCart: parsedQty,
        onCreated,
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Gagal menyimpan produk baru.';
      setErrorMsg(msg);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="quick-add-product-title"
    >
      <div className="bg-surface rounded-2xl w-full max-w-lg overflow-hidden shadow-xl border border-outline-variant/40 flex flex-col max-h-[92vh]">
        <div className="px-5 py-4 border-b border-outline-variant/30 flex items-center justify-between bg-surface-container-lowest">
          <div className="flex items-center gap-2.5">
            <span className="material-symbols-outlined text-primary text-[24px]">add_shopping_cart</span>
            <div>
              <h2 id="quick-add-product-title" className="text-title-lg font-title-lg text-on-surface">
                Tambah Barang Cepat
              </h2>
              <p className="text-label-sm text-on-surface-variant">
                Langsung simpan ke inventori &amp; masukkan ke keranjang POS
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            className="text-on-surface-variant hover:text-on-surface disabled:opacity-50"
            aria-label="Tutup modal"
          >
            <span className="material-symbols-outlined">close</span>
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 flex flex-col gap-3.5 overflow-y-auto">
          {errorMsg && (
            <div className="p-3 rounded-lg bg-error/10 border border-error/30 text-error text-xs font-medium">
              {errorMsg}
            </div>
          )}

          <div className="flex flex-col gap-1">
            <label className="text-label-md font-label-md text-on-surface-variant">
              SKU / Barcode <span className="text-xs font-normal opacity-75">(opsional)</span>
            </label>
            <input
              type="text"
              value={sku}
              onChange={(e) => setSku(e.target.value)}
              placeholder="Scan barcode atau kosongkan (Auto-SKU)"
              className="px-3.5 py-2 bg-surface-container-lowest border border-outline rounded-lg text-body-md font-mono focus:border-primary focus:ring-1 focus:ring-primary outline-none"
              disabled={submitting}
            />
          </div>

          <div className="flex flex-col gap-1">
            <label className="text-label-md font-label-md text-on-surface-variant">
              Nama Produk <span className="text-error">*</span>
            </label>
            <input
              ref={nameInputRef}
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Contoh: Minyak Sereh 100ml"
              className="px-3.5 py-2 bg-surface-container-lowest border border-outline rounded-lg text-body-md focus:border-primary focus:ring-1 focus:ring-primary outline-none"
              required
              disabled={submitting}
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="flex flex-col gap-1">
              <label className="text-label-md font-label-md text-on-surface-variant">
                Harga Jual (Rp) <span className="text-error">*</span>
              </label>
              <input
                ref={sellPriceInputRef}
                type="number"
                min={1}
                step={1}
                value={sellPrice}
                onChange={(e) => setSellPrice(e.target.value)}
                placeholder="15000"
                className="px-3.5 py-2 bg-surface-container-lowest border border-outline rounded-lg text-body-md font-mono focus:border-primary focus:ring-1 focus:ring-primary outline-none"
                required
                disabled={submitting}
              />
            </div>

            <div className="flex flex-col gap-1">
              <label className="text-label-md font-label-md text-on-surface-variant">
                Harga Beli / Modal (Rp)
              </label>
              <input
                type="number"
                min={0}
                step={1}
                value={buyPrice}
                onChange={(e) => setBuyPrice(e.target.value)}
                placeholder="0"
                className="px-3.5 py-2 bg-surface-container-lowest border border-outline rounded-lg text-body-md font-mono focus:border-primary focus:ring-1 focus:ring-primary outline-none"
                disabled={submitting}
              />
            </div>
          </div>

          <p className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-md px-2.5 py-1.5">
            Isi <strong>0</strong> jika belum tahu harga modal; produk akan ditandai{' '}
            <strong>&lsquo;Perlu Cek Modal&rsquo;</strong> di Manajemen Produk.
          </p>

          <div className="grid grid-cols-3 gap-3">
            <div className="flex flex-col gap-1">
              <label className="text-label-md font-label-md text-on-surface-variant">Stok Awal</label>
              <input
                type="number"
                min={0}
                step={1}
                value={stock}
                onChange={(e) => setStock(e.target.value)}
                className="px-3 py-2 bg-surface-container-lowest border border-outline rounded-lg text-body-md font-mono focus:border-primary focus:ring-1 focus:ring-primary outline-none"
                disabled={submitting}
              />
            </div>

            <div className="flex flex-col gap-1">
              <label className="text-label-md font-label-md text-on-surface-variant">Satuan</label>
              <input
                type="text"
                value={unit}
                onChange={(e) => setUnit(e.target.value)}
                placeholder="buah"
                className="px-3 py-2 bg-surface-container-lowest border border-outline rounded-lg text-body-md focus:border-primary focus:ring-1 focus:ring-primary outline-none"
                disabled={submitting}
              />
            </div>

            <div className="flex flex-col gap-1">
              <label className="text-label-md font-label-md text-on-surface-variant">Qty Keranjang</label>
              <input
                type="number"
                min={1}
                step={1}
                value={qtyToCart}
                onChange={(e) => handleQtyChange(e.target.value)}
                className="px-3 py-2 bg-surface-container-lowest border border-outline rounded-lg text-body-md font-mono focus:border-primary focus:ring-1 focus:ring-primary outline-none"
                required
                disabled={submitting}
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] text-on-surface-variant mr-1">Satuan cepat:</span>
            {QUICK_UNITS.map((preset) => (
              <button
                key={preset}
                type="button"
                onClick={() => setUnit(preset)}
                disabled={submitting}
                className={`px-2.5 py-1 rounded-md text-xs font-medium border transition-colors ${
                  unit.trim().toLowerCase() === preset
                    ? 'bg-primary text-on-primary border-primary'
                    : 'bg-surface-container-low text-on-surface-variant border-outline-variant/60 hover:bg-surface-container'
                }`}
              >
                {preset}
              </button>
            ))}
          </div>

          <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-outline-variant/30 mt-1">
            <button
              type="button"
              onClick={onClose}
              disabled={submitting}
              className="px-4 py-2 rounded-lg text-primary font-label-lg hover:bg-primary/5 transition-colors disabled:opacity-50"
            >
              Batal
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="flex items-center gap-2 bg-primary text-on-primary px-5 py-2 rounded-lg font-label-lg shadow hover:bg-primary/90 transition-colors disabled:opacity-50"
            >
              <span className="material-symbols-outlined text-[18px]">
                {submitting ? 'refresh' : 'check'}
              </span>
              {submitting ? 'Menyimpan...' : 'Simpan & Masuk Keranjang'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
