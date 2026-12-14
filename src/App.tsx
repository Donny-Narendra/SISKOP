import { BrowserRouter as Router, Routes, Route, Navigate, useLocation } from 'react-router-dom';
import LoginPage from './pages/login';
import ProtectedRoute from './components/auth/ProtectedRoute';
import AdminDashboard from './pages/admin/AdminDashboard';
import UserManagement from './pages/admin/UserManagement';
import POSPage from './pages/pos';
import OperatorOpnameOnlyPage from './pages/pos/OperatorOpnameOnlyPage';
import DashboardSimpanan from './pages/admin/DashboardSimpanan';
import ApprovalPinjaman from './pages/admin/ApprovalPinjaman';
import PengajuanPinjaman from './pages/admin/PengajuanPinjaman';
import DetailPinjaman from './pages/admin/DetailPinjaman';
import ManajemenProduk from './pages/admin/ManajemenProduk';
import ManajemenPembelian from './pages/admin/ManajemenPembelian';
import ManajemenReturPembelian from './pages/admin/ManajemenReturPembelian';
import InputReturPembelian from './pages/admin/InputReturPembelian';
import ManajemenKategori from './pages/admin/ManajemenKategori';
import ManajemenAnggota from './pages/admin/ManajemenAnggota';
import ManajemenProdukSimpanPinjam from './pages/admin/ManajemenProdukSimpanPinjam';
import TerimaSetoran from './pages/admin/TerimaSetoran';
import PenarikanSimpanan from './pages/admin/penarikan-simpanan';
import SalaryImport from './pages/admin/SalaryImport';
import SettlementClearance from './pages/admin/SettlementClearance';
import ComplianceMatrix from './pages/admin/ComplianceMatrix';
import RekeningKoranSimpanan from './pages/admin/RekeningKoranSimpanan';
import { LoanMatrix } from './pages/admin/LoanMatrix';
import LaporanPinjamanLunas from './pages/admin/LaporanPinjamanLunas';
import BukuBesarBelanja from './pages/admin/BukuBesarBelanja';
import BukuBesarBonToko from './pages/admin/BukuBesarBonToko';
import BatchUpdater from './pages/admin/BatchUpdater';
import LaporanKeuangan from './pages/admin/laporan-keuangan';
import AuditDataOrphan from './pages/admin/AuditDataOrphan';
import LaporanRetail from './pages/admin/laporan-retail';
import LaporanMutasiBarang from './pages/admin/LaporanMutasiBarang';
import StockOpnameAudit from './pages/admin/StockOpnameAudit';
import LaporanPenarikanSimpanan from './pages/admin/LaporanPenarikanSimpanan';
import MonthlyClosing from './pages/admin/MonthlyClosing';
import TutupBuku from './pages/admin/TutupBuku';
import PengaturanKoperasi from './pages/admin/PengaturanKoperasi';
import PengaturanKasir from './pages/admin/PengaturanKasir';
import GagalDebet from './pages/admin/GagalDebet';
import { FeedbackProvider } from './context/FeedbackContext';
import { AuthProvider } from './contexts/AuthContext';
import { BrandingProvider } from './contexts/BrandingContext';

function RedirectToKasir() {
  const location = useLocation();
  return <Navigate to={`/admin/kasir${location.search}`} replace />;
}

export default function App() {
  return (
    <Router>
      <BrandingProvider>
        <AuthProvider>
          <FeedbackProvider>
            <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/dashboard" element={<Navigate to="/admin" replace />} />
        <Route path="/pos" element={<RedirectToKasir />} />
        <Route path="/kasir" element={<RedirectToKasir />} />
        
        {/* Admin Route */}
        <Route 
          path="/admin" 
          element={
            <ProtectedRoute requireAdmin={true}>
              <AdminDashboard />
            </ProtectedRoute>
          } 
        />

        <Route 
          path="/admin/users" 
          element={
            <ProtectedRoute requireAdmin={true}>
              <UserManagement />
            </ProtectedRoute>
          } 
        />

        <Route 
          path="/admin/kasir" 
          element={
            <ProtectedRoute requirePosAccess={true}>
              <POSPage />
            </ProtectedRoute>
          } 
        />

        <Route 
          path="/operator/stock-opname" 
          element={
            <ProtectedRoute requireOpnameAccess={true}>
              <OperatorOpnameOnlyPage />
            </ProtectedRoute>
          } 
        />

        <Route 
          path="/admin/simpanan" 
          element={
            <ProtectedRoute>
              <DashboardSimpanan />
            </ProtectedRoute>
          } 
        />

        <Route 
          path="/admin/setoran" 
          element={
            <ProtectedRoute>
              <TerimaSetoran />
            </ProtectedRoute>
          } 
        />

        <Route 
          path="/admin/penarikan-simpanan" 
          element={
            <ProtectedRoute>
              <PenarikanSimpanan />
            </ProtectedRoute>
          } 
        />

        <Route 
          path="/admin/laporan-penarikan" 
          element={
            <ProtectedRoute>
              <LaporanPenarikanSimpanan />
            </ProtectedRoute>
          } 
        />

        <Route 
          path="/admin/pengajuan-pinjaman" 
          element={
            <ProtectedRoute>
              <PengajuanPinjaman />
            </ProtectedRoute>
          } 
        />
        
        <Route 
          path="/admin/approval" 
          element={
            <ProtectedRoute requireAdmin={true}>
              <ApprovalPinjaman />
            </ProtectedRoute>
          } 
        />
        
        <Route 
          path="/admin/master-simpan-pinjam" 
          element={
            <ProtectedRoute requireAdmin={true}>
              <ManajemenProdukSimpanPinjam />
            </ProtectedRoute>
          } 
        />
        
        <Route 
          path="/admin/pinjaman/:id" 
          element={
            <ProtectedRoute>
              <DetailPinjaman />
            </ProtectedRoute>
          } 
        />

        <Route 
          path="/admin/produk" 
          element={
            <ProtectedRoute>
              <ManajemenProduk />
            </ProtectedRoute>
          } 
        />
        
        <Route 
          path="/admin/kategori" 
          element={
            <ProtectedRoute>
              <ManajemenKategori />
            </ProtectedRoute>
          } 
        />

        <Route 
          path="/admin/pembelian" 
          element={
            <ProtectedRoute>
              <ManajemenPembelian />
            </ProtectedRoute>
          } 
        />

        <Route 
          path="/admin/retur-pembelian" 
          element={
            <ProtectedRoute>
              <ManajemenReturPembelian />
            </ProtectedRoute>
          } 
        />
        <Route 
          path="/admin/retur-pembelian/input" 
          element={
            <ProtectedRoute>
              <InputReturPembelian />
            </ProtectedRoute>
          } 
        />

        <Route 
          path="/admin/anggota" 
          element={
            <ProtectedRoute>
              <ManajemenAnggota />
            </ProtectedRoute>
          } 
        />
        
        <Route 
          path="/admin/import-gaji" 
          element={
            <ProtectedRoute requireAdmin={true}>
              <SalaryImport />
            </ProtectedRoute>
          } 
        />
        
        <Route 
          path="/admin/clearance" 
          element={
            <ProtectedRoute requireAdmin={true}>
              <SettlementClearance />
            </ProtectedRoute>
          } 
        />

        <Route 
          path="/admin/kliring" 
          element={
            <ProtectedRoute requireAdmin={true}>
              <SettlementClearance />
            </ProtectedRoute>
          } 
        />

        <Route 
          path="/admin/compliance-matrix" 
          element={
            <ProtectedRoute>
              <ComplianceMatrix />
            </ProtectedRoute>
          } 
        />

        <Route 
          path="/admin/loan-matrix" 
          element={
            <ProtectedRoute>
              <LoanMatrix />
            </ProtectedRoute>
          } 
        />

        <Route 
          path="/admin/laporan-pinjaman-lunas" 
          element={
            <ProtectedRoute>
              <LaporanPinjamanLunas />
            </ProtectedRoute>
          } 
        />

        <Route 
          path="/admin/buku-besar-belanja" 
          element={
            <ProtectedRoute>
              <BukuBesarBelanja />
            </ProtectedRoute>
          } 
        />

        <Route 
          path="/admin/buku-besar-bon-toko" 
          element={
            <ProtectedRoute>
              <BukuBesarBonToko />
            </ProtectedRoute>
          } 
        />

        <Route 
          path="/admin/batch-update" 
          element={
            <ProtectedRoute requireAdmin={true}>
              <BatchUpdater />
            </ProtectedRoute>
          } 
        />

        <Route 
          path="/admin/laporan-keuangan" 
          element={
            <ProtectedRoute requireAdmin={true}>
              <LaporanKeuangan />
            </ProtectedRoute>
          } 
        />

        <Route 
          path="/admin/audit-orphan" 
          element={
            <ProtectedRoute requireAdmin={true}>
              <AuditDataOrphan />
            </ProtectedRoute>
          } 
        />

        <Route 
          path="/admin/tutup-bulan" 
          element={
            <ProtectedRoute requireAdmin={true}>
              <MonthlyClosing />
            </ProtectedRoute>
          } 
        />

        <Route 
          path="/admin/tutup-buku" 
          element={
            <ProtectedRoute requireAdmin={true}>
              <TutupBuku />
            </ProtectedRoute>
          } 
        />

        <Route 
          path="/admin/laporan-retail" 
          element={
            <ProtectedRoute>
              <LaporanRetail />
            </ProtectedRoute>
          } 
        />

        <Route 
          path="/admin/laporan-mutasi" 
          element={
            <ProtectedRoute>
              <LaporanMutasiBarang />
            </ProtectedRoute>
          } 
        />

        <Route 
          path="/admin/stock-opname" 
          element={
            <ProtectedRoute requireAdmin={true}>
              <StockOpnameAudit />
            </ProtectedRoute>
          } 
        />

        <Route 
          path="/admin/pengaturan" 
          element={
            <ProtectedRoute requireAdmin={true}>
              <PengaturanKoperasi />
            </ProtectedRoute>
          } 
        />

        <Route 
          path="/admin/pengaturan-kasir" 
          element={
            <ProtectedRoute requireAdmin={true}>
              <PengaturanKasir />
            </ProtectedRoute>
          } 
        />

        <Route 
          path="/admin/rekening-koran-simpanan" 
          element={
            <ProtectedRoute>
              <RekeningKoranSimpanan />
            </ProtectedRoute>
          } 
        />

        <Route
          path="/admin/gagal-debet"
          element={
            <ProtectedRoute>
              <GagalDebet />
            </ProtectedRoute>
          }
        />
        
        {/* Fallback routing */}
        <Route 
          path="/" 
          element={
            <ProtectedRoute>
              {/* Redirect to admin if they are logged in, later we can add roles check here if needed */}
              <Navigate to="/admin" replace />
            </ProtectedRoute>
          } 
        />
          </Routes>
          </FeedbackProvider>
        </AuthProvider>
      </BrandingProvider>
    </Router>
  );
}
