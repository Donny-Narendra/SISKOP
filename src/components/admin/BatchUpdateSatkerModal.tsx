import React, { useMemo, useRef, useState } from 'react';
import ExcelJS from 'exceljs';
import * as XLSX from 'xlsx';
import {
  X,
  Download,
  Upload,
  MapPin,
  FileSpreadsheet,
  CheckCircle2,
  AlertTriangle,
  AlertCircle,
  Loader2,
  Search,
  Users,
  CheckSquare,
} from 'lucide-react';
import {
  Anggota,
  batchUpdateMemberSatker,
  normalizeSatker,
} from '../../services/koperasiService';
import { useFeedback } from '../../context/FeedbackContext';

export interface BatchUpdateSatkerModalProps {
  isOpen: boolean;
  onClose: () => void;
  members: Anggota[];
  onSuccess: () => Promise<void> | void;
}

type ModalTab = 'excel' | 'quick';
type PreviewStatus = 'WILL_UPDATE' | 'UNCHANGED' | 'NOT_FOUND';
type PreviewFilter = 'ALL' | 'WILL_UPDATE' | 'NOT_FOUND';

interface RawParsedSatkerRow {
  rowNumber: number;
  nrp: string;
  noReferensi: string;
  excelNama: string;
  rawSatkerInput: string;
}

interface EvaluatedPreviewRow {
  rowNumber: number;
  nrp: string;
  noReferensi: string;
  memberId?: string;
  nama: string;
  oldSatker: string | null;
  newSatker: string | null;
  status: PreviewStatus;
}

const DEFAULT_SATKER_SUGGESTIONS = ['NGAWI', 'PITU', 'GENENG'];
const QUICK_ASSIGN_INITIAL_LIMIT = 200;
const EXCEL_PREVIEW_ROW_LIMIT = 200;

function normalizeHeaderKey(rawKey: unknown): string {
  return String(rawKey ?? '')
    .trim()
    .toLowerCase()
    .replace(/[\s.-]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

function getColumnValueByAliases(
  normalizedRow: Record<string, unknown>,
  aliases: string[]
): string {
  for (const alias of aliases) {
    if (alias in normalizedRow) {
      const val = normalizedRow[alias];
      if (val !== null && val !== undefined) {
        return String(val).trim();
      }
    }
  }
  return '';
}

function formatDateStamp(): string {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export default function BatchUpdateSatkerModal({
  isOpen,
  onClose,
  members,
  onSuccess,
}: BatchUpdateSatkerModalProps) {
  const { showToast } = useFeedback();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [activeTab, setActiveTab] = useState<ModalTab>('excel');

  // Tab 1: Excel Upload state
  const [isDownloadingTemplate, setIsDownloadingTemplate] = useState(false);
  const [isParsingExcel, setIsParsingExcel] = useState(false);
  const [uploadedFileName, setUploadedFileName] = useState('');
  const [excelParseError, setExcelParseError] = useState<string | null>(null);
  const [rawExcelRows, setRawExcelRows] = useState<RawParsedSatkerRow[]>([]);
  const [allowClearWithDash, setAllowClearWithDash] = useState(false);
  const [previewFilter, setPreviewFilter] = useState<PreviewFilter>('ALL');

  // Tab 2: Quick Bulk Assign state
  const [quickSearch, setQuickSearch] = useState('');
  const [onlyEmptySatker, setOnlyEmptySatker] = useState(true);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [targetSatker, setTargetSatker] = useState('');
  const [showAllQuickRows, setShowAllQuickRows] = useState(false);

  // Shared save state
  const [isSaving, setIsSaving] = useState(false);
  const [saveProgress, setSaveProgress] = useState<{ processed: number; total: number } | null>(
    null
  );

  const satkerOptions = useMemo(() => {
    const unique = new Set<string>(DEFAULT_SATKER_SUGGESTIONS);
    for (const member of members) {
      const normalized = normalizeSatker(member.satker);
      if (normalized) {
        unique.add(normalized);
      }
    }
    return Array.from(unique).sort((a, b) => a.localeCompare(b, 'id'));
  }, [members]);

  const quickChips = useMemo(() => {
    const others = satkerOptions.filter((s) => !DEFAULT_SATKER_SUGGESTIONS.includes(s)).slice(0, 5);
    return [...DEFAULT_SATKER_SUGGESTIONS, ...others];
  }, [satkerOptions]);

  const memberLookup = useMemo(() => {
    const byNrp = new Map<string, Anggota>();
    const byRef = new Map<string, Anggota>();
    for (const member of members) {
      const nrpKey = String(member.nrp || '').trim().toUpperCase();
      if (nrpKey) byNrp.set(nrpKey, member);
      const refKey = String(member.nomor_referensi || '').trim().toUpperCase();
      if (refKey) byRef.set(refKey, member);
    }
    return { byNrp, byRef };
  }, [members]);

  const previewRows = useMemo<EvaluatedPreviewRow[]>(() => {
    return rawExcelRows.map((raw) => {
      const nrpKey = raw.nrp.trim().toUpperCase();
      const refKey = raw.noReferensi.trim().toUpperCase();
      const matched = (nrpKey ? memberLookup.byNrp.get(nrpKey) : undefined) ??
        (refKey ? memberLookup.byRef.get(refKey) : undefined);

      if (!matched) {
        return {
          rowNumber: raw.rowNumber,
          nrp: raw.nrp || raw.noReferensi || '-',
          noReferensi: raw.noReferensi,
          nama: raw.excelNama || '-',
          oldSatker: null,
          newSatker: normalizeSatker(raw.rawSatkerInput),
          status: 'NOT_FOUND',
        };
      }

      const currentSatker = normalizeSatker(matched.satker);
      const trimmedInput = raw.rawSatkerInput.trim();

      if (!trimmedInput) {
        return {
          rowNumber: raw.rowNumber,
          nrp: matched.nrp || raw.nrp || '-',
          noReferensi: matched.nomor_referensi || raw.noReferensi,
          memberId: matched.id,
          nama: matched.nama,
          oldSatker: currentSatker,
          newSatker: currentSatker,
          status: 'UNCHANGED',
        };
      }

      if (trimmedInput === '-') {
        if (!allowClearWithDash) {
          return {
            rowNumber: raw.rowNumber,
            nrp: matched.nrp || raw.nrp || '-',
            noReferensi: matched.nomor_referensi || raw.noReferensi,
            memberId: matched.id,
            nama: matched.nama,
            oldSatker: currentSatker,
            newSatker: currentSatker,
            status: 'UNCHANGED',
          };
        }
        return {
          rowNumber: raw.rowNumber,
          nrp: matched.nrp || raw.nrp || '-',
          noReferensi: matched.nomor_referensi || raw.noReferensi,
          memberId: matched.id,
          nama: matched.nama,
          oldSatker: currentSatker,
          newSatker: null,
          status: currentSatker !== null ? 'WILL_UPDATE' : 'UNCHANGED',
        };
      }

      const nextSatker = normalizeSatker(trimmedInput);
      const isChanged = nextSatker !== currentSatker;

      return {
        rowNumber: raw.rowNumber,
        nrp: matched.nrp || raw.nrp || '-',
        noReferensi: matched.nomor_referensi || raw.noReferensi,
        memberId: matched.id,
        nama: matched.nama,
        oldSatker: currentSatker,
        newSatker: nextSatker,
        status: isChanged ? 'WILL_UPDATE' : 'UNCHANGED',
      };
    });
  }, [rawExcelRows, memberLookup, allowClearWithDash]);

  const previewSummary = useMemo(() => {
    let willUpdate = 0;
    let unchanged = 0;
    let notFound = 0;
    for (const row of previewRows) {
      if (row.status === 'WILL_UPDATE') willUpdate += 1;
      else if (row.status === 'NOT_FOUND') notFound += 1;
      else unchanged += 1;
    }
    return { willUpdate, unchanged, notFound };
  }, [previewRows]);

  const filteredPreviewRows = useMemo(() => {
    if (previewFilter === 'ALL') return previewRows;
    return previewRows.filter((row) => row.status === previewFilter);
  }, [previewRows, previewFilter]);

  const willUpdateRows = useMemo(
    () => previewRows.filter((row) => row.status === 'WILL_UPDATE' && row.memberId),
    [previewRows]
  );

  const filteredQuickMembers = useMemo(() => {
    const query = quickSearch.trim().toLowerCase();
    return members.filter((member) => {
      if (onlyEmptySatker && normalizeSatker(member.satker) !== null) {
        return false;
      }
      if (!query) return true;
      return (
        member.nama.toLowerCase().includes(query) ||
        (member.nrp && member.nrp.toLowerCase().includes(query)) ||
        (member.nomor_referensi && member.nomor_referensi.toLowerCase().includes(query)) ||
        (member.satker && member.satker.toLowerCase().includes(query))
      );
    });
  }, [members, onlyEmptySatker, quickSearch]);

  const visibleQuickMembers = useMemo(() => {
    if (showAllQuickRows) return filteredQuickMembers;
    return filteredQuickMembers.slice(0, QUICK_ASSIGN_INITIAL_LIMIT);
  }, [filteredQuickMembers, showAllQuickRows]);

  const allFilteredSelected = useMemo(() => {
    if (filteredQuickMembers.length === 0) return false;
    return filteredQuickMembers.every((member) => selectedIds.has(member.id));
  }, [filteredQuickMembers, selectedIds]);

  const emptySatkerTotal = useMemo(
    () => members.filter((m) => normalizeSatker(m.satker) === null).length,
    [members]
  );

  if (!isOpen) return null;

  const resetExcelState = () => {
    setUploadedFileName('');
    setExcelParseError(null);
    setRawExcelRows([]);
    setPreviewFilter('ALL');
    setSaveProgress(null);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  const handleClose = () => {
    if (isSaving) return;
    resetExcelState();
    setSelectedIds(new Set());
    setTargetSatker('');
    setQuickSearch('');
    setShowAllQuickRows(false);
    onClose();
  };

  const handleDownloadTemplate = async () => {
    if (members.length === 0) {
      showToast('Belum ada data anggota untuk diekspor.', 'warning');
      return;
    }

    setIsDownloadingTemplate(true);
    try {
      const workbook = new ExcelJS.Workbook();
      const worksheet = workbook.addWorksheet('Update Satker Anggota');

      worksheet.columns = [
        { header: 'no_referensi', key: 'no_referensi', width: 18 },
        { header: 'nrp', key: 'nrp', width: 20 },
        { header: 'nama', key: 'nama', width: 34 },
        { header: 'satker_saat_ini', key: 'satker_saat_ini', width: 22 },
        { header: 'satker_baru', key: 'satker_baru', width: 24 },
      ];

      const headerRow = worksheet.getRow(1);
      headerRow.height = 24;
      headerRow.eachCell((cell, colNumber) => {
        cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 11 };
        cell.fill = {
          type: 'pattern',
          pattern: 'solid',
          fgColor: { argb: colNumber === 5 ? 'FF0F766E' : 'FF1E293B' },
        };
        cell.alignment = { vertical: 'middle', horizontal: 'left' };
      });

      const sortedMembers = [...members].sort((a, b) =>
        (a.nama || '').localeCompare(b.nama || '', 'id')
      );

      for (const member of sortedMembers) {
        const addedRow = worksheet.addRow({
          no_referensi: member.nomor_referensi ? String(member.nomor_referensi).trim() : '',
          nrp: member.nrp ? String(member.nrp).trim() : '',
          nama: member.nama || '',
          satker_saat_ini: normalizeSatker(member.satker) ?? '',
          satker_baru: '',
        });

        addedRow.getCell(1).numFmt = '@';
        addedRow.getCell(2).numFmt = '@';
        addedRow.getCell(5).fill = {
          type: 'pattern',
          pattern: 'solid',
          fgColor: { argb: 'FFFEF3C7' },
        };
      }

      worksheet.views = [{ state: 'frozen', ySplit: 1 }];

      const buffer = await workbook.xlsx.writeBuffer();
      const blob = new Blob([buffer], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      });
      const url = window.URL.createObjectURL(blob);
      const filename = `Template-Update-Satker-Anggota-${formatDateStamp()}.xlsx`;

      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      link.click();
      window.URL.revokeObjectURL(url);

      showToast(
        `Daftar ${sortedMembers.length.toLocaleString('id-ID')} anggota berhasil diunduh (${filename}).`,
        'success'
      );
    } catch (err: any) {
      console.error('Gagal membuat Excel daftar anggota satker:', err);
      showToast(err?.message || 'Gagal membuat file Excel daftar anggota.', 'error');
    } finally {
      setIsDownloadingTemplate(false);
    }
  };

  const handleExcelFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setIsParsingExcel(true);
    setExcelParseError(null);
    setUploadedFileName(file.name);
    setPreviewFilter('ALL');

    try {
      const buffer = await file.arrayBuffer();
      const workbook = XLSX.read(buffer, { type: 'array' });
      const firstSheetName = workbook.SheetNames[0];
      if (!firstSheetName) {
        throw new Error('File Excel kosong atau tidak memiliki lembar kerja.');
      }

      const sheet = workbook.Sheets[firstSheetName];
      const rawObjects = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, {
        defval: '',
        raw: false,
      });

      if (!Array.isArray(rawObjects) || rawObjects.length === 0) {
        throw new Error('Tidak ditemukan baris data di lembar pertama file Excel.');
      }

      const normalizedRows = rawObjects.map((rowObj) => {
        const normalized: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(rowObj)) {
          const normKey = normalizeHeaderKey(k);
          if (normKey) normalized[normKey] = v;
        }
        return normalized;
      });

      const firstKeys = Object.keys(normalizedRows[0] || {});
      const hasIdentifierCol = firstKeys.some((k) =>
        ['nrp', 'nip', 'nrp_nip', 'no_nrp', 'no_referensi', 'nomor_referensi', 'no_ref', 'ref'].includes(k)
      );
      const hasSatkerCol = firstKeys.some((k) =>
        ['satker_baru', 'satker_tujuan', 'new_satker', 'satker', 'satuan_kerja', 'tempat_tugas'].includes(k)
      );

      if (!hasIdentifierCol || !hasSatkerCol) {
        throw new Error(
          'Kolom wajib tidak ditemukan. Pastikan file memiliki kolom "nrp" (atau "no_referensi") dan "satker_baru" (atau "satker").'
        );
      }

      const parsedRows: RawParsedSatkerRow[] = [];
      normalizedRows.forEach((normRow, index) => {
        const nrp = getColumnValueByAliases(normRow, ['nrp', 'nip', 'nrp_nip', 'no_nrp']);
        const noReferensi = getColumnValueByAliases(normRow, [
          'no_referensi',
          'nomor_referensi',
          'no_ref',
          'ref',
        ]);
        const excelNama = getColumnValueByAliases(normRow, ['nama', 'nama_anggota', 'name']);
        const rawSatkerInput = getColumnValueByAliases(normRow, [
          'satker_baru',
          'satker_tujuan',
          'new_satker',
          'satker',
          'satuan_kerja',
          'tempat_tugas',
        ]);

        if (!nrp && !noReferensi && !rawSatkerInput) {
          return;
        }

        parsedRows.push({
          rowNumber: index + 2,
          nrp,
          noReferensi,
          excelNama,
          rawSatkerInput,
        });
      });

      if (parsedRows.length === 0) {
        throw new Error('Semua baris data di file Excel tampak kosong.');
      }

      setRawExcelRows(parsedRows);
      showToast(`Berhasil membaca ${parsedRows.length.toLocaleString('id-ID')} baris dari ${file.name}.`, 'info');
    } catch (err: any) {
      console.error('Gagal membaca file Excel satker:', err);
      setRawExcelRows([]);
      setExcelParseError(err?.message || 'Gagal membaca file Excel satker.');
    } finally {
      setIsParsingExcel(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  };

  const handleSaveExcelUpdates = async () => {
    if (willUpdateRows.length === 0 || isSaving) return;

    setIsSaving(true);
    setSaveProgress({ processed: 0, total: willUpdateRows.length });

    try {
      const payload = willUpdateRows.map((row) => ({
        id: row.memberId,
        nrp: row.nrp,
        satker: row.newSatker,
      }));

      const result = await batchUpdateMemberSatker(payload, (processed, total) => {
        setSaveProgress({ processed, total });
      });

      if (result.errors.length > 0) {
        showToast(
          `Diperbarui ${result.updatedCount} anggota dengan ${result.errors.length} kendala: ${result.errors[0]}`,
          'warning'
        );
      } else {
        showToast(
          `Satker untuk ${result.updatedCount.toLocaleString('id-ID')} anggota berhasil diperbarui.`,
          'success'
        );
      }

      await onSuccess();
      resetExcelState();
      onClose();
    } catch (err: any) {
      console.error('Gagal menyimpan update massal satker:', err);
      showToast(err?.message || 'Gagal menyimpan perubahan satker anggota.', 'error');
    } finally {
      setIsSaving(false);
      setSaveProgress(null);
    }
  };

  const toggleSelectMember = (memberId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(memberId)) {
        next.delete(memberId);
      } else {
        next.add(memberId);
      }
      return next;
    });
  };

  const handleToggleSelectAllFiltered = () => {
    if (filteredQuickMembers.length === 0) return;
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (allFilteredSelected) {
        for (const m of filteredQuickMembers) {
          next.delete(m.id);
        }
      } else {
        for (const m of filteredQuickMembers) {
          next.add(m.id);
        }
      }
      return next;
    });
  };

  const handleApplyQuickBulkAssign = async () => {
    const normalizedTarget = normalizeSatker(targetSatker);
    if (selectedIds.size === 0 || !normalizedTarget || isSaving) return;

    const payload = Array.from(selectedIds).map((id) => ({
      id,
      satker: normalizedTarget,
    }));

    setIsSaving(true);
    setSaveProgress({ processed: 0, total: payload.length });
    try {
      const result = await batchUpdateMemberSatker(payload, (processed, total) => {
        setSaveProgress({ processed, total });
      });

      if (result.errors.length > 0) {
        showToast(
          `Diperbarui ${result.updatedCount} anggota ke satker ${normalizedTarget} dengan ${result.errors.length} kendala: ${result.errors[0]}`,
          'warning'
        );
      } else {
        showToast(
          `Satker "${normalizedTarget}" berhasil diterapkan ke ${result.updatedCount.toLocaleString('id-ID')} anggota.`,
          'success'
        );
      }

      setSelectedIds(new Set());
      await onSuccess();
    } catch (err: any) {
      console.error('Gagal menerapkan quick bulk satker:', err);
      showToast(err?.message || 'Gagal menerapkan satker ke anggota terpilih.', 'error');
    } finally {
      setIsSaving(false);
      setSaveProgress(null);
    }
  };

  const progressPct =
    saveProgress && saveProgress.total > 0
      ? Math.min(100, Math.round((saveProgress.processed / saveProgress.total) * 100))
      : 0;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-xs p-4">
      <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-4xl max-h-[92vh] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-6 py-4 border-b border-slate-200 bg-slate-50/80 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="p-2.5 bg-teal-100 text-teal-700 rounded-xl">
              <MapPin className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-base font-bold text-slate-900">
                Update Massal Satker Anggota
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Perbarui kolom <code className="font-mono bg-slate-200/70 px-1 rounded">satker</code> anggota lama tanpa mengubah profil maupun saldo simpanan/pinjaman.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleClose}
            disabled={isSaving}
            aria-label="Tutup modal update satker"
            className="p-2 text-slate-400 hover:text-slate-600 hover:bg-slate-200/60 rounded-lg transition-colors disabled:opacity-40 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Tab Switcher */}
        <div className="px-6 pt-3 bg-white border-b border-slate-200 flex items-center gap-2">
          <button
            type="button"
            onClick={() => setActiveTab('excel')}
            disabled={isSaving}
            className={`inline-flex items-center gap-2 px-4 py-2.5 text-xs font-semibold border-b-2 transition-colors cursor-pointer ${
              activeTab === 'excel'
                ? 'border-teal-600 text-teal-700 bg-teal-50/50 rounded-t-lg'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            <FileSpreadsheet className="w-4 h-4" />
            <span>Unggah Excel Satker (.xlsx)</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('quick')}
            disabled={isSaving}
            className={`inline-flex items-center gap-2 px-4 py-2.5 text-xs font-semibold border-b-2 transition-colors cursor-pointer ${
              activeTab === 'quick'
                ? 'border-teal-600 text-teal-700 bg-teal-50/50 rounded-t-lg'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            <CheckSquare className="w-4 h-4" />
            <span>Pilih Cepat di Layar</span>
            {emptySatkerTotal > 0 && (
              <span className="px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800">
                {emptySatkerTotal} kosong
              </span>
            )}
          </button>
        </div>

        {/* Body */}
        {activeTab === 'excel' ? (
          <>
            <div className="p-6 overflow-y-auto space-y-5 flex-1">
              {/* Step 1: Download Template */}
              <div className="rounded-xl border border-teal-200 bg-teal-50/50 p-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2 text-sm font-semibold text-teal-950">
                      <span className="inline-flex items-center justify-center w-5 h-5 rounded-full bg-teal-600 text-white text-xs font-bold">
                        1
                      </span>
                      <span>Unduh Daftar Anggota (.xlsx)</span>
                    </div>
                    <p className="text-xs text-teal-900/80 leading-relaxed">
                      Berisi seluruh {members.length.toLocaleString('id-ID')} anggota eksisting dengan kolom{' '}
                      <code className="px-1 py-0.5 bg-white/80 rounded border border-teal-200 font-mono text-[11px]">
                        no_referensi, nrp, nama, satker_saat_ini, satker_baru
                      </code>
                      . Cukup isi kolom{' '}
                      <code className="px-1 py-0.5 bg-amber-100 rounded border border-amber-300 font-mono text-[11px]">
                        satker_baru
                      </code>{' '}
                      (misal: <strong className="font-semibold">NGAWI</strong>, <strong className="font-semibold">PITU</strong>, <strong className="font-semibold">GENENG</strong>); baris yang dibiarkan kosong akan dilewati aman.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={handleDownloadTemplate}
                    disabled={isDownloadingTemplate || isSaving}
                    className="px-4 py-2.5 bg-teal-600 hover:bg-teal-700 text-white text-xs font-semibold rounded-lg shadow-xs transition-colors flex items-center justify-center gap-2 shrink-0 disabled:opacity-50 cursor-pointer"
                  >
                    {isDownloadingTemplate ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        <span>Menyiapkan Excel...</span>
                      </>
                    ) : (
                      <>
                        <Download className="w-4 h-4" />
                        <span>Unduh Daftar Anggota (.xlsx)</span>
                      </>
                    )}
                  </button>
                </div>
              </div>

              {/* Step 2: Upload & Options */}
              <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                    <span className="inline-flex items-center justify-center w-5 h-5 rounded-full bg-slate-800 text-white text-xs font-bold">
                      2
                    </span>
                    <span>Unggah File Excel Satker (.xlsx / .xls)</span>
                  </div>

                  <div className="flex items-center gap-2">
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept=".xlsx,.xls"
                      onChange={handleExcelFileChange}
                      disabled={isSaving || isParsingExcel}
                      className="hidden"
                    />
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      disabled={isSaving || isParsingExcel}
                      className="px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold rounded-lg transition-colors flex items-center gap-2 disabled:opacity-50 cursor-pointer"
                    >
                      {isParsingExcel ? (
                        <>
                          <Loader2 className="w-4 h-4 animate-spin" />
                          <span>Membaca Excel...</span>
                        </>
                      ) : (
                        <>
                          <Upload className="w-4 h-4" />
                          <span>{uploadedFileName ? 'Ganti File Excel' : 'Pilih File Excel'}</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>

                <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={allowClearWithDash}
                    onChange={(e) => setAllowClearWithDash(e.target.checked)}
                    disabled={isSaving}
                    className="w-4 h-4 rounded border-slate-300 text-teal-600 focus:ring-teal-500"
                  />
                  <span>
                    Kosongkan Satker jika kolom <code className="font-mono bg-slate-100 px-1 rounded">satker_baru</code> diisi <code className="font-mono bg-slate-100 px-1 rounded">-</code>
                  </span>
                </label>

                {uploadedFileName && !excelParseError && (
                  <div className="text-xs text-slate-600 flex items-center justify-between gap-2 bg-slate-50 px-3 py-2 rounded-lg border border-slate-200">
                    <span>
                      Berkas terpilih: <strong className="text-slate-800">{uploadedFileName}</strong> ({rawExcelRows.length.toLocaleString('id-ID')} baris)
                    </span>
                    <button
                      type="button"
                      onClick={resetExcelState}
                      disabled={isSaving}
                      className="text-xs text-rose-600 hover:underline font-medium cursor-pointer"
                    >
                      Bersihkan
                    </button>
                  </div>
                )}

                {excelParseError && (
                  <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-rose-700 text-xs flex items-start gap-2">
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>{excelParseError}</span>
                  </div>
                )}

                {/* Summary & Preview Table */}
                {previewRows.length > 0 && (
                  <div className="space-y-3 pt-1">
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                      <div className="rounded-lg border border-emerald-200 bg-emerald-50/70 px-3.5 py-2.5">
                        <div className="text-[11px] text-emerald-700 font-medium">Akan Diperbarui</div>
                        <div className="text-lg font-bold text-emerald-900 tabular-nums">
                          {previewSummary.willUpdate.toLocaleString('id-ID')}
                        </div>
                      </div>
                      <div className="rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5">
                        <div className="text-[11px] text-slate-600 font-medium">Tidak Berubah / Dilewati</div>
                        <div className="text-lg font-bold text-slate-800 tabular-nums">
                          {previewSummary.unchanged.toLocaleString('id-ID')}
                        </div>
                      </div>
                      <div className="rounded-lg border border-rose-200 bg-rose-50/70 px-3.5 py-2.5">
                        <div className="text-[11px] text-rose-700 font-medium">NRP Tidak Ditemukan</div>
                        <div className="text-lg font-bold text-rose-900 tabular-nums">
                          {previewSummary.notFound.toLocaleString('id-ID')}
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => setPreviewFilter('ALL')}
                          className={`px-2.5 py-1 rounded-full text-xs font-medium cursor-pointer transition-colors ${
                            previewFilter === 'ALL'
                              ? 'bg-slate-800 text-white'
                              : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                          }`}
                        >
                          Semua ({previewRows.length})
                        </button>
                        <button
                          type="button"
                          onClick={() => setPreviewFilter('WILL_UPDATE')}
                          className={`px-2.5 py-1 rounded-full text-xs font-medium cursor-pointer transition-colors ${
                            previewFilter === 'WILL_UPDATE'
                              ? 'bg-emerald-700 text-white'
                              : 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
                          }`}
                        >
                          Akan Diperbarui ({previewSummary.willUpdate})
                        </button>
                        <button
                          type="button"
                          onClick={() => setPreviewFilter('NOT_FOUND')}
                          className={`px-2.5 py-1 rounded-full text-xs font-medium cursor-pointer transition-colors ${
                            previewFilter === 'NOT_FOUND'
                              ? 'bg-rose-700 text-white'
                              : 'bg-rose-50 text-rose-700 hover:bg-rose-100'
                          }`}
                        >
                          Tidak Ditemukan ({previewSummary.notFound})
                        </button>
                      </div>

                      {previewSummary.notFound > 0 && (
                        <span className="text-[11px] text-rose-700 flex items-center gap-1">
                          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                          Baris dengan NRP tidak ditemukan akan dilewati saat menyimpan.
                        </span>
                      )}
                    </div>

                    <div className="border border-slate-200 rounded-xl overflow-hidden">
                      <div className="max-h-72 overflow-y-auto">
                        <table className="w-full text-left border-collapse text-xs">
                          <thead className="bg-slate-100 text-slate-600 sticky top-0 z-10">
                            <tr>
                              <th className="py-2.5 px-3 font-semibold border-b border-slate-200">NRP</th>
                              <th className="py-2.5 px-3 font-semibold border-b border-slate-200">Nama Anggota</th>
                              <th className="py-2.5 px-3 font-semibold border-b border-slate-200">Satker Lama</th>
                              <th className="py-2.5 px-3 font-semibold border-b border-slate-200">Satker Baru</th>
                              <th className="py-2.5 px-3 font-semibold border-b border-slate-200">Status</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100 bg-white">
                            {filteredPreviewRows.slice(0, EXCEL_PREVIEW_ROW_LIMIT).map((row) => (
                              <tr
                                key={`${row.rowNumber}-${row.nrp}`}
                                className={
                                  row.status === 'WILL_UPDATE'
                                    ? 'bg-emerald-50/30'
                                    : row.status === 'NOT_FOUND'
                                    ? 'bg-rose-50/40'
                                    : ''
                                }
                              >
                                <td className="py-2 px-3 font-mono text-slate-800">{row.nrp}</td>
                                <td className="py-2 px-3 font-medium text-slate-800">{row.nama}</td>
                                <td className="py-2 px-3 text-slate-500">
                                  {row.oldSatker ? (
                                    <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 font-semibold">
                                      {row.oldSatker}
                                    </span>
                                  ) : (
                                    '-'
                                  )}
                                </td>
                                <td className="py-2 px-3">
                                  {row.status === 'NOT_FOUND' ? (
                                    <span className="text-slate-400">{row.newSatker || '-'}</span>
                                  ) : row.newSatker ? (
                                    <span className="px-1.5 py-0.5 rounded bg-teal-50 text-teal-800 border border-teal-200 font-semibold">
                                      {row.newSatker}
                                    </span>
                                  ) : (
                                    <span className="text-slate-400 italic">(kosong)</span>
                                  )}
                                </td>
                                <td className="py-2 px-3 whitespace-nowrap">
                                  {row.status === 'WILL_UPDATE' ? (
                                    <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-100 text-emerald-800">
                                      Akan Diperbarui
                                    </span>
                                  ) : row.status === 'NOT_FOUND' ? (
                                    <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold bg-rose-100 text-rose-700">
                                      NRP Tidak Ditemukan
                                    </span>
                                  ) : (
                                    <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium bg-slate-100 text-slate-600">
                                      Tidak Berubah
                                    </span>
                                  )}
                                </td>
                              </tr>
                            ))}
                            {filteredPreviewRows.length > EXCEL_PREVIEW_ROW_LIMIT && (
                              <tr>
                                <td colSpan={5} className="py-2 px-3 text-center text-slate-500 bg-slate-50">
                                  Menampilkan {EXCEL_PREVIEW_ROW_LIMIT} baris pertama dari{' '}
                                  {filteredPreviewRows.length.toLocaleString('id-ID')} baris pratinjau.
                                </td>
                              </tr>
                            )}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {isSaving && saveProgress && (
                <div className="rounded-xl border border-teal-200 bg-teal-50 p-3.5 space-y-2">
                  <div className="flex items-center justify-between text-xs font-semibold text-teal-900">
                    <span>Menyimpan perubahan satker...</span>
                    <span>
                      {saveProgress.processed} / {saveProgress.total} ({progressPct}%)
                    </span>
                  </div>
                  <div className="w-full h-2 bg-teal-100 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-teal-600 transition-all duration-200"
                      style={{ width: `${progressPct}%` }}
                    />
                  </div>
                </div>
              )}
            </div>

            {/* Footer Tab 1 */}
            <div className="px-6 py-4 border-t border-slate-200 bg-slate-50 flex items-center justify-between gap-3">
              <div className="text-xs text-slate-500">
                {willUpdateRows.length > 0
                  ? `${willUpdateRows.length.toLocaleString('id-ID')} anggota siap diperbarui kolom satker-nya.`
                  : 'Unggah Excel berisi kolom satker_baru untuk melihat pratinjau.'}
              </div>
              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={handleClose}
                  disabled={isSaving}
                  className="px-4 py-2 rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-100 text-xs font-semibold transition-colors disabled:opacity-50 cursor-pointer"
                >
                  Batal
                </button>
                <button
                  type="button"
                  onClick={handleSaveExcelUpdates}
                  disabled={isSaving || willUpdateRows.length === 0}
                  className="inline-flex items-center gap-2 px-5 py-2 rounded-lg bg-teal-600 hover:bg-teal-700 text-white text-xs font-semibold transition-colors disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                >
                  {isSaving ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Menyimpan...</span>
                    </>
                  ) : (
                    <>
                      <CheckCircle2 className="w-4 h-4" />
                      <span>
                        Simpan Perubahan Satker ({willUpdateRows.length.toLocaleString('id-ID')})
                      </span>
                    </>
                  )}
                </button>
              </div>
            </div>
          </>
        ) : (
          <>
            {/* Tab 2: Quick Bulk Assign */}
            <div className="p-6 overflow-y-auto space-y-4 flex-1">
              {/* Filter & Search Bar */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="relative flex-1">
                  <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                  <input
                    type="text"
                    placeholder="Cari Nama / NRP / No. Ref / Satker..."
                    value={quickSearch}
                    onChange={(e) => {
                      setQuickSearch(e.target.value);
                      setShowAllQuickRows(false);
                    }}
                    className="w-full h-9 pl-9 pr-3 bg-white border border-slate-300 rounded-lg text-xs text-slate-800 focus:outline-none focus:ring-2 focus:ring-teal-500"
                  />
                </div>

                <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 bg-slate-100/80 border border-slate-200 px-3 py-2 rounded-lg cursor-pointer select-none shrink-0">
                  <input
                    type="checkbox"
                    checked={onlyEmptySatker}
                    onChange={(e) => {
                      setOnlyEmptySatker(e.target.checked);
                      setShowAllQuickRows(false);
                    }}
                    className="w-4 h-4 rounded border-slate-300 text-teal-600 focus:ring-teal-500"
                  />
                  <span>Hanya tampilkan anggota tanpa Satker (`-`)</span>
                </label>
              </div>

              <div className="flex items-center justify-between text-xs text-slate-600">
                <span className="inline-flex items-center gap-1.5">
                  <Users className="w-3.5 h-3.5 text-slate-400" />
                  Menampilkan <strong>{filteredQuickMembers.length.toLocaleString('id-ID')}</strong> anggota
                  {onlyEmptySatker ? ' yang belum memiliki Satker' : ''}
                </span>
                {selectedIds.size > 0 && (
                  <div className="flex items-center gap-2">
                    <span className="font-semibold text-teal-700">
                      {selectedIds.size.toLocaleString('id-ID')} dipilih
                    </span>
                    <button
                      type="button"
                      onClick={() => setSelectedIds(new Set())}
                      className="text-slate-500 hover:text-slate-800 underline cursor-pointer"
                    >
                      Bersihkan pilihan
                    </button>
                  </div>
                )}
              </div>

              {/* Member Selection Table */}
              <div className="border border-slate-200 rounded-xl overflow-hidden">
                <div className="max-h-72 overflow-y-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead className="bg-slate-100 text-slate-600 sticky top-0 z-10">
                      <tr>
                        <th className="py-2.5 px-3 border-b border-slate-200 w-10">
                          <input
                            type="checkbox"
                            checked={allFilteredSelected}
                            onChange={handleToggleSelectAllFiltered}
                            disabled={filteredQuickMembers.length === 0 || isSaving}
                            aria-label="Pilih Semua Hasil Filter"
                            title="Pilih Semua Hasil Filter"
                            className="w-4 h-4 rounded border-slate-300 text-teal-600 focus:ring-teal-500 cursor-pointer"
                          />
                        </th>
                        <th className="py-2.5 px-3 font-semibold border-b border-slate-200">No. Ref</th>
                        <th className="py-2.5 px-3 font-semibold border-b border-slate-200">NRP</th>
                        <th className="py-2.5 px-3 font-semibold border-b border-slate-200">Nama</th>
                        <th className="py-2.5 px-3 font-semibold border-b border-slate-200">Satker Saat Ini</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 bg-white">
                      {visibleQuickMembers.length === 0 ? (
                        <tr>
                          <td colSpan={5} className="py-8 text-center text-slate-500">
                            {onlyEmptySatker
                              ? 'Tidak ada anggota tanpa Satker yang sesuai filter.'
                              : 'Tidak ada anggota yang sesuai pencarian.'}
                          </td>
                        </tr>
                      ) : (
                        visibleQuickMembers.map((member) => {
                          const isChecked = selectedIds.has(member.id);
                          const currentSatker = normalizeSatker(member.satker);
                          return (
                            <tr
                              key={member.id}
                              onClick={() => !isSaving && toggleSelectMember(member.id)}
                              className={`cursor-pointer transition-colors ${
                                isChecked ? 'bg-teal-50/70' : 'hover:bg-slate-50'
                              }`}
                            >
                              <td className="py-2 px-3" onClick={(e) => e.stopPropagation()}>
                                <input
                                  type="checkbox"
                                  checked={isChecked}
                                  onChange={() => toggleSelectMember(member.id)}
                                  disabled={isSaving}
                                  aria-label={`Pilih ${member.nama}`}
                                  className="w-4 h-4 rounded border-slate-300 text-teal-600 focus:ring-teal-500 cursor-pointer"
                                />
                              </td>
                              <td className="py-2 px-3 font-mono text-slate-500">
                                {member.nomor_referensi || '-'}
                              </td>
                              <td className="py-2 px-3 font-mono text-slate-800">{member.nrp}</td>
                              <td className="py-2 px-3 font-medium text-slate-800">{member.nama}</td>
                              <td className="py-2 px-3">
                                {currentSatker ? (
                                  <span className="px-2 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200 font-semibold">
                                    {currentSatker}
                                  </span>
                                ) : (
                                  <span className="text-slate-400">-</span>
                                )}
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
                {!showAllQuickRows && filteredQuickMembers.length > QUICK_ASSIGN_INITIAL_LIMIT && (
                  <div className="px-3 py-2 bg-slate-50 border-t border-slate-200 flex items-center justify-between text-xs text-slate-600">
                    <span>
                      Menampilkan {QUICK_ASSIGN_INITIAL_LIMIT} dari{' '}
                      {filteredQuickMembers.length.toLocaleString('id-ID')} anggota
                    </span>
                    <button
                      type="button"
                      onClick={() => setShowAllQuickRows(true)}
                      className="text-teal-700 hover:underline font-semibold cursor-pointer"
                    >
                      Tampilkan semua ({filteredQuickMembers.length.toLocaleString('id-ID')})
                    </button>
                  </div>
                )}
              </div>

              {isSaving && saveProgress && (
                <div className="rounded-xl border border-teal-200 bg-teal-50 p-3.5 space-y-2">
                  <div className="flex items-center justify-between text-xs font-semibold text-teal-900">
                    <span>Menerapkan satker ke anggota terpilih...</span>
                    <span>
                      {saveProgress.processed} / {saveProgress.total} ({progressPct}%)
                    </span>
                  </div>
                  <div className="w-full h-2 bg-teal-100 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-teal-600 transition-all duration-200"
                      style={{ width: `${progressPct}%` }}
                    />
                  </div>
                </div>
              )}
            </div>

            {/* Footer Action Bar Tab 2 */}
            <div className="px-6 py-4 border-t border-slate-200 bg-slate-50 space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-end gap-3">
                <div className="flex-1 space-y-1.5">
                  <label
                    htmlFor="batch-target-satker-input"
                    className="block text-xs font-semibold text-slate-700"
                  >
                    Satker Tujuan
                  </label>
                  <input
                    id="batch-target-satker-input"
                    type="text"
                    list="batch-satker-datalist"
                    placeholder="Ketik atau pilih satker (misal: NGAWI, PITU, GENENG)"
                    value={targetSatker}
                    onChange={(e) => setTargetSatker(e.target.value.toUpperCase())}
                    disabled={isSaving}
                    className="w-full h-9 px-3 bg-white border border-slate-300 rounded-lg text-xs font-semibold uppercase text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-500"
                  />
                  <datalist id="batch-satker-datalist">
                    {satkerOptions.map((opt) => (
                      <option key={opt} value={opt} />
                    ))}
                  </datalist>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={handleClose}
                    disabled={isSaving}
                    className="h-9 px-4 rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-100 text-xs font-semibold transition-colors disabled:opacity-50 cursor-pointer"
                  >
                    Tutup
                  </button>
                  <button
                    type="button"
                    onClick={handleApplyQuickBulkAssign}
                    disabled={isSaving || selectedIds.size === 0 || !targetSatker.trim()}
                    className="h-9 inline-flex items-center gap-2 px-4 rounded-lg bg-teal-600 hover:bg-teal-700 text-white text-xs font-semibold transition-colors disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                  >
                    {isSaving ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        <span>Menyimpan...</span>
                      </>
                    ) : (
                      <>
                        <CheckCircle2 className="w-4 h-4" />
                        <span>
                          Terapkan Satker ke ({selectedIds.size.toLocaleString('id-ID')}) Anggota Terpilih
                        </span>
                      </>
                    )}
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] text-slate-500 mr-1">Saran cepat:</span>
                {quickChips.map((chip) => (
                  <button
                    key={chip}
                    type="button"
                    onClick={() => setTargetSatker(chip)}
                    disabled={isSaving}
                    className={`px-2 py-0.5 rounded-md text-[11px] font-semibold border transition-colors cursor-pointer ${
                      targetSatker.trim().toUpperCase() === chip
                        ? 'bg-teal-600 text-white border-teal-600'
                        : 'bg-white text-slate-700 border-slate-200 hover:bg-teal-50 hover:border-teal-300'
                    }`}
                  >
                    {chip}
                  </button>
                ))}
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
