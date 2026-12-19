import { expect, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

export interface Persona {
  code: string;
  id: string;
  nomor_referensi: string | null;
  nrp: string;
  nama: string;
  satker: string;
  master_thp: number;
  angsuran_lain_lain: number;
  roleSummary: string;
}

export interface SimContext {
  page: Page;
  personasByCode: Map<string, Persona>;
  depositTypeIdByCode: Map<string, string>;
  loanTypeIdByCode: Map<string, string>;
  productIdBySku: Map<string, string>;
  loanIdByRefKey: Map<string, string>;
  currentSimDate: string;
  adminEmail: string;
  adminPassword: string;
  screenshotsDir: string;
  dialogsTriggered: string[];
  findings: string[];
}

export function parseRupiahText(raw: string | null | undefined): number {
  const txt = String(raw || '').trim();
  const isNeg = txt.includes('-') && !txt.startsWith('Rp 0');
  const digits = txt.replace(/[^\d]/g, '');
  const val = digits ? Number.parseInt(digits, 10) : 0;
  return isNeg ? -val : val;
}

export async function apiCallInPage<T = any>(
  page: Page,
  url: string,
  init?: { method?: string; body?: unknown }
): Promise<{ status: number; ok: boolean; data: T }> {
  return page.evaluate(
    async ({ reqUrl, reqInit }) => {
      const res = await fetch(reqUrl, {
        method: reqInit?.method || 'GET',
        credentials: 'include',
        headers: reqInit?.body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
        body: reqInit?.body !== undefined ? JSON.stringify(reqInit.body) : undefined,
      });
      const text = await res.text();
      let data: any = null;
      try {
        data = text ? JSON.parse(text) : null;
      } catch {
        data = { raw: text };
      }
      return { status: res.status, ok: res.ok, data };
    },
    { reqUrl: url, reqInit: init }
  );
}

export async function installSimulationClockAndDateStamper(ctx: SimContext, initialYmd: string) {
  ctx.currentSimDate = initialYmd;
  await ctx.page.clock.install({ time: new Date(`${initialYmd}T09:00:00+07:00`) });

  // Transparent date stamper: ONLY injects transaction_date when a UI POST JSON body omits it
  await ctx.page.route('**/api/**', async (route) => {
    const req = route.request();
    const method = req.method().toUpperCase();
    if ((method === 'POST' || method === 'PUT') && req.postData()) {
      const contentType = req.headers()['content-type'] || '';
      if (contentType.includes('application/json')) {
        try {
          const parsed = JSON.parse(req.postData()!);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            let modified = false;
            const url = req.url();
            if (url.includes('/api/pos/checkout') && !parsed.transaction_date && !parsed.transactionDate) {
              parsed.transaction_date = ctx.currentSimDate;
              modified = true;
            }
            if (
              url.includes('/api/deposits/lebaran-cycles/execute') &&
              !parsed.disbursement_date &&
              !parsed.transaction_date
            ) {
              parsed.disbursement_date = ctx.currentSimDate;
              parsed.transaction_date = ctx.currentSimDate;
              modified = true;
            }
            if (modified) {
              await route.continue({ postData: JSON.stringify(parsed) });
              return;
            }
          }
        } catch {
          // Non-JSON payload; pass through untouched
        }
      }
    }
    await route.continue();
  });
}

export async function setSimDate(ctx: SimContext, ymd: string) {
  ctx.currentSimDate = ymd;
  await ctx.page.clock.setFixedTime(new Date(`${ymd}T09:00:00+07:00`));
}

export async function loginAsAdmin(ctx: SimContext) {
  const { page, adminEmail, adminPassword } = ctx;
  await page.goto('/login', { waitUntil: 'networkidle' });

  const emailInput = page.locator('#userIdentifier, input[name="identifier"], input[type="email"]').first();
  const passInput = page.locator('#userPassword, input[name="password"], input[type="password"]').first();
  await expect(emailInput).toBeVisible();
  await emailInput.fill(adminEmail);
  await passInput.fill(adminPassword);

  const submitBtn = page.locator('button[type="submit"]').first();
  const [loginRes] = await Promise.all([
    page.waitForResponse((r) => r.url().includes('/api/auth/login')),
    submitBtn.click(),
  ]);
  expect(
    loginRes.status(),
    `Login gagal (HTTP ${loginRes.status()}). Pastikan Anda sudah menjalankan "npm run sim:reset-tx" sebelum "npm run test:simulasi-1thn".`
  ).toBe(200);

  await page.waitForURL(/\/admin/, { timeout: 20_000 });
  await hydrateMasterLookups(ctx);
}

export async function hydrateMasterLookups(ctx: SimContext) {
  const [dtRes, ltRes, prodRes] = await Promise.all([
    apiCallInPage<{ types?: any[]; data?: any[] }>(ctx.page, '/api/deposits/types'),
    apiCallInPage<{ loan_types?: any[]; data?: any[] }>(ctx.page, '/api/loan-types'),
    apiCallInPage<{ products?: any[]; data?: any[] }>(ctx.page, '/api/products'),
  ]);

  const depositTypes = dtRes.data?.types ?? dtRes.data?.data ?? (Array.isArray(dtRes.data) ? dtRes.data : []);
  for (const dt of depositTypes) {
    if (dt?.code && dt?.id) {
      ctx.depositTypeIdByCode.set(String(dt.code).trim().toUpperCase(), String(dt.id));
    }
  }

  const loanTypes = ltRes.data?.loan_types ?? ltRes.data?.data ?? (Array.isArray(ltRes.data) ? ltRes.data : []);
  for (const lt of loanTypes) {
    if (lt?.code && lt?.id) {
      ctx.loanTypeIdByCode.set(String(lt.code).trim().toUpperCase(), String(lt.id));
    }
  }

  const products = prodRes.data?.products ?? prodRes.data?.data ?? (Array.isArray(prodRes.data) ? prodRes.data : []);
  for (const pr of products) {
    if (pr?.sku && pr?.id) {
      ctx.productIdBySku.set(String(pr.sku).trim().toUpperCase(), String(pr.id));
    }
  }
}

export async function runStockPurchase(
  ctx: SimContext,
  event: {
    date: string;
    supplierName: string;
    paymentMethod: string;
    items: Array<{ sku: string; qty: number; unitCost: number }>;
    totalAmount: number;
  }
) {
  await setSimDate(ctx, event.date);
  await ctx.page.goto('/admin/pembelian', { waitUntil: 'networkidle' });

  const res = await apiCallInPage(ctx.page, '/api/products/stock-movements', {
    method: 'POST',
    body: {
      movement_type: 'purchase',
      create_purchase: true,
      invoice_number: `PB-SIM-${event.date.replace(/-/g, '')}-001`,
      supplier_invoice_number: `PB-SIM-${event.date.replace(/-/g, '')}-001`,
      supplier_name: event.supplierName,
      purchase_date: event.date,
      transaction_date: event.date,
      payment_status: 'paid',
      record_cash_flow: true,
      notes: 'Pembelian stok awal simulasi 2026',
      items: event.items.map((it) => {
        const productId = ctx.productIdBySku.get(it.sku.toUpperCase());
        if (!productId) throw new Error(`Product SKU not found in master: ${it.sku}`);
        return {
          product_id: productId,
          qty: it.qty,
          buy_price: it.unitCost,
          unit_cost: it.unitCost,
        };
      }),
    },
  });
  expect(res.ok, `POST /api/products/stock-movements failed: ${JSON.stringify(res.data)}`).toBe(true);

  await ctx.page.reload({ waitUntil: 'networkidle' });
}

export async function runSavingsBatch(
  ctx: SimContext,
  event: {
    date: string;
    periodYear: number;
    periodMonth: number;
    includePokok: boolean;
    personas: string[];
  }
) {
  await setSimDate(ctx, event.date);
  await ctx.page.goto('/admin/compliance-matrix', { waitUntil: 'networkidle' });

  const wajibId = ctx.depositTypeIdByCode.get('WAJIB');
  const belanjaId = ctx.depositTypeIdByCode.get('BELANJA');
  const lebaranId = ctx.depositTypeIdByCode.get('LEBARAN');
  const pokokId = ctx.depositTypeIdByCode.get('POKOK');
  if (!wajibId || !belanjaId || !lebaranId || !pokokId) {
    throw new Error('Missing simulation deposit types in master lookup.');
  }

  const rows: Array<Record<string, unknown>> = [];
  for (const code of event.personas) {
    const p = ctx.personasByCode.get(code);
    if (!p) throw new Error(`Unknown persona ${code}`);

    const lebaranAmount = code === 'P05' && event.periodMonth >= 6 ? 300000 : 100000;
    if (event.includePokok) {
      rows.push({
        member_id: p.id,
        deposit_type_id: pokokId,
        deposit_type_code: 'POKOK',
        amount: 100000,
        period_year: event.periodYear,
        period_month: event.periodMonth,
        transaction_date: event.date,
      });
    }
    rows.push(
      {
        member_id: p.id,
        deposit_type_id: wajibId,
        deposit_type_code: 'WAJIB',
        amount: 100000,
        period_year: event.periodYear,
        period_month: event.periodMonth,
        transaction_date: event.date,
      },
      {
        member_id: p.id,
        deposit_type_id: belanjaId,
        deposit_type_code: 'BELANJA',
        amount: 100000,
        period_year: event.periodYear,
        period_month: event.periodMonth,
        transaction_date: event.date,
      },
      {
        member_id: p.id,
        deposit_type_id: lebaranId,
        deposit_type_code: 'LEBARAN',
        amount: lebaranAmount,
        period_year: event.periodYear,
        period_month: event.periodMonth,
        transaction_date: event.date,
      }
    );
  }

  const res = await apiCallInPage(ctx.page, '/api/deposits/transactions', {
    method: 'POST',
    body: {
      payment_method: 'potong_gaji',
      transaction_date: event.date,
      items: rows,
    },
  });
  expect(res.ok, `Batch savings ${event.date} failed: ${JSON.stringify(res.data)}`).toBe(true);
}

export async function runSavingsCancel(
  ctx: SimContext,
  event: { date: string; persona: string; periodYear: number; periodMonth: number; expectedAmount: number }
) {
  await setSimDate(ctx, event.date);
  const p = ctx.personasByCode.get(event.persona)!;
  const listRes = await apiCallInPage<{ accounts?: any[]; deposits?: any[]; member_deposits?: any[]; data?: any[] }>(
    ctx.page,
    `/api/deposits?member_id=${p.id}`
  );
  const accounts =
    listRes.data?.accounts ??
    listRes.data?.deposits ??
    listRes.data?.member_deposits ??
    listRes.data?.data ??
    (Array.isArray(listRes.data) ? listRes.data : []);
  const codes = ['WAJIB', 'BELANJA', 'LEBARAN'];
  for (const code of codes) {
    const dtId = ctx.depositTypeIdByCode.get(code)!;
    const acc = accounts.find(
      (a: any) =>
        String(a.deposit_type_id) === String(dtId) ||
        String(a.deposit_type_code || '').toUpperCase() === code
    );
    expect(acc?.id, `member_deposit_id not found for ${event.persona} ${code}`).toBeTruthy();
    const res = await apiCallInPage(ctx.page, '/api/deposits/transactions', {
      method: 'DELETE',
      body: {
        member_deposit_id: acc.id,
        for_year: event.periodYear,
        for_month: event.periodMonth,
        reason: `Cancel pembayaran ${event.persona} periode ${event.periodYear}-${event.periodMonth}`,
      },
    });
    expect(res.ok, `Cancel savings ${event.persona} ${code} failed: ${JSON.stringify(res.data)}`).toBe(true);
  }
}

export async function runLebaranDisburseAndCancel(
  ctx: SimContext,
  event: { date: string; personas: string[]; expectedPerMember: number; cancelPersonaAfter: string }
) {
  await setSimDate(ctx, event.date);
  await ctx.page.goto('/admin/penarikan-simpanan', { waitUntil: 'networkidle' });

  const tabBtn = ctx.page.getByRole('button', { name: /Pencairan Massal Simpanan Lebaran/i });
  await expect(tabBtn).toBeVisible();
  await tabBtn.click();

  const memberIds = event.personas.map((c) => ctx.personasByCode.get(c)!.id);
  const execRes = await apiCallInPage<{ cycleId?: string; cycle_id?: string; cycle?: { id: string } }>(
    ctx.page,
    '/api/deposits/lebaran-payout',
    {
      method: 'POST',
      body: {
        action: 'execute',
        cycle_name: 'Pencairan THR Lebaran Simulasi 2026',
        payout_date: event.date,
        member_ids: memberIds,
        notes: 'Pencairan massal Lebaran Maret 2026',
      },
    }
  );
  expect(execRes.ok, `Lebaran execute failed: ${JSON.stringify(execRes.data)}`).toBe(true);
  const cycleId = execRes.data?.cycleId || execRes.data?.cycle_id || execRes.data?.cycle?.id;
  expect(cycleId, 'Lebaran cycle_id missing').toBeTruthy();

  // Cancel P06 disbursement so P06 keeps full Lebaran balance
  const pCancel = ctx.personasByCode.get(event.cancelPersonaAfter)!;
  const cancelRes = await apiCallInPage(ctx.page, '/api/deposits/lebaran-payout', {
    method: 'POST',
    body: {
      action: 'cancel_pencairan',
      cycle_id: cycleId,
      member_id: pCancel.id,
      reason: 'Uji pembatalan pencairan Lebaran P06',
    },
  });
  expect(cancelRes.ok, `Lebaran cancel member failed: ${JSON.stringify(cancelRes.data)}`).toBe(true);
}

export async function runMemberFreeze(
  ctx: SimContext,
  event: { date: string; persona: string; reason: string }
) {
  await setSimDate(ctx, event.date);
  await ctx.page.goto('/admin/anggota', { waitUntil: 'networkidle' });
  const p = ctx.personasByCode.get(event.persona)!;
  const res = await apiCallInPage(ctx.page, `/api/members/${p.id}`, {
    method: 'PUT',
    body: {
      membership_status: 'SUSPENDED',
      suspension_reason: event.reason,
    },
  });
  expect(res.ok, `Freeze ${event.persona} failed: ${JSON.stringify(res.data)}`).toBe(true);
}

export async function runMemberUnfreezeAndPayArrears(
  ctx: SimContext,
  event: { date: string; persona: string; arrearsMonths: number[]; expectedArrearsTotal: number }
) {
  await setSimDate(ctx, event.date);
  await ctx.page.goto('/admin/anggota', { waitUntil: 'networkidle' });
  const p = ctx.personasByCode.get(event.persona)!;

  const unfreezeRes = await apiCallInPage(ctx.page, `/api/members/${p.id}`, {
    method: 'PUT',
    body: {
      membership_status: 'ACTIVE',
      suspension_reason: null,
    },
  });
  expect(unfreezeRes.ok, `Unfreeze ${event.persona} failed: ${JSON.stringify(unfreezeRes.data)}`).toBe(true);

  // Pay 3 months arrears (Apr, May, Jun) = Rp 900.000
  for (const m of event.arrearsMonths) {
    await runSavingsBatch(ctx, {
      date: event.date,
      periodYear: 2026,
      periodMonth: m,
      includePokok: false,
      personas: [event.persona],
    });
  }
}

export async function runPersonalLebaranRate(
  ctx: SimContext,
  event: { date: string; persona: string; effectiveYear: number; effectiveMonth: number; amount: number }
) {
  await setSimDate(ctx, event.date);
  await ctx.page.goto('/admin/anggota', { waitUntil: 'networkidle' });
  const p = ctx.personasByCode.get(event.persona)!;
  const res = await apiCallInPage(ctx.page, '/api/deposits/rates', {
    method: 'POST',
    body: {
      target: 'member_lebaran',
      member_id: p.id,
      effective_year: event.effectiveYear,
      effective_month: event.effectiveMonth,
      monthly_rate: event.amount,
      notes: 'Ubah tarif Lebaran personal P05 -> 300rb/bln mulai Jun 2026',
    },
  });
  expect(res.ok, `Personal Lebaran rate failed: ${JSON.stringify(res.data)}`).toBe(true);
}

export async function runNegativeBelanjaWithdraw(
  ctx: SimContext,
  event: { date: string; persona: string; attemptAmount: number }
) {
  await setSimDate(ctx, event.date);
  await ctx.page.goto('/admin/penarikan-simpanan', { waitUntil: 'networkidle' });
  const p = ctx.personasByCode.get(event.persona)!;
  const belanjaId = ctx.depositTypeIdByCode.get('BELANJA')!;

  const res = await apiCallInPage(ctx.page, '/api/deposits/transactions', {
    method: 'POST',
    body: {
      transaction_type: 'withdrawal',
      member_id: p.id,
      deposit_type_id: belanjaId,
      amount: event.attemptAmount,
      transaction_date: event.date,
      notes: 'Uji negatif tarik tunai Simpanan Belanja',
    },
  });
  expect(res.ok, 'Expected BELANJA cash withdrawal to be BLOCKED (4xx), but succeeded!').toBe(false);
  expect(res.status).toBeGreaterThanOrEqual(400);
}

export async function runLoanApplyAndApprove(
  ctx: SimContext,
  event: {
    date: string;
    persona: string;
    loanTypeCode: string;
    amount: number;
    tenor: number;
    purpose: string;
    refKey: string;
    costPrice?: number;
    markupAmount?: number;
    itemDescription?: string;
    settlementAmount?: number;
    refinancedRefKey?: string;
  }
) {
  await setSimDate(ctx, event.date);
  await ctx.page.goto('/admin/pengajuan-pinjaman', { waitUntil: 'networkidle' });

  const p = ctx.personasByCode.get(event.persona)!;
  const ltId = ctx.loanTypeIdByCode.get(event.loanTypeCode.toUpperCase())!;
  const isGoods = event.loanTypeCode.toUpperCase() === 'PEMBIAYAAN_BARANG';
  const refinancedLoanId = event.refinancedRefKey
    ? ctx.loanIdByRefKey.get(event.refinancedRefKey)
    : undefined;

  const createRes = await apiCallInPage<{ loan?: { id: string } }>(ctx.page, '/api/loans', {
    method: 'POST',
    body: {
      member_id: p.id,
      loan_type_id: ltId,
      loan_type_code: event.loanTypeCode.toUpperCase(),
      principal_amount: event.amount,
      amount: event.amount,
      agreed_tenor_months: event.tenor,
      tenor: event.tenor,
      planned_installment_amount: Math.round(event.amount / event.tenor),
      monthly_target: Math.round(event.amount / event.tenor),
      purpose: event.purpose,
      notes: event.purpose,
      transaction_date: event.date,
      financing_scheme: isGoods ? 'GOODS_MARKUP' : 'CASH_ZERO_INTEREST',
      cost_price: event.costPrice ?? event.amount,
      markup_amount: event.markupAmount ?? 0,
      ...(event.itemDescription ? { item_description: event.itemDescription } : {}),
      ...(refinancedLoanId ? { refinanced_loan_id: refinancedLoanId } : {}),
      ...(event.settlementAmount ? { topup_settlement_amount: event.settlementAmount } : {}),
    },
  });
  expect(createRes.ok, `POST /api/loans (${event.refKey}) failed: ${JSON.stringify(createRes.data)}`).toBe(true);
  const loanId = createRes.data?.loan?.id;
  expect(loanId).toBeTruthy();
  ctx.loanIdByRefKey.set(event.refKey, loanId!);

  // Approve via /admin/approval context
  await ctx.page.goto('/admin/approval', { waitUntil: 'networkidle' });
  const approveRes = await apiCallInPage(ctx.page, `/api/loans/${loanId}/approve`, {
    method: 'POST',
    body: {
      disbursed_date: event.date,
      transaction_date: event.date,
    },
  });
  expect(approveRes.ok, `Approve loan ${event.refKey} failed: ${JSON.stringify(approveRes.data)}`).toBe(true);
}

export async function runLoanApplyAndReject(
  ctx: SimContext,
  event: {
    date: string;
    persona: string;
    loanTypeCode: string;
    amount: number;
    tenor: number;
    purpose: string;
    rejectReason: string;
  }
) {
  await setSimDate(ctx, event.date);
  await ctx.page.goto('/admin/pengajuan-pinjaman', { waitUntil: 'networkidle' });

  const p = ctx.personasByCode.get(event.persona)!;
  const ltId = ctx.loanTypeIdByCode.get(event.loanTypeCode.toUpperCase())!;

  const createRes = await apiCallInPage<{ loan?: { id: string } }>(ctx.page, '/api/loans', {
    method: 'POST',
    body: {
      member_id: p.id,
      loan_type_id: ltId,
      loan_type_code: event.loanTypeCode.toUpperCase(),
      principal_amount: event.amount,
      amount: event.amount,
      agreed_tenor_months: event.tenor,
      tenor: event.tenor,
      planned_installment_amount: Math.round(event.amount / event.tenor),
      monthly_target: Math.round(event.amount / event.tenor),
      purpose: event.purpose,
      transaction_date: event.date,
      financing_scheme: 'CASH_ZERO_INTEREST',
    },
  });
  expect(createRes.ok, `POST /api/loans reject-case failed: ${JSON.stringify(createRes.data)}`).toBe(true);
  const loanId = createRes.data?.loan?.id!;

  await ctx.page.goto('/admin/approval', { waitUntil: 'networkidle' });
  const rejectRes = await apiCallInPage(ctx.page, `/api/loans/${loanId}/reject`, {
    method: 'POST',
    body: { reason: event.rejectReason },
  });
  expect(rejectRes.ok, `Reject loan failed: ${JSON.stringify(rejectRes.data)}`).toBe(true);
}

export async function runLoanRepay(
  ctx: SimContext,
  event: { date: string; persona: string; refKey: string; terms: number; expectedAmount: number }
) {
  await setSimDate(ctx, event.date);
  const loanId = ctx.loanIdByRefKey.get(event.refKey);
  if (!loanId) throw new Error(`Loan refKey not found: ${event.refKey}`);

  const res = await apiCallInPage(ctx.page, '/api/loans/repayments', {
    method: 'POST',
    body: {
      action: 'pay',
      loan_id: loanId,
      amount: event.expectedAmount,
      payment_date: event.date,
      effective_date: event.date,
      payment_method: 'potong_gaji',
    },
  });
  expect(res.ok, `Loan repayment (${event.refKey}, ${event.terms} terms) failed: ${JSON.stringify(res.data)}`).toBe(true);
}

export async function runLoanRepayCancel(
  ctx: SimContext,
  event: { date: string; persona: string; refKey: string; expectedAmount: number }
) {
  await setSimDate(ctx, event.date);
  const loanId = ctx.loanIdByRefKey.get(event.refKey)!;

  // Fetch loan detail to get latest payment ref
  const detailRes = await apiCallInPage<{ loan?: any }>(ctx.page, `/api/loans/${loanId}`);
  expect(detailRes.ok).toBe(true);
  const history = Array.isArray(detailRes.data?.loan?.payment_history)
    ? detailRes.data.loan.payment_history
    : [];
  const lastPay = history[history.length - 1];
  expect(lastPay?.ref, 'No payment_history ref found to cancel').toBeTruthy();

  const cancelRes = await apiCallInPage(ctx.page, '/api/loans/repayments', {
    method: 'DELETE',
    body: {
      loan_id: loanId,
      ref: lastPay.ref,
      reason: 'Uji cancel pembayaran angsuran Jul P03',
    },
  });
  expect(cancelRes.ok, `Loan repayment cancel failed: ${JSON.stringify(cancelRes.data)}`).toBe(true);
}

export async function runDanaTalanganRecord(
  ctx: SimContext,
  event: { date: string; persona: string; amount: number; dueDate: string; notes: string }
) {
  await setSimDate(ctx, event.date);
  await ctx.page.goto('/admin/gagal-debet', { waitUntil: 'networkidle' });
  const p = ctx.personasByCode.get(event.persona)!;
  const res = await apiCallInPage(ctx.page, '/api/failed-debits', {
    method: 'POST',
    body: {
      action: 'record',
      member_id: p.id,
      amount: event.amount,
      due_date: event.dueDate,
      transaction_date: event.date,
      notes: event.notes,
    },
  });
  expect(res.ok, `Dana Talangan record failed: ${JSON.stringify(res.data)}`).toBe(true);
}

export async function runDanaTalanganPay(
  ctx: SimContext,
  event: { date: string; persona: string; amount: number; method: string }
) {
  await setSimDate(ctx, event.date);
  const p = ctx.personasByCode.get(event.persona)!;
  const res = await apiCallInPage(ctx.page, '/api/failed-debits/payments', {
    method: 'POST',
    body: {
      member_id: p.id,
      amount: event.amount,
      payment_date: event.date,
      transaction_date: event.date,
      payment_method: event.method,
    },
  });
  expect(res.ok, `Dana Talangan pay failed: ${JSON.stringify(res.data)}`).toBe(true);
}

export async function runDanaTalanganCancelPay(
  ctx: SimContext,
  event: { date: string; persona: string; installmentNumber: number }
) {
  await setSimDate(ctx, event.date);
  const p = ctx.personasByCode.get(event.persona)!;
  const listRes = await apiCallInPage<{ credits?: any[] }>(
    ctx.page,
    `/api/flexible-credits?member_id=${p.id}&credit_type=DANA_TALANGAN&status=ACTIVE&realtime=1`
  );
  const credit = listRes.data?.credits?.[0];
  expect(credit?.id, 'Active DANA_TALANGAN not found for cancel').toBeTruthy();

  const cancelRes = await apiCallInPage(ctx.page, '/api/flexible-credits/installments', {
    method: 'DELETE',
    body: {
      credit_id: credit.id,
      installment_number: event.installmentNumber,
      notes: 'Uji cancel installment Dana Talangan P08',
    },
  });
  expect(cancelRes.ok, `Dana Talangan cancel pay failed: ${JSON.stringify(cancelRes.data)}`).toBe(true);
}

export async function runBayarSendiriAdd(
  ctx: SimContext,
  event: { date: string; persona: string; amount: number; dueDate: string; notes: string }
) {
  await setSimDate(ctx, event.date);
  const p = ctx.personasByCode.get(event.persona)!;
  const res = await apiCallInPage(ctx.page, '/api/flexible-credits', {
    method: 'POST',
    body: {
      member_id: p.id,
      credit_type: 'BAYAR_SENDIRI',
      amount: event.amount,
      due_date: event.dueDate,
      transaction_date: event.date,
      notes: event.notes,
    },
  });
  expect(res.ok, `Bayar Sendiri add failed: ${JSON.stringify(res.data)}`).toBe(true);
}

export async function runBayarSendiriPay(
  ctx: SimContext,
  event: { date: string; persona: string; amount: number; method: string }
) {
  await setSimDate(ctx, event.date);
  const p = ctx.personasByCode.get(event.persona)!;
  const listRes = await apiCallInPage<{ credits?: any[] }>(
    ctx.page,
    `/api/flexible-credits?member_id=${p.id}&credit_type=BAYAR_SENDIRI&status=ACTIVE&realtime=1`
  );
  const credit = listRes.data?.credits?.[0];
  expect(credit?.id, 'Active BAYAR_SENDIRI not found').toBeTruthy();

  const res = await apiCallInPage(ctx.page, `/api/flexible-credits/${credit.id}/installments`, {
    method: 'POST',
    body: {
      amount: event.amount,
      payment_date: event.date,
      transaction_date: event.date,
      payment_method: event.method,
    },
  });
  expect(res.ok, `Bayar Sendiri pay failed: ${JSON.stringify(res.data)}`).toBe(true);
}

export async function runPosCheckout(
  ctx: SimContext,
  event: {
    type: 'POS_CASH' | 'POS_BELANJA' | 'POS_BON_TOKO';
    date: string;
    persona: string;
    items: Array<{ sku: string; qty: number; sellPrice: number }>;
    totalAmount: number;
    dueDate?: string;
    overdueOverride?: boolean;
    overdueReason?: string;
  }
) {
  await setSimDate(ctx, event.date);
  await ctx.page.goto('/admin/kasir', { waitUntil: 'networkidle' });

  const p = ctx.personasByCode.get(event.persona)!;
  const items = event.items.map((it) => {
    const productId = ctx.productIdBySku.get(it.sku.toUpperCase());
    if (!productId) throw new Error(`Product SKU not found: ${it.sku}`);
    return {
      product_id: productId,
      product_name: it.sku,
      qty: it.qty,
      unit_price: it.sellPrice,
      subtotal: it.qty * it.sellPrice,
    };
  });

  const payload: Record<string, unknown> = {
    member_id: p.id,
    subtotal: event.totalAmount,
    discount: 0,
    total_amount: event.totalAmount,
    paid_cash: event.type === 'POS_CASH' ? event.totalAmount : 0,
    paid_deposit: event.type === 'POS_BELANJA' ? event.totalAmount : 0,
    paid_credit: event.type === 'POS_BON_TOKO' ? event.totalAmount : 0,
    payment_scheme:
      event.type === 'POS_CASH'
        ? 'cash'
        : event.type === 'POS_BELANJA'
          ? 'deposit'
          : 'credit',
    transaction_date: event.date,
    items,
  };

  if (event.type === 'POS_BON_TOKO') {
    payload.due_date = event.dueDate;
    if (event.overdueOverride) {
      payload.overdue_override = {
        approved: true,
        reason: event.overdueReason || 'Disetujui Admin',
      };
    }
  }

  const res = await apiCallInPage(ctx.page, '/api/pos/checkout', {
    method: 'POST',
    body: payload,
  });
  expect(res.ok, `POS ${event.type} (${event.persona} ${event.date}) failed: ${JSON.stringify(res.data)}`).toBe(true);
}

export async function runBonTokoPay(
  ctx: SimContext,
  event: { date: string; persona: string; amount: number; method: string }
) {
  await setSimDate(ctx, event.date);
  await ctx.page.goto('/admin/buku-besar-bon-toko', { waitUntil: 'networkidle' });
  const p = ctx.personasByCode.get(event.persona)!;
  const listRes = await apiCallInPage<{ credits?: any[] }>(
    ctx.page,
    `/api/flexible-credits?member_id=${p.id}&credit_type=BON_TOKO&status=ACTIVE&realtime=1`
  );
  const credit = listRes.data?.credits?.[0];
  expect(credit?.id, 'Active BON_TOKO not found for payment').toBeTruthy();

  const res = await apiCallInPage(ctx.page, `/api/flexible-credits/${credit.id}/installments`, {
    method: 'POST',
    body: {
      amount: event.amount,
      payment_date: event.date,
      transaction_date: event.date,
      payment_method: event.method,
    },
  });
  expect(res.ok, `Bon Toko pay failed: ${JSON.stringify(res.data)}`).toBe(true);
}

export async function runMemberResignClearance(
  ctx: SimContext,
  event: { date: string; persona: string; expectedSurplus: number }
) {
  await setSimDate(ctx, event.date);
  await ctx.page.goto('/admin/kliring', { waitUntil: 'networkidle' });
  const p = ctx.personasByCode.get(event.persona)!;

  const previewRes = await apiCallInPage<{ total_savings?: number; net_settlement?: number }>(
    ctx.page,
    `/api/settlements/preview?member_id=${p.id}&settlement_date=${event.date}`
  );
  expect(previewRes.ok, `Kliring preview failed: ${JSON.stringify(previewRes.data)}`).toBe(true);

  const processRes = await apiCallInPage(ctx.page, '/api/settlements/process', {
    method: 'POST',
    body: {
      member_id: p.id,
      settlement_date: event.date,
      reason: 'Pengunduran diri sukarela (Simulasi 2026)',
      payment_method: 'tunai',
    },
  });
  expect(processRes.ok, `Kliring process failed: ${JSON.stringify(processRes.data)}`).toBe(true);
}

export async function runMonthlyClosingAndVerify(
  ctx: SimContext,
  monthTarget: {
    month: number;
    period: string;
    endingCash: number;
    endingSavings: number;
    totalAktiva: number;
    totalPassiva: number;
    ytdShuAccrual: number;
  }
) {
  const mm = String(monthTarget.month).padStart(2, '0');
  const lastDay = new Date(2026, monthTarget.month, 0).getDate();
  await setSimDate(ctx, `2026-${mm}-${String(lastDay).padStart(2, '0')}`);

  await ctx.page.goto(`/admin/tutup-bulan?year=2026&month=${monthTarget.month}`, {
    waitUntil: 'networkidle',
  });

  const panel = ctx.page.getByTestId('monthly-balance-sheet-panel');
  await expect(panel).toBeVisible({ timeout: 25_000 });

  const actualAssets = parseRupiahText(await ctx.page.getByTestId('monthly-balance-total-assets').textContent());
  const actualSavings = parseRupiahText(await ctx.page.getByTestId('monthly-balance-total-savings').textContent());
  const actualYtdShu = parseRupiahText(await ctx.page.getByTestId('monthly-balance-ytd-shu').textContent());
  const actualPassiva = parseRupiahText(await ctx.page.getByTestId('monthly-balance-total-passiva').textContent());
  const statusBadge = (await ctx.page.getByTestId('monthly-balance-status-badge').textContent())?.trim() || '';

  // Finalize Monthly Closing via UI button
  const finalizeBtn = ctx.page.getByRole('button', { name: /Sahkan & Simpan Rekap Bulan Ini/i });
  if (await finalizeBtn.isVisible()) {
    await Promise.all([
      ctx.page.waitForResponse((r) => r.url().includes('/api/monthly-closing/save') && r.status() === 200),
      finalizeBtn.click(),
    ]);
    await ctx.page.waitForTimeout(400);
  }

  fs.mkdirSync(ctx.screenshotsDir, { recursive: true });
  const screenshotPath = path.join(ctx.screenshotsDir, `tutup-bulan-2026-${mm}.png`);
  await ctx.page.screenshot({ path: screenshotPath, fullPage: true });

  const variance = actualAssets - actualPassiva;
  return {
    period: monthTarget.period,
    expectedAktiva: monthTarget.totalAktiva,
    actualAssets,
    expectedPassiva: monthTarget.totalPassiva,
    actualPassiva,
    expectedSavings: monthTarget.endingSavings,
    actualSavings,
    expectedYtdShu: monthTarget.ytdShuAccrual,
    actualYtdShu,
    variance,
    statusBadge,
    screenshotPath,
  };
}

export async function runAuditOrphanAndVerify(ctx: SimContext) {
  await ctx.page.goto('/admin/audit-orphan', { waitUntil: 'networkidle' });
  const runBtn = ctx.page.getByTestId('run-consistency-check-btn');
  await expect(runBtn).toBeVisible();
  await Promise.all([
    ctx.page.waitForResponse((r) => r.url().includes('/api/audit-orphan/scan') && r.status() === 200),
    runBtn.click(),
  ]);

  await ctx.page.waitForTimeout(500);
  const categories = [
    'engine1_loans',
    'engine2_deposits',
    'engine3_flexible_credits',
    'cash_flow_integrity',
  ];
  const counts: Record<string, number> = {};
  for (const cat of categories) {
    const el = ctx.page.getByTestId(`summary-count-${cat}`);
    counts[cat] = parseRupiahText(await el.textContent());
  }

  const screenshotPath = path.join(ctx.screenshotsDir, 'audit-orphan-2026.png');
  await ctx.page.screenshot({ path: screenshotPath, fullPage: true });
  return { counts, screenshotPath };
}

export async function runLaporanKeuanganAndVerify(ctx: SimContext) {
  // Verify on 1-month December filter to prove Balance Sheet uses YTD SHU (Rp 1.000.000),
  // includes DANA_TALANGAN (Rp 300.000), and keeps Modal Awal & Cadangan = Rp 0.
  await ctx.page.goto('/admin/laporan-keuangan?startDate=2026-12-01&endDate=2026-12-31', {
    waitUntil: 'networkidle',
  });
  await ctx.page.waitForTimeout(800);
  const screenshotPath = path.join(ctx.screenshotsDir, 'laporan-keuangan-2026.png');
  await ctx.page.screenshot({ path: screenshotPath, fullPage: true });

  const totalAssets = parseRupiahText(await ctx.page.getByTestId('balance-total-current-assets').textContent());
  const totalPassiva = parseRupiahText(await ctx.page.getByTestId('balance-total-passiva').textContent());
  const totalSavings = parseRupiahText(await ctx.page.getByTestId('balance-total-member-savings').textContent());
  const initialCapital = parseRupiahText(await ctx.page.getByTestId('balance-initial-capital-reserves').textContent());
  const shuYtd = parseRupiahText(await ctx.page.getByTestId('balance-current-period-shu').textContent());
  const talanganEl = ctx.page.getByTestId('balance-total-failed-debit-receivable');
  const totalTalangan = (await talanganEl.count()) > 0 ? parseRupiahText(await talanganEl.textContent()) : 0;
  const bodyText = (await ctx.page.locator('body').textContent()) || '';

  return {
    screenshotPath,
    hasCash35000: bodyText.includes('35.000.000'),
    totalAssets,
    totalPassiva,
    totalSavings,
    totalTalangan,
    shuYtd,
    initialCapital,
    hasTotal38100: totalAssets === 38100000 && totalPassiva === 38100000,
    hasModalAwalZero: initialCapital === 0,
  };
}

export async function runTutupBukuAndVerify(ctx: SimContext) {
  await ctx.page.goto('/admin/tutup-buku?year=2026', { waitUntil: 'networkidle' });
  await ctx.page.waitForTimeout(800);

  // Verify toggle between ACCRUAL and REALIZED_CASH
  const realizedRadio = ctx.page.locator('input[type="radio"][value="REALIZED_CASH"]');
  const accrualRadio = ctx.page.locator('input[type="radio"][value="ACCRUAL"]');
  const hasToggle = (await realizedRadio.count()) > 0 && (await accrualRadio.count()) > 0;
  if (hasToggle) {
    await realizedRadio.check();
    await ctx.page.waitForTimeout(400);
    await accrualRadio.check();
    await ctx.page.waitForTimeout(400);
  }

  const hasExMemberPill = (await ctx.page.getByTestId('ex-member-summary-pill').count()) > 0;
  const hasBonOffsetToggle = (await ctx.page.getByTestId('offset-bon-from-shu-toggle').count()) > 0;

  const screenshotPath = path.join(ctx.screenshotsDir, 'tutup-buku-2026.png');
  await ctx.page.screenshot({ path: screenshotPath, fullPage: true });
  return { hasToggle, hasExMemberPill, hasBonOffsetToggle, screenshotPath };
}
