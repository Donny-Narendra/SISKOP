import React, { useEffect, useRef, useState } from 'react';
import { ApiError } from '../../lib/apiClient';
import type { Produk } from '../../services/koperasiService';
import { normalizeProductRow, quickCreateProduct } from '../../services/productService';
import { markDataOrigin } from '../../utils/dataOrigin';
import { patchCachedProductRows } from '../../utils/masterSyncCache';

export interface QuickAddCategoryOption {
  id: string;
  name: string;
}

interface QuickAddProductModalProps {
  isOpen: boolean;
  initialQuery: string;
  categories?: QuickAddCategoryOption[];
  onClose: () => void;
  onCreated: (newProduct: Produk, qtyToCart: number, syncVersion?: number) => void;
}

const QUICK_UNITS = ['buah', 'pcs', 'pack', 'renteng', 'botol'];

function extractConflictProduct(err: unknown): Produk | null {
  if (!(err instanceof ApiError) || err.status !== 409) {
    return null;
  }
  if (!err.data || typeof err.data !== 'object') {
    return null;
  }
  const raw = (err.data as { existing_product?: unknown }).existing_product;
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  const candidate = raw as Partial<Produk>;
  if (typeof candidate.id !== 'string' || !candidate.id.trim()) {
    return null;
  }
  const normalized = normalizeProductRow(candidate as Produk);
  markDataOrigin(normalized, 'D1_LIVE', { deep: true });
  return normalized;
}

export async function submitQuickAddProduct(params: {
  sku?: string;
  name: string;
  sellPrice: number;
  buyPrice: number;
  stock: number;
  unit: string;
  categoryId?: string | null;
  qtyToCart: number;
  onCreated: (newProduct: Produk, qtyToCart: number, syncVersion?: number) => void;
}): Promise<{ product: Produk; syncVersion?: number }> {
  const result = await quickCreateProduct({
    sku: params.sku,
    name: params.name,
    sell_price: params.sellPrice,
    buy_price: params.buyPrice,
    stock: params.stock,
    unit: params.unit,
    category_id: params.categoryId,
    min_stock_alert: 0,
    is_active: true,
  });

  params.onCreated(result.product, params.qtyToCart, result.syncVersion);
  return result;
}

export default function QuickAddProductModal({
  isOpen,
  initialQuery,
  categories = [],
  onClose,
  onCreated,
}: QuickAddProductModalProps) {
  const [sku, setSku] = useState('');
  const [name, setName] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [sellPrice, setSellPrice] = useState('');
  const [buyPrice, setBuyPrice] = useState('0');
  const [stock, setStock] = useState('1');
  const [unit, setUnit] = useState('buah');
  const [qtyToCart, setQtyToCart] = useState('1');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [conflictProduct, setConflictProduct] = useState<Produk | null>(null);

  const nameInputRef = useRef<HTMLInputElement>(null);
  const sellPriceInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!isOpen) return;

    const trimmed = initialQuery.trim();
    const isBarcode = /^\d{6,18}$/.test(trimmed);

    setSku(isBarcode ? trimmed : '');
    setName(isBarcode ? '' : trimmed);
    setCategoryId('');
    setSellPrice('');
    setBuyPrice('0');
    setStock('1');
    setUnit('buah');
    setQtyToCart('1');
    setErrorMsg(null);
    setConflictProduct(null);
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

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, submitting, onClose]);

  if (!isOpen) return null;

  const handleQtyChange = (val: string) => {
    setQtyToCart(val);
    const parsedQty = Math.max(1, Math.round(Number(val) || 1));
    const parsedStock = Math.max(0, Math.round(Number(stock) || 0));
    if (parsedQty > parsedStock) {
      setStock(String(parsedQty));
    }
  };

  const handleUseExistingProduct = async () => {
    if (!conflictProduct || submitting) return;
    setSubmitting(true);
    setErrorMsg(null);
    try {
      const normalized = normalizeProductRow(conflictProduct);
      markDataOrigin(normalized, 'D1_LIVE', { deep: true });
      await patchCachedProductRows<Produk>([normalized], { prependNew: true });
      markDataOrigin(normalized, 'D1_LIVE', { deep: true });
      const parsedQty = Math.max(1, Math.round(Number(qtyToCart) || 1));
      setConflictProduct(null);
      onCreated(normalized, parsedQty, undefined);
    } catch (err: unknown) {
      const msg =
        err instanceof Error ? err.message : 'Gagal menggunakan produk yang sudah ada.';
      setErrorMsg(msg);
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setErrorMsg(null);
    setConflictProduct(null);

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
        categoryId: categoryId || undefined,
        qtyToCart: parsedQty,
        onCreated,
      });
    } catch (err: unknown) {
      const existing = extractConflictProduct(err);
      if (existing) {
        setConflictProduct(existing);
        setErrorMsg(
          err instanceof Error
            ? err.message
            : `SKU "${existing.sku}" sudah terdaftar pada produk lain.`
        );
      } else {
        setConflictProduct(null);
        const msg = err instanceof Error ? err.message : 'Gagal menyimpan produk baru.';
        setErrorMsg(msg);
      }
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
            <span
              className="material-symbols-outlined text-primary text-[24px]"
              data-origin-static="true"
            >
              add_shopping_cart
            </span>
            <div>
              <h2
                id="quick-add-product-title"
                className="text-title-lg font-title-lg text-on-surface"
                data-origin-static="true"
              >
                Tambah Barang Cepat
              </h2>
              <p
                className="text-label-sm text-on-surface-variant"
                data-origin-static="true"
              >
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
            data-origin-static="true"
          >
            <span className="material-symbols-outlined">close</span>
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 flex flex-col gap-3.5 overflow-y-auto">
          {conflictProduct ? (
            <div
              className="p-3.5 rounded-lg bg-amber-50 border border-amber-300 text-amber-950 flex flex-col gap-2.5"
              role="alert"
            >
              <div className="text-xs font-semibold" data-origin-static="true">
                SKU sudah terdaftar di server — gunakan produk yang ada?
              </div>
              <div className="text-xs bg-white/80 border border-amber-200 rounded-md px-3 py-2 flex flex-col gap-0.5">
                <div className="font-semibold text-on-surface">{conflictProduct.name}</div>
                <div className="font-mono text-[11px] text-on-surface-variant">
                  {conflictProduct.sku} &middot; Rp{' '}
                  {conflictProduct.sell_price.toLocaleString('id-ID')} &middot; Stok:{' '}
                  {conflictProduct.stock} {conflictProduct.unit}
                </div>
              </div>
              <div className="flex items-center justify-end">
                <button
                  type="button"
                  onClick={handleUseExistingProduct}
                  disabled={submitting}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-primary text-on-primary text-xs font-semibold hover:bg-primary/90 transition-colors disabled:opacity-50"
                  data-origin-static="true"
                >
                  <span className="material-symbols-outlined text-[16px]">add_shopping_cart</span>
                  Gunakan Produk Ini &amp; Masuk Keranjang
                </button>
              </div>
            </div>
          ) : (
            errorMsg && (
              <div
                className="p-3 rounded-lg bg-error/10 border border-error/30 text-error text-xs font-medium"
                role="alert"
              >
                {errorMsg}
              </div>
            )
          )}

          <div className="flex flex-col gap-1">
            <label
              htmlFor="quick-add-sku"
              className="text-label-md font-label-md text-on-surface-variant"
              data-origin-static="true"
            >
              SKU / Barcode <span className="text-xs font-normal opacity-75">(opsional)</span>
            </label>
            <input
              id="quick-add-sku"
              type="text"
              value={sku}
              onChange={(e) => {
                setSku(e.target.value);
                if (conflictProduct) setConflictProduct(null);
              }}
              placeholder="Scan barcode atau kosongkan (Auto-SKU)"
              className="px-3.5 py-2 bg-surface-container-lowest border border-outline rounded-lg text-body-md font-mono focus:border-primary focus:ring-1 focus:ring-primary outline-none"
              disabled={submitting}
            />
          </div>

          <div className="flex flex-col gap-1">
            <label
              htmlFor="quick-add-name"
              className="text-label-md font-label-md text-on-surface-variant"
              data-origin-static="true"
            >
              Nama Produk <span className="text-error">*</span>
            </label>
            <input
              id="quick-add-name"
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

          <div className="flex flex-col gap-1">
            <label
              htmlFor="quick-add-category"
              className="text-label-md font-label-md text-on-surface-variant"
              data-origin-static="true"
            >
              Kategori <span className="text-xs font-normal opacity-75">(opsional)</span>
            </label>
            <select
              id="quick-add-category"
              value={categoryId}
              onChange={(e) => setCategoryId(e.target.value)}
              className="px-3.5 py-2 bg-surface-container-lowest border border-outline rounded-lg text-body-md focus:border-primary focus:ring-1 focus:ring-primary outline-none"
              disabled={submitting}
            >
              <option value="" data-origin-static="true">
                Tanpa kategori (opsional)
              </option>
              {categories.map((cat) => (
                <option key={cat.id} value={cat.id}>
                  {cat.name}
                </option>
              ))}
            </select>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="flex flex-col gap-1">
              <label
                htmlFor="quick-add-sell-price"
                className="text-label-md font-label-md text-on-surface-variant"
                data-origin-static="true"
              >
                Harga Jual (Rp) <span className="text-error">*</span>
              </label>
              <input
                id="quick-add-sell-price"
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
              <label
                htmlFor="quick-add-buy-price"
                className="text-label-md font-label-md text-on-surface-variant"
                data-origin-static="true"
              >
                Harga Beli / Modal (Rp)
              </label>
              <input
                id="quick-add-buy-price"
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

          <p
            className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-md px-2.5 py-1.5"
            data-origin-static="true"
          >
            Isi <strong>0</strong> jika belum tahu harga modal; produk akan ditandai{' '}
            <strong>&lsquo;Perlu Cek Modal&rsquo;</strong> di Manajemen Produk.
          </p>

          <div className="grid grid-cols-3 gap-3">
            <div className="flex flex-col gap-1">
              <label
                htmlFor="quick-add-stock"
                className="text-label-md font-label-md text-on-surface-variant"
                data-origin-static="true"
              >
                Stok Awal
              </label>
              <input
                id="quick-add-stock"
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
              <label
                htmlFor="quick-add-unit"
                className="text-label-md font-label-md text-on-surface-variant"
                data-origin-static="true"
              >
                Satuan
              </label>
              <input
                id="quick-add-unit"
                type="text"
                value={unit}
                onChange={(e) => setUnit(e.target.value)}
                placeholder="buah"
                className="px-3 py-2 bg-surface-container-lowest border border-outline rounded-lg text-body-md focus:border-primary focus:ring-1 focus:ring-primary outline-none"
                disabled={submitting}
              />
            </div>

            <div className="flex flex-col gap-1">
              <label
                htmlFor="quick-add-qty"
                className="text-label-md font-label-md text-on-surface-variant"
                data-origin-static="true"
              >
                Qty Keranjang
              </label>
              <input
                id="quick-add-qty"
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
            <span
              className="text-[11px] text-on-surface-variant mr-1"
              data-origin-static="true"
            >
              Satuan cepat:
            </span>
            {QUICK_UNITS.map((preset) => (
              <button
                key={preset}
                type="button"
                onClick={() => setUnit(preset)}
                disabled={submitting}
                data-origin-static="true"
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
              data-origin-static="true"
              className="px-4 py-2 rounded-lg text-primary font-label-lg hover:bg-primary/5 transition-colors disabled:opacity-50"
            >
              Batal
            </button>
            <button
              type="submit"
              disabled={submitting}
              data-origin-static="true"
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
