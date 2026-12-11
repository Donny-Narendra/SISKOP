/**
 * Menormalkan nama produk untuk menghasilkan slug dan hash Auto-SKU yang konsisten
 * lintas fitur (katalog produk dan impor riwayat penjualan).
 */
export function normalizeProductNameForSku(productName: string): string {
  return String(productName ?? '').trim().replace(/\s+/g, ' ').toUpperCase();
}

function fnv1a32(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/**
 * Menghasilkan kode SKU otomatis yang deterministik dan unik berbasis nama produk.
 * Format: AUTO-{SLUG_MAX_12}-{4_CHAR_HEX_HASH} dengan fallback akhiran -2, -3, dst.
 * bila `usedSkus` diberikan dan terjadi bentrokan dengan SKU lain.
 */
export function generateDeterministicAutoSku(
  productName: string,
  usedSkus?: Set<string>
): string {
  const normalizedName = normalizeProductNameForSku(productName);
  const slug = normalizedName.replace(/[^A-Z0-9]/g, '').slice(0, 12) || 'ITEM';
  const hash4 = fnv1a32(normalizedName).toString(16).toUpperCase().padStart(8, '0').slice(0, 4);
  const baseSku = `AUTO-${slug}-${hash4}`;

  let candidate = baseSku;
  if (usedSkus) {
    let suffix = 2;
    while (usedSkus.has(candidate.toUpperCase())) {
      candidate = `${baseSku}-${suffix}`;
      suffix += 1;
    }
    usedSkus.add(candidate.toUpperCase());
  }

  return candidate;
}

/**
 * Menyelesaikan Auto-SKU secara termemoisasi berbasis `normalizedName -> autoSku`
 * sehingga baris berulang dengan nama produk sama dan SKU kosong pada berkas
 * riwayat penjualan selalu memetakan ke satu kode SKU yang sama.
 */
export function resolveDeterministicAutoSkuForMap(
  productName: string,
  nameToSkuMap: Map<string, string>,
  usedSkus: Set<string>
): string {
  const normalizedName = normalizeProductNameForSku(productName);
  const existing = nameToSkuMap.get(normalizedName);
  if (existing !== undefined) {
    return existing;
  }

  const resolvedSku = generateDeterministicAutoSku(productName, usedSkus);
  nameToSkuMap.set(normalizedName, resolvedSku);
  return resolvedSku;
}
