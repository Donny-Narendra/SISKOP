import { describe, it, expect } from 'vitest';
import {
  normalizeProductNameForSku,
  generateDeterministicAutoSku,
  resolveDeterministicAutoSkuForMap,
} from './autoSku';
import { generateDeterministicAutoSku as productServiceGenerateAutoSku } from '../services/productService';

describe('autoSku', () => {
  describe('normalizeProductNameForSku', () => {
    it('trims, collapses whitespace, and uppercases product names', () => {
      expect(normalizeProductNameForSku('  fotocopy   f4  ')).toBe('FOTOCOPY F4');
      expect(normalizeProductNameForSku('\tKertas\n HVS   A4 ')).toBe('KERTAS HVS A4');
      expect(normalizeProductNameForSku('')).toBe('');
    });
  });

  describe('generateDeterministicAutoSku', () => {
    it('produces deterministic AUTO-{SLUG_MAX_12}-{4HEX} identical across modules', () => {
      const skuA = generateDeterministicAutoSku('FOTOCOPY F4', new Set());
      const skuB = productServiceGenerateAutoSku('  fotocopy   f4 ', new Set());
      const skuWithoutSet = generateDeterministicAutoSku('FOTOCOPY F4');

      expect(skuA).toMatch(/^AUTO-FOTOCOPYF4-[0-9A-F]{4}$/);
      expect(skuB).toBe(skuA);
      expect(skuWithoutSet).toBe(skuA);
    });

    it('truncates slug to 12 alphanumeric characters and falls back to ITEM when empty', () => {
      const longSku = generateDeterministicAutoSku('Handuk Merah Anggun Jumbo');
      expect(longSku).toMatch(/^AUTO-HANDUKMERAHA-[0-9A-F]{4}$/);

      const symbolOnlySku = generateDeterministicAutoSku('--- !!! ---');
      expect(symbolOnlySku).toMatch(/^AUTO-ITEM-[0-9A-F]{4}$/);
    });

    it('appends -2 and -3 suffixes on collisions in usedSkus regardless of input casing', () => {
      const baseSku = generateDeterministicAutoSku('FOTOCOPY F4');
      const usedSkus = new Set<string>([baseSku.toUpperCase()]);

      const second = generateDeterministicAutoSku('fotocopy f4', usedSkus);
      const third = generateDeterministicAutoSku('Fotocopy   F4', usedSkus);

      expect(second).toBe(`${baseSku}-2`);
      expect(third).toBe(`${baseSku}-3`);
      expect(usedSkus.has(second.toUpperCase())).toBe(true);
      expect(usedSkus.has(third.toUpperCase())).toBe(true);
    });
  });

  describe('resolveDeterministicAutoSkuForMap', () => {
    it('memoizes repeated blank-SKU rows for the same normalized name without appending -2', () => {
      const nameToSkuMap = new Map<string, string>();
      const usedSkus = new Set<string>();

      const first = resolveDeterministicAutoSkuForMap('FOTOCOPY F4', nameToSkuMap, usedSkus);
      const second = resolveDeterministicAutoSkuForMap('  fotocopy   f4 ', nameToSkuMap, usedSkus);
      const third = resolveDeterministicAutoSkuForMap('Fotocopy F4', nameToSkuMap, usedSkus);

      expect(first).toMatch(/^AUTO-FOTOCOPYF4-[0-9A-F]{4}$/);
      expect(second).toBe(first);
      expect(third).toBe(first);
      expect(usedSkus.size).toBe(1);
    });

    it('still resolves explicit SKU collisions cleanly while memoizing subsequent occurrences', () => {
      const baseSku = generateDeterministicAutoSku('FOTOCOPY F4');
      const nameToSkuMap = new Map<string, string>();
      const usedSkus = new Set<string>([baseSku.toUpperCase()]);

      const first = resolveDeterministicAutoSkuForMap('FOTOCOPY F4', nameToSkuMap, usedSkus);
      const repeated = resolveDeterministicAutoSkuForMap('  fotocopy   f4 ', nameToSkuMap, usedSkus);
      const other = resolveDeterministicAutoSkuForMap('PULPEN HITAM', nameToSkuMap, usedSkus);

      expect(first).toBe(`${baseSku}-2`);
      expect(repeated).toBe(`${baseSku}-2`);
      expect(other).toMatch(/^AUTO-PULPENHITAM-[0-9A-F]{4}$/);
      expect(other).not.toBe(first);
    });
  });
});
