import React, { useEffect, useMemo, useState, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { Search, X } from 'lucide-react';
import AdminLayout from '../../components/layout/AdminLayout';
import { ProductCategory, getProductCategories, addProductCategory, updateProductCategory, deleteProductCategory } from '../../services/koperasiService';
import CategoryImportModal from '../../components/categories/CategoryImportModal';
import { exportCategoryTemplate, parseCategoryUpload, batchInsertCategories, normalizeCategoryName, CategoryImportProgress, ParseResult } from '../../services/categoryExcelService';
import { useFeedback } from '../../context/FeedbackContext';

export default function ManajemenKategori() {
  const navigate = useNavigate();
  const { showToast, showConfirm } = useFeedback();
  const [categories, setCategories] = useState<ProductCategory[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingCategory, setEditingCategory] = useState<ProductCategory | null>(null);
  const [name, setName] = useState('');
  const [formError, setFormError] = useState('');

  // Import states
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [isImportModalOpen, setIsImportModalOpen] = useState(false);
  const [parseResult, setParseResult] = useState<ParseResult | null>(null);
  const [isImporting, setIsImporting] = useState(false);
  const [importProgress, setImportProgress] = useState<CategoryImportProgress | null>(null);

  const [currentPage, setCurrentPage] = useState(1);
  const [itemsPerPage, setItemsPerPage] = useState(10);

  useEffect(() => {
    fetchCategories();
  }, []);

  const fetchCategories = async () => {
    try {
      setLoading(true);
      const data = await getProductCategories();
      setCategories(data);
    } catch (error: any) {
      console.error('Failed to fetch categories:', error.message);
    } finally {
      setLoading(false);
    }
  };

  const openAddModal = () => {
    setEditingCategory(null);
    setName('');
    setFormError('');
    setIsModalOpen(true);
  };

  const openEditModal = (cat: ProductCategory) => {
    setEditingCategory(cat);
    setName(cat.name);
    setFormError('');
    setIsModalOpen(true);
  };

  const normalizedModalName = normalizeCategoryName(name);
  const duplicateModalCategory = useMemo(() => {
    if (!normalizedModalName) return false;
    return categories.some(
      (c) =>
        normalizeCategoryName(c.name) === normalizedModalName &&
        c.id !== editingCategory?.id
    );
  }, [categories, normalizedModalName, editingCategory]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!normalizedModalName) {
      setFormError('Nama kategori wajib diisi.');
      return;
    }
    if (duplicateModalCategory) {
      setFormError(`Kategori '${normalizedModalName}' sudah terdaftar.`);
      return;
    }

    try {
      setFormError('');
      if (editingCategory) {
        await updateProductCategory(editingCategory.id, normalizedModalName);
        showToast('Kategori berhasil diperbarui', 'success');
      } else {
        await addProductCategory(normalizedModalName);
        showToast('Kategori baru berhasil ditambahkan', 'success');
      }
      setIsModalOpen(false);
      fetchCategories();
    } catch (error: any) {
      const msg = error.message || 'Gagal menyimpan kategori';
      setFormError(msg);
      showToast(msg, 'error');
    }
  };

  const handleDelete = async (id: string) => {
    const confirmed = await showConfirm({
      title: 'Hapus Kategori',
      message: 'Yakin ingin menghapus kategori ini? Pastikan tidak ada produk yang terikat dengan kategori ini.',
      confirmText: 'Hapus',
      variant: 'danger',
    });
    if (confirmed) {
      try {
        await deleteProductCategory(id);
        showToast('Kategori berhasil dihapus', 'success');
        fetchCategories();
      } catch (error: any) {
        showToast(error.message || 'Gagal menghapus kategori', 'error');
      }
    }
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    try {
      const result = await parseCategoryUpload(file, categories);
      setParseResult(result);
      setIsImportModalOpen(true);
    } catch (error: any) {
      showToast(error.message || 'Gagal memproses file Excel', 'error');
    }
    
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  const handleImportConfirm = async () => {
    if (!parseResult) return;
    
    setIsImporting(true);
    setImportProgress(null);
    try {
      const result = await batchInsertCategories(parseResult.newCategories, (progress) => {
        setImportProgress(progress);
      });
      try {
        localStorage.removeItem('siskop_pos_catalog_cache_v1');
      } catch {
        // ignore storage errors
      }
      const insertedCount = result.inserted;
      const skippedCount = parseResult.duplicateCategories.length + result.skipped;
      setIsImportModalOpen(false);
      fetchCategories();
      if (skippedCount > 0) {
        showToast(
          `Berhasil mengimpor ${insertedCount} kategori baru • ${skippedCount} kategori dilewati karena sudah terdaftar`,
          'success'
        );
      } else {
        showToast(`Berhasil mengimpor ${insertedCount} kategori baru!`, 'success');
      }
    } catch (error: any) {
      showToast(error.message || 'Gagal mengimpor kategori', 'error');
    } finally {
      setIsImporting(false);
      setImportProgress(null);
    }
  };

  const filteredCategories = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return categories;
    return categories.filter((c) => c.name.toLowerCase().includes(q));
  }, [categories, searchQuery]);

  const totalPages = Math.ceil(filteredCategories.length / itemsPerPage);
  const paginatedCategories = filteredCategories.slice(
    (currentPage - 1) * itemsPerPage,
    currentPage * itemsPerPage
  );

  return (
    <AdminLayout>
      <div className="flex flex-col gap-6">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-display-sm font-display-sm text-primary">Manajemen Kategori</h1>
            <p className="text-body-lg text-on-surface-variant mt-2">Kelola master kategori untuk produk</p>
          </div>
          <div className="flex flex-wrap items-center gap-3 mt-4 sm:mt-0">
            <button 
              onClick={exportCategoryTemplate}
              className="flex items-center gap-2 bg-surface-container-lowest border border-outline text-primary px-4 py-2 rounded-lg font-label-lg shadow-sm hover:bg-surface-container-low transition-colors"
            >
              <span className="material-symbols-outlined text-[20px]">download</span>
              Unduh Template
            </button>
            <input 
              type="file" 
              accept=".xlsx" 
              className="hidden" 
              ref={fileInputRef} 
              onChange={handleFileUpload} 
            />
            <button 
              onClick={() => fileInputRef.current?.click()}
              className="flex items-center gap-2 bg-secondary text-on-secondary px-4 py-2 rounded-lg font-label-lg shadow hover:bg-secondary/90 transition-colors"
            >
              <span className="material-symbols-outlined text-[20px]">upload_file</span>
              Import Excel
            </button>
            <button 
              onClick={openAddModal}
              className="flex items-center gap-2 bg-primary text-on-primary px-4 py-2 rounded-lg font-label-lg shadow hover:bg-primary/90 transition-colors"
            >
              <span className="material-symbols-outlined text-[20px]">add</span>
              Tambah Kategori
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 max-w-4xl">
          <div className="flex items-center gap-2 bg-surface px-4 py-2 rounded-xl border border-outline-variant max-w-md flex-1 min-w-[240px]">
            <Search className="w-4 h-4 text-on-surface-variant shrink-0" />
            <input
              type="text"
              placeholder="Cari nama kategori..."
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setCurrentPage(1);
              }}
              className="bg-transparent border-none outline-none flex-1 text-body-md text-on-surface"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  setCurrentPage(1);
                }}
                className="text-on-surface-variant hover:text-on-surface p-0.5 rounded-full transition-colors"
                aria-label="Kosongkan pencarian kategori"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
          <span className="text-body-sm text-on-surface-variant">
            Menampilkan {filteredCategories.length} dari {categories.length} kategori
          </span>
        </div>

        <div className="bg-surface rounded-2xl shadow-sm border border-outline-variant overflow-hidden max-w-4xl">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-surface-container-lowest border-b border-outline-variant text-label-md text-on-surface-variant">
                  <th className="p-4 font-label-md w-16 text-center">No</th>
                  <th className="p-4 font-label-md">Nama Kategori</th>
                  <th className="p-4 font-label-md text-center w-40">Jumlah Produk</th>
                  <th className="p-4 font-label-md text-center w-32">Aksi</th>
                </tr>
              </thead>
              <tbody>
                {loading ? (
                  <tr>
                    <td colSpan={4} className="p-8 text-center text-on-surface-variant">Memuat data kategori...</td>
                  </tr>
                ) : categories.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="p-8 text-center text-on-surface-variant">Belum ada kategori yang terdaftar.</td>
                  </tr>
                ) : filteredCategories.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="p-8 text-center text-on-surface-variant">
                      Kategori tidak ditemukan untuk pencarian "{searchQuery}".
                    </td>
                  </tr>
                ) : (
                  paginatedCategories.map((cat, index) => (
                    <tr key={cat.id} className="border-b border-outline-variant/50 hover:bg-surface-container-lowest/50 transition-colors">
                      <td className="p-4 text-body-md text-on-surface text-center">{(currentPage - 1) * itemsPerPage + index + 1}</td>
                      <td className="p-4 text-title-sm font-medium text-on-surface">{cat.name}</td>
                      <td className="p-4 text-center">
                        <button
                          type="button"
                          onClick={() =>
                            navigate(
                              `/admin/produk?category_id=${encodeURIComponent(cat.id)}&category_name=${encodeURIComponent(cat.name)}`
                            )
                          }
                          title={`Klik untuk melihat daftar produk pada kategori ${cat.name}`}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium bg-indigo-50 text-indigo-700 hover:bg-indigo-100 transition-colors cursor-pointer"
                        >
                          <span>{Number(cat.product_count ?? 0)} produk</span>
                        </button>
                      </td>
                      <td className="p-4 flex items-center justify-center gap-2">
                        <button 
                          onClick={() => openEditModal(cat)}
                          className="w-8 h-8 rounded-full flex items-center justify-center text-primary hover:bg-primary/10 transition-colors"
                          title="Edit Kategori"
                        >
                          <span className="material-symbols-outlined text-[18px]">edit</span>
                        </button>
                        <button 
                          onClick={() => handleDelete(cat.id)}
                          className="w-8 h-8 rounded-full flex items-center justify-center text-error hover:bg-error/10 transition-colors"
                          title="Hapus Kategori"
                        >
                          <span className="material-symbols-outlined text-[18px]">delete</span>
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
          
          {/* Pagination Footer */}
          <div className="flex flex-col md:flex-row justify-between items-center gap-4 text-sm p-4 border-t border-outline-variant">
            <div className="flex items-center gap-2 text-on-surface-variant">
              <span>
                Menampilkan {filteredCategories.length === 0 ? 0 : (currentPage - 1) * itemsPerPage + 1}-
                {Math.min(currentPage * itemsPerPage, filteredCategories.length)} dari {filteredCategories.length} kategori
              </span>
              <select 
                value={itemsPerPage}
                onChange={(e) => {
                  setItemsPerPage(Number(e.target.value));
                  setCurrentPage(1);
                }}
                className="ml-2 bg-transparent border-none font-medium text-on-surface outline-none cursor-pointer focus:ring-0"
              >
                <option value={10}>10 / halaman</option>
                <option value={25}>25 / halaman</option>
                <option value={50}>50 / halaman</option>
                <option value={100}>100 / halaman</option>
              </select>
            </div>

            <div className="flex items-center gap-1">
              <button 
                onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
                disabled={currentPage === 1}
                className="px-3 py-1 text-sm bg-surface-container hover:bg-surface-container-high text-on-surface rounded-md disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
              >
                Prev
              </button>
              <span className="text-sm font-medium px-2 text-on-surface">
                {currentPage} / {totalPages || 1}
              </span>
              <button 
                onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
                disabled={currentPage === totalPages || totalPages === 0}
                className="px-3 py-1 text-sm bg-surface-container hover:bg-surface-container-high text-on-surface rounded-md disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
              >
                Next
              </button>
            </div>
          </div>
        </div>
      </div>

      {isModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="bg-surface rounded-2xl w-full max-w-sm overflow-hidden shadow-lg border border-outline-variant/30 flex flex-col">
            <div className="p-6 border-b border-outline-variant/30">
              <h2 className="text-title-lg font-title-lg text-on-surface">
                {editingCategory ? 'Edit Kategori' : 'Tambah Kategori'}
              </h2>
            </div>
            
            <form onSubmit={handleSubmit} className="flex flex-col p-6 gap-6">
              <div className="flex flex-col gap-1.5">
                <label className="text-label-md font-label-md text-on-surface-variant">Nama Kategori</label>
                <input 
                  type="text" 
                  value={name}
                  onChange={(e) => {
                    setName(e.target.value);
                    if (formError) setFormError('');
                  }}
                  onBlur={() => {
                    if (normalizedModalName) {
                      setName(normalizedModalName);
                    }
                  }}
                  className={`px-4 py-2 bg-surface-container-lowest border rounded-lg text-body-md focus:ring-1 outline-none transition-all uppercase ${
                    duplicateModalCategory || formError
                      ? 'border-error focus:border-error focus:ring-error'
                      : 'border-outline focus:border-primary focus:ring-primary'
                  }`}
                  placeholder="Mis. SEMBAKO, MINUMAN..."
                  required
                />
                {(duplicateModalCategory || formError) && (
                  <p className="text-label-sm text-error">
                    {formError || `Kategori '${normalizedModalName}' sudah terdaftar.`}
                  </p>
                )}
              </div>

              <div className="flex items-center justify-end gap-3 pt-2">
                <button 
                  type="button"
                  onClick={() => setIsModalOpen(false)}
                  className="px-4 py-2 rounded-lg text-primary font-label-lg hover:bg-primary/5 transition-colors"
                >
                  Batal
                </button>
                <button 
                  type="submit"
                  disabled={duplicateModalCategory || !normalizedModalName}
                  className="bg-primary text-on-primary px-6 py-2 rounded-lg font-label-lg shadow hover:bg-primary/90 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  Simpan
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <CategoryImportModal 
        isOpen={isImportModalOpen}
        parseResult={parseResult}
        onClose={() => setIsImportModalOpen(false)}
        onConfirm={handleImportConfirm}
        isSubmitting={isImporting}
        importProgress={importProgress}
      />
    </AdminLayout>
  );
}
