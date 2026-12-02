import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, it, expect } from 'vitest';
import InfoTooltip, { computePopoverLeft } from './InfoTooltip';

describe('InfoTooltip', () => {
  it('renders accessible trigger button in SSR/Node without throwing', () => {
    const html = renderToStaticMarkup(
      <InfoTooltip
        title="Kaidah Arus Kas (Cash Basis)"
        content="Hanya mencatat penerimaan uang tunai dan transfer riil."
        testId="info-tooltip-test"
      />
    );

    expect(html).toContain('type="button"');
    expect(html).toContain('aria-label="Informasi: Kaidah Arus Kas (Cash Basis)"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('aria-haspopup="dialog"');
    expect(html).toContain('data-testid="info-tooltip-test"');
  });

  it('supports custom ariaLabel override', () => {
    const html = renderToStaticMarkup(
      <InfoTooltip
        title="Judul Tooltip"
        content="Isi penjelasan."
        ariaLabel="Penjelasan khusus akuntansi"
      />
    );

    expect(html).toContain('aria-label="Penjelasan khusus akuntansi"');
  });

  it('supports right-aligned tooltip trigger rendering cleanly in SSR', () => {
    const html = renderToStaticMarkup(
      <InfoTooltip
        title="SHU Akrual vs. Likuiditas Kas Pembagian"
        content="Penjelasan SHU akrual dan likuiditas kas."
        align="right"
        testId="info-tooltip-estimasi-shu-bersih"
      />
    );

    expect(html).toContain('data-testid="info-tooltip-estimasi-shu-bersih"');
    expect(html).toContain('aria-label="Informasi: SHU Akrual vs. Likuiditas Kas Pembagian"');
  });
});

describe('computePopoverLeft', () => {
  it('aligns popover right edge with trigger right edge without overflowing right viewport edge', () => {
    const rect = { left: 1240, right: 1260, width: 20 };
    const popoverWidth = 320;
    const viewportWidth = 1280;

    const left = computePopoverLeft(rect, popoverWidth, viewportWidth, 'right');

    expect(left).toBe(940);
    expect(left + popoverWidth).toBeLessThanOrEqual(viewportWidth - 12);
  });

  it('clamps right-aligned popover to VIEWPORT_PADDING when trigger is near left edge', () => {
    const rect = { left: 16, right: 36, width: 20 };
    const popoverWidth = 320;
    const viewportWidth = 375;

    const left = computePopoverLeft(rect, popoverWidth, viewportWidth, 'right');

    expect(left).toBe(12);
  });

  it('aligns center and left safely within [12, viewportWidth - popoverWidth - 12]', () => {
    const popoverWidth = 320;
    const viewportWidth = 1280;

    expect(computePopoverLeft({ left: 600, right: 620, width: 20 }, popoverWidth, viewportWidth, 'center')).toBe(450);
    expect(computePopoverLeft({ left: 1200, right: 1220, width: 20 }, popoverWidth, viewportWidth, 'center')).toBe(948);
    expect(computePopoverLeft({ left: 4, right: 24, width: 20 }, popoverWidth, viewportWidth, 'left')).toBe(12);
    expect(computePopoverLeft({ left: 1100, right: 1120, width: 20 }, popoverWidth, viewportWidth, 'left')).toBe(948);
  });
});
