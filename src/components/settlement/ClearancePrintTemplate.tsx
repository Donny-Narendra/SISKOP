import { forwardRef } from 'react';
import { Anggota } from '../../services/koperasiService';
import { DEFAULT_KOPERASI_PROFILE, type KoperasiProfile } from '../../services/settingsService';
import { SettlementSummary } from '../../services/settlementService';
import { formatCurrency } from '../../utils/formatCurrency';
import {
  formatDepositUsageBadge,
  formatFlexibleCreditLabel,
} from './ClearanceActionModal';

interface ClearancePrintTemplateProps {
  member: Anggota | null;
  summary: SettlementSummary | null;
  profile?: Partial<KoperasiProfile> | null;
}

export const ClearancePrintTemplate = forwardRef<HTMLDivElement, ClearancePrintTemplateProps>(
  ({ member, summary, profile }, ref) => {
    if (!member || !summary) return null;

    const namaKoperasi =
      profile?.nama_koperasi || DEFAULT_KOPERASI_PROFILE.nama_koperasi;
    const alamatKoperasi =
      profile?.alamat || DEFAULT_KOPERASI_PROFILE.alamat;
    const teleponKoperasi =
      profile?.telepon || DEFAULT_KOPERASI_PROFILE.telepon;

    const printDate = new Date().toLocaleDateString('id-ID', {
      weekday: 'long',
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    });

    const isDeficit = summary.net_settlement < 0;
    const isImpas = summary.net_settlement === 0;
    const shu = summary.shu_preview;
    const waterfall = summary.waterfall_preview;

    return (
      <div
        ref={ref}
        id="printable-settlement"
        className="p-2 bg-white text-black print:w-full print:text-black print:p-0"
      >
        <style
          dangerouslySetInnerHTML={{
            __html: `
          @media print {
            @page {
              size: 215mm 330mm;
              margin: 8mm 12mm 8mm 12mm;
            }
            body {
              background: #fff !important;
              color: #000 !important;
              -webkit-print-color-adjust: exact;
              print-color-adjust: exact;
            }
            body > * {
              visibility: hidden;
            }
            aside, header, nav, .print\\:hidden {
              display: none !important;
            }
            main {
              padding: 0 !important;
              margin: 0 !important;
              max-width: none !important;
            }
            #printable-settlement, #printable-settlement * {
              visibility: visible !important;
            }
            #printable-settlement {
              display: block !important;
              position: absolute !important;
              left: 0 !important;
              top: 0 !important;
              width: 100% !important;
              margin: 0 !important;
              padding: 0 !important;
              background: #fff !important;
            }
          }
        `,
          }}
        />

        {/* Header Kop Koperasi */}
        <div className="text-center mb-3 border-b-2 border-black pb-2">
          <h1 className="text-lg font-bold uppercase tracking-wider">{namaKoperasi}</h1>
          <p className="text-[11px]">
            {alamatKoperasi}
            {teleponKoperasi ? ` | Telp: ${teleponKoperasi}` : ''}
          </p>
          <h2 className="text-sm font-bold mt-1.5 underline">
            LEMBAR KLIRING HAK &amp; KEWAJIBAN ANGGOTA KELUAR (3 MESIN)
          </h2>
        </div>

        {/* Identitas Anggota */}
        <div className="mb-2.5 text-xs">
          <p>
            Dicetak pada {printDate} (Posisi per {summary.as_of_date || '-'}), menerangkan rincian
            hak dan kewajiban anggota:
          </p>
          <table className="mt-1">
            <tbody>
              <tr>
                <td className="w-32 font-semibold py-0.5">Nama</td>
                <td className="py-0.5">: {member.nama}</td>
              </tr>
              <tr>
                <td className="w-32 font-semibold py-0.5">NRP / Satker</td>
                <td className="py-0.5">
                  : {member.nrp} {member.satker ? `/ ${member.satker}` : ''}
                </td>
              </tr>
              <tr>
                <td className="w-32 font-semibold py-0.5">Status Proses</td>
                <td className="py-0.5">: Pengajuan Kliring Pengunduran Diri (3 Mesin)</td>
              </tr>
            </tbody>
          </table>
        </div>

        {/* Tabel A: Hak Simpanan (Mesin 2) */}
        <div className="mb-2.5">
          <h3 className="font-bold border-b border-gray-400 mb-1 text-xs">
            A. HAK SIMPANAN ANGGOTA (MESIN 2)
          </h3>
          <table className="w-full text-[11px] mb-1 border-collapse border border-gray-300">
            <thead>
              <tr className="bg-gray-100">
                <th className="border border-gray-300 py-1 px-2 text-left">Jenis Simpanan</th>
                <th className="border border-gray-300 py-1 px-2 text-left">Keterangan Hak Keluar</th>
                <th className="border border-gray-300 py-1 px-2 text-right">Saldo Hak</th>
              </tr>
            </thead>
            <tbody>
              {summary.deposit_details.length === 0 ? (
                <tr>
                  <td
                    colSpan={3}
                    className="border border-gray-300 py-1.5 px-2 text-center italic text-gray-500"
                  >
                    Tidak ada rekening simpanan aktif.
                  </td>
                </tr>
              ) : (
                summary.deposit_details.map((d, idx) => (
                  <tr key={d.id || d.deposit_type_id || idx}>
                    <td className="border border-gray-300 py-1 px-2 font-medium">
                      {d.deposit_code ? `[${d.deposit_code}] ` : ''}
                      {d.deposit_name}
                    </td>
                    <td className="border border-gray-300 py-1 px-2">
                      {formatDepositUsageBadge(d.usage_mode, d.can_be_withdrawn)}
                    </td>
                    <td className="border border-gray-300 py-1 px-2 text-right">
                      {formatCurrency(d.total_amount)}
                    </td>
                  </tr>
                ))
              )}
              <tr className="font-bold bg-gray-50">
                <td colSpan={2} className="border border-gray-300 py-1 px-2 text-right">
                  Total Hak Simpanan
                </td>
                <td className="border border-gray-300 py-1 px-2 text-right">
                  {formatCurrency(summary.total_savings)}
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        {/* Tabel B1: Kewajiban Pinjaman Berjadwal (Mesin 1) */}
        <div className="mb-2.5">
          <h3 className="font-bold border-b border-gray-400 mb-1 text-xs">
            B. KEWAJIBAN PINJAMAN BERJADWAL (MESIN 1)
          </h3>
          <table className="w-full text-[11px] mb-1 border-collapse border border-gray-300">
            <thead>
              <tr className="bg-gray-100">
                <th className="border border-gray-300 py-1 px-2 text-left">No. / Peruntukan</th>
                <th className="border border-gray-300 py-1 px-2 text-right">Plafon</th>
                <th className="border border-gray-300 py-1 px-2 text-right">Sudah Dibayar</th>
                <th className="border border-gray-300 py-1 px-2 text-right">Sisa Pokok</th>
              </tr>
            </thead>
            <tbody>
              {summary.loan_details.length === 0 ? (
                <tr>
                  <td
                    colSpan={4}
                    className="border border-gray-300 py-1.5 px-2 text-center italic text-gray-500"
                  >
                    Tidak ada kewajiban pinjaman berjadwal aktif.
                  </td>
                </tr>
              ) : (
                summary.loan_details.map((l, idx) => (
                  <tr key={l.loan_id || idx}>
                    <td className="border border-gray-300 py-1 px-2">
                      {l.loan_number || '-'} / {l.loan_type_name || l.purpose}
                    </td>
                    <td className="border border-gray-300 py-1 px-2 text-right">
                      {formatCurrency(Math.max(0, Math.abs(l.principal_amount)))}
                    </td>
                    <td className="border border-gray-300 py-1 px-2 text-right">
                      {formatCurrency(Math.max(0, Math.abs(l.total_paid)))}
                    </td>
                    <td className="border border-gray-300 py-1 px-2 text-right">
                      {formatCurrency(Math.max(0, Math.abs(l.remaining_balance)))}
                    </td>
                  </tr>
                ))
              )}
              <tr className="font-bold bg-gray-50">
                <td colSpan={3} className="border border-gray-300 py-1 px-2 text-right">
                  Subtotal Pinjaman Berjadwal
                </td>
                <td className="border border-gray-300 py-1 px-2 text-right">
                  {formatCurrency(summary.total_loans)}
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        {/* Tabel B2: Kewajiban Piutang Bergulir (Mesin 3) */}
        <div className="mb-2.5">
          <h3 className="font-bold border-b border-gray-400 mb-1 text-xs">
            C. KEWAJIBAN PIUTANG BERGULIR (MESIN 3)
          </h3>
          <table className="w-full text-[11px] mb-1 border-collapse border border-gray-300">
            <thead>
              <tr className="bg-gray-100">
                <th className="border border-gray-300 py-1 px-2 text-left">Jenis Piutang</th>
                <th className="border border-gray-300 py-1 px-2 text-center">Jatuh Tempo</th>
                <th className="border border-gray-300 py-1 px-2 text-right">Akumulasi Pokok</th>
                <th className="border border-gray-300 py-1 px-2 text-right">Sudah Dibayar</th>
                <th className="border border-gray-300 py-1 px-2 text-right">Sisa Kewajiban</th>
              </tr>
            </thead>
            <tbody>
              {summary.flexible_credit_details.length === 0 ? (
                <tr>
                  <td
                    colSpan={5}
                    className="border border-gray-300 py-1.5 px-2 text-center italic text-gray-500"
                  >
                    Tidak ada kewajiban piutang bergulir aktif.
                  </td>
                </tr>
              ) : (
                summary.flexible_credit_details.map((fc, idx) => (
                  <tr key={fc.credit_id || idx}>
                    <td className="border border-gray-300 py-1 px-2 font-medium">
                      {formatFlexibleCreditLabel(fc.credit_type)}
                    </td>
                    <td className="border border-gray-300 py-1 px-2 text-center">
                      {fc.due_date || '-'}
                      {fc.is_overdue ? ' (Lewat Tempo)' : ''}
                    </td>
                    <td className="border border-gray-300 py-1 px-2 text-right">
                      {formatCurrency(fc.total_principal_accumulated)}
                    </td>
                    <td className="border border-gray-300 py-1 px-2 text-right">
                      {formatCurrency(fc.total_paid)}
                    </td>
                    <td className="border border-gray-300 py-1 px-2 text-right">
                      {formatCurrency(fc.remaining_balance)}
                    </td>
                  </tr>
                ))
              )}
              <tr className="font-bold bg-gray-50">
                <td colSpan={4} className="border border-gray-300 py-1 px-2 text-right">
                  Subtotal Piutang Bergulir
                </td>
                <td className="border border-gray-300 py-1 px-2 text-right">
                  {formatCurrency(summary.total_flexible_credits)}
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        {/* Blok D: Net Settlement & Waterfall */}
        <div className="mb-2.5">
          <h3 className="font-bold border-b border-gray-400 mb-1 text-xs">
            D. PERHITUNGAN BERSIH 3 MESIN (NET SETTLEMENT)
          </h3>
          <div className="p-2 border border-black text-xs space-y-1 bg-gray-50">
            <div className="flex justify-between">
              <span>Total Hak Simpanan (Mesin 2):</span>
              <span className="font-semibold">{formatCurrency(summary.total_savings)}</span>
            </div>
            <div className="flex justify-between">
              <span>Total Kewajiban (Mesin 1 + Mesin 3):</span>
              <span className="font-semibold">{formatCurrency(summary.total_kewajiban)}</span>
            </div>
            <div className="flex justify-between border-t border-gray-400 pt-1 font-bold text-sm">
              <span>
                {isDeficit
                  ? 'Kekurangan Kewajiban Anggota (Defisit):'
                  : isImpas
                  ? 'Selisih Bersih (Impas):'
                  : 'Hak Bersih Anggota (Surplus):'}
              </span>
              <span className={isDeficit ? 'text-red-700' : 'text-blue-900'}>
                {formatCurrency(summary.net_settlement)}
              </span>
            </div>
          </div>

          {isDeficit && waterfall && waterfall.allocations.length > 0 && (
            <div className="mt-1.5">
              <p className="text-[11px] font-semibold mb-0.5">
                Simulasi Alokasi Waterfall (jika memilih Sisa Kliring / RESIGNED_DEBT):
              </p>
              <table className="w-full text-[10px] border-collapse border border-gray-300">
                <thead>
                  <tr className="bg-gray-100">
                    <th className="border border-gray-300 py-0.5 px-1.5 text-left">Pos Kewajiban</th>
                    <th className="border border-gray-300 py-0.5 px-1.5 text-right">Sisa Awal</th>
                    <th className="border border-gray-300 py-0.5 px-1.5 text-right">Dipotong Simpanan</th>
                    <th className="border border-gray-300 py-0.5 px-1.5 text-right">Sisa Kliring</th>
                  </tr>
                </thead>
                <tbody>
                  {waterfall.allocations.map((a, idx) => (
                    <tr key={a.item_id || idx}>
                      <td className="border border-gray-300 py-0.5 px-1.5">
                        {a.credit_type ? formatFlexibleCreditLabel(a.credit_type) : a.label}
                      </td>
                      <td className="border border-gray-300 py-0.5 px-1.5 text-right">
                        {formatCurrency(a.original_remaining)}
                      </td>
                      <td className="border border-gray-300 py-0.5 px-1.5 text-right">
                        {formatCurrency(a.allocated_offset)}
                      </td>
                      <td className="border border-gray-300 py-0.5 px-1.5 text-right font-semibold">
                        {formatCurrency(a.residual_uncovered)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Blok E: Frozen SHU Tahun Berjalan */}
        {shu && (
          <div className="mb-3">
            <h3 className="font-bold border-b border-gray-400 mb-1 text-xs">
              E. HAK SHU TAHUN BERJALAN YANG DIBEKUKAN (MENUNGGU RAT {shu.shu_eligible_year})
            </h3>
            <div className="p-2 border border-gray-300 text-[11px] bg-gray-50 space-y-0.5">
              <p>
                Status SHU: <strong>{shu.shu_status}</strong> | Tahun Buku:{' '}
                <strong>{shu.shu_eligible_year}</strong>
              </p>
              <p>
                Basis Modal Simpanan: Total {formatCurrency(shu.basis_savings.total)} (Pokok:{' '}
                {formatCurrency(shu.basis_savings.pokok)}, Wajib:{' '}
                {formatCurrency(shu.basis_savings.wajib)}, Belanja:{' '}
                {formatCurrency(shu.basis_savings.belanja)}, Lebaran:{' '}
                {formatCurrency(shu.basis_savings.lebaran)})
              </p>
              <p>
                Basis Kontribusi Usaha YTD: Belanja POS{' '}
                {formatCurrency(shu.basis_usaha.ytd_shopping)}, Jasa/Margin Pinjaman{' '}
                {formatCurrency(shu.basis_usaha.ytd_loan_margin)}
              </p>
            </div>
          </div>
        )}

        {/* Blok Tanda Tangan */}
        <div className="mt-4 print:mt-4 text-xs break-inside-avoid print:break-inside-avoid">
          <div className="grid grid-cols-3 gap-4 text-center">
            <div>
              <p className="mb-10 print:mb-10">Pemohon (Anggota),</p>
              <p className="font-bold underline">{member.nama}</p>
              <p>NRP: {member.nrp}</p>
            </div>
            <div>
              <p className="mb-10 print:mb-10">Petugas Simpan Pinjam,</p>
              <p className="font-bold underline">_______________________</p>
            </div>
            <div>
              <p className="mb-10 print:mb-10">Mengetahui, Ketua Koperasi</p>
              <p className="font-bold underline">_______________________</p>
            </div>
          </div>
        </div>
      </div>
    );
  }
);
ClearancePrintTemplate.displayName = 'ClearancePrintTemplate';
