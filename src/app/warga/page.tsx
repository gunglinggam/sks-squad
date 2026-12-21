'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Navbar } from '@/components/Navbar';
import { AgentTraceViewer } from '@/components/AgentTraceViewer';
import { MarkdownLite } from '@/components/MarkdownLite';
import {
  AlertTriangleIcon,
  CameraIcon,
  CheckCircleIcon,
  CopyIcon,
  GiftIcon,
  LoaderIcon,
  ReceiptIcon,
  RefreshIcon,
  SparklesIcon,
} from '@/components/Icons';
import {
  DEMO_WARGA_ID,
  formatDateTime,
  formatPoints,
  formatWeight,
  getPlasticBadgeClass,
  getStatusBadge,
  type AgentStep,
  type OverviewPayload,
  type ProductRecord,
  type RedemptionRecord,
} from '@/lib/format';

type WargaTab = 'DEPOSIT' | 'CATALOG' | 'VOUCHERS' | 'HISTORY';

interface DepositSuccessState {
  summary: string;
  anomalyFlag: boolean;
  steps: AgentStep[];
  depositId: string;
  detectedType: string;
  awardedPoints: number;
  durationSec: string;
}

export default function WargaPage() {
  const [tab, setTab] = useState<WargaTab>('DEPOSIT');
  const [data, setData] = useState<OverviewPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Form Setoran AI
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [userNote, setUserNote] = useState('');
  const [submittingDeposit, setSubmittingDeposit] = useState(false);
  const [depositError, setDepositError] = useState<string | null>(null);
  const [depositResult, setDepositResult] = useState<DepositSuccessState | null>(null);

  // Katalog & Penukaran
  const [categoryFilter, setCategoryFilter] = useState('SEMUA');
  const [selectedProduct, setSelectedProduct] = useState<ProductRecord | null>(null);
  const [redeemQty, setRedeemQty] = useState(1);
  const [submittingRedeem, setSubmittingRedeem] = useState(false);
  const [redeemError, setRedeemError] = useState<string | null>(null);
  const [latestVoucher, setLatestVoucher] = useState<RedemptionRecord | null>(null);
  const [copiedCode, setCopiedCode] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    try {
      setError(null);
      const res = await fetch(`/api/overview?user_id=${DEMO_WARGA_ID}`, {
        cache: 'no-store',
      });
      const json = (await res.json()) as OverviewPayload;
      if (!res.ok || !json.ok) {
        throw new Error(json.error || 'Gagal memuat data warga.');
      }
      setData(json);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memuat data.');
    } finally {
      setLoading(false);
    }
  }, []);

useEffect(() => {
    let active = true;

    fetch(`/api/overview?user_id=${DEMO_WARGA_ID}`, { cache: 'no-store' })
      .then(async (res) => {
        const json = (await res.json()) as OverviewPayload;
        if (!res.ok || !json.ok) {
          throw new Error(json.error || 'Gagal memuat data warga.');
        }
        return json;
      })
      .then((json) => {
        if (!active) return;
        setData(json);
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : 'Gagal memuat data.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [previewUrl]);

  function handleSelectFile(nextFile: File | null) {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setDepositError(null);
    setDepositResult(null);
    if (!nextFile) {
      setFile(null);
      setPreviewUrl(null);
      return;
    }
    setFile(nextFile);
    setPreviewUrl(URL.createObjectURL(nextFile));
  }

  async function handleLoadSample() {
    try {
      setDepositError(null);
      const res = await fetch('/samples/hdpe-clear.jpg');
      if (!res.ok) {
        throw new Error('File contoh /samples/hdpe-clear.jpg tidak ditemukan.');
      }
      const blob = await res.blob();
      const sampleFile = new File([blob], 'hdpe-clear.jpg', {
        type: blob.type || 'image/jpeg',
      });
      handleSelectFile(sampleFile);
      setUserNote('Botol plastik deterjen demo');
    } catch (err) {
      setDepositError(
        err instanceof Error ? err.message : 'Gagal memuat foto sampel.'
      );
    }
  }

  async function handleSubmitDeposit(e: React.FormEvent) {
    e.preventDefault();
    if (!file) {
      setDepositError('Pilih atau ambil foto botol plastik terlebih dahulu.');
      return;
    }
    setSubmittingDeposit(true);
    setDepositError(null);
    setDepositResult(null);
    const t0 = Date.now();

    try {
      const formData = new FormData();
      formData.append('file', file);
      if (userNote.trim()) formData.append('user_note', userNote.trim());

      const res = await fetch('/api/deposits', {
        method: 'POST',
        body: formData,
      });
      const json = await res.json();
      if (!res.ok || !json.ok) {
        throw new Error(json.error || 'Gagal memproses setoran.');
      }

      setDepositResult({
        summary: json.summary,
        anomalyFlag: Boolean(json.anomaly_flag),
        steps: json.steps ?? [],
        depositId: json.deposit?.id ?? '-',
        detectedType: json.deposit?.detected_type ?? 'UNKNOWN',
        awardedPoints: Number(json.deposit?.awarded_points ?? 0),
        durationSec: ((Date.now() - t0) / 1000).toFixed(1),
      });
      await loadData();
    } catch (err) {
      setDepositError(
        err instanceof Error ? err.message : 'Terjadi kesalahan saat menganalisis foto.'
      );
    } finally {
      setSubmittingDeposit(false);
    }
  }

  async function handleConfirmRedeem() {
    if (!selectedProduct) return;
    setSubmittingRedeem(true);
    setRedeemError(null);
    try {
      const res = await fetch('/api/redemptions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          product_id: selectedProduct.id,
          qty: redeemQty,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) {
        throw new Error(json.error || 'Penukaran poin gagal.');
      }
      setLatestVoucher(json.redemption);
      setSelectedProduct(null);
      setRedeemQty(1);
      setTab('VOUCHERS');
      await loadData();
    } catch (err) {
      setRedeemError(err instanceof Error ? err.message : 'Gagal menukar poin.');
    } finally {
      setSubmittingRedeem(false);
    }
  }

  async function handleCopyVoucher(code: string) {
    try {
      await navigator.clipboard.writeText(code);
      setCopiedCode(code);
      setTimeout(() => setCopiedCode(null), 1800);
    } catch {
      // Abaikan jika izin clipboard dibatasi browser
    }
  }

  const profile = data?.warga_profile ?? null;
  const balance = data?.balance ?? 0;
  const goalPoints = profile?.saving_goal_points || 5000;
  const goalPct = Math.min(100, Math.round((balance / goalPoints) * 100));

  const wargaDeposits = useMemo(
    () => (data?.deposits ?? []).filter((d) => d.user_id === DEMO_WARGA_ID),
    [data]
  );

  const wargaRedemptions = useMemo(
    () => (data?.redemptions ?? []).filter((r) => r.user_id === DEMO_WARGA_ID),
    [data]
  );

  const activeVouchers = useMemo(
    () => wargaRedemptions.filter((r) => r.status === 'RESERVED'),
    [wargaRedemptions]
  );

  const categories = useMemo(() => {
    const unique = Array.from(
      new Set((data?.products ?? []).map((p) => p.category))
    );
    return ['SEMUA', ...unique];
  }, [data]);

  const filteredProducts = useMemo(() => {
    const list = data?.products ?? [];
    if (categoryFilter === 'SEMUA') return list;
    return list.filter((p) => p.category === categoryFilter);
  }, [data, categoryFilter]);

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <Navbar />

      <main className="mx-auto max-w-5xl px-4 py-6 sm:px-6 sm:py-8">
        {error && (
          <div className="mb-4 flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 p-3.5 text-sm text-rose-800">
            <AlertTriangleIcon className="h-4 w-4" />
            <span>{error}</span>
          </div>
        )}

        {/* Kartu Saldo & Target Sembako */}
        <section className="rounded-3xl bg-gradient-to-br from-emerald-700 via-emerald-600 to-teal-700 p-6 text-white shadow-md">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <p className="text-xs font-medium uppercase tracking-wider text-emerald-100">
                Portal Warga • {profile?.wallet_code ?? 'DEMO'}
              </p>
              <h1 className="mt-1 text-xl font-bold sm:text-2xl">
                Halo, {profile?.full_name ?? 'Warga SirkulaPay'}
              </h1>
            </div>
            <button
              type="button"
              onClick={loadData}
              className="inline-flex items-center gap-1.5 rounded-xl bg-white/15 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-white/25"
            >
              <RefreshIcon className="h-3.5 w-3.5" />
              Segarkan
            </button>
          </div>

          <div className="mt-5 grid gap-5 md:grid-cols-2 md:items-end">
            <div>
              <p className="text-xs text-emerald-100">Saldo Poin Tersedia</p>
              <p className="mt-1 text-4xl font-extrabold tracking-tight tabular-nums">
                {loading ? '...' : formatPoints(balance)}
                <span className="ml-2 text-lg font-semibold text-emerald-100">
                  poin
                </span>
              </p>
            </div>

            <div className="rounded-2xl bg-white/10 p-4 backdrop-blur">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-white">
                  Target: {profile?.saving_goal_label ?? 'Paket Sembako Bulanan'}
                </span>
                <span className="font-bold tabular-nums">{goalPct}%</span>
              </div>
              <div className="mt-2 h-2.5 overflow-hidden rounded-full bg-emerald-950/30">
                <div
                  className="h-full rounded-full bg-amber-300 transition-all duration-500"
                  style={{ width: `${goalPct}%` }}
                />
              </div>
              <p className="mt-2 text-[11px] text-emerald-50/90 tabular-nums">
                {balance >= goalPoints
                  ? 'Target tercapai! Poin kamu sudah cukup untuk ditukar.'
                  : `${formatPoints(balance)} / ${formatPoints(
                      goalPoints
                    )} poin (kurang ${formatPoints(goalPoints - balance)} poin)`}
              </p>
            </div>
          </div>
        </section>

        {/* Tab Navigasi */}
        <div className="mt-6 flex gap-2 overflow-x-auto pb-1">
          {[
            { id: 'DEPOSIT', label: 'Setor Botol AI', badge: null },
            { id: 'CATALOG', label: 'Tukar Poin', badge: null },
            {
              id: 'VOUCHERS',
              label: 'Voucher Saya',
              badge: activeVouchers.length || null,
            },
            { id: 'HISTORY', label: 'Riwayat & Mutasi', badge: null },
          ].map((item) => {
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id as WargaTab)}
                className={`inline-flex shrink-0 items-center gap-2 rounded-xl px-4 py-2.5 text-sm font-semibold transition ${
                  active
                    ? 'bg-emerald-600 text-white shadow-sm'
                    : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                <span>{item.label}</span>
                {item.badge !== null && (
                  <span
                    className={`rounded-full px-1.5 py-0.5 text-[11px] font-bold tabular-nums ${
                      active
                        ? 'bg-white text-emerald-700'
                        : 'bg-sky-100 text-sky-700'
                    }`}
                  >
                    {item.badge}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {/* Tab 1: Setor Botol AI */}
        {tab === 'DEPOSIT' && (
          <div className="mt-5 grid gap-5 lg:grid-cols-3">
            <div className="space-y-5 lg:col-span-2">
              <form
                onSubmit={handleSubmitDeposit}
                className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-base font-bold text-slate-900">
                      Unggah Foto Setoran Plastik
                    </h2>
                    <p className="text-xs text-slate-500">
                      AI mendeteksi jenis plastik (HDPE/PET/LDPE), estimasi
                      berat, dan anomali foto secara otomatis.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={handleLoadSample}
                    className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-700 transition hover:bg-emerald-100"
                  >
                    Pakai Foto Contoh
                  </button>
                </div>

                <div className="mt-4">
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={(e) =>
                      handleSelectFile(e.target.files?.[0] ?? null)
                    }
                  />

                  {previewUrl ? (
                    <div className="relative overflow-hidden rounded-2xl border border-slate-200 bg-slate-100">
                      <img
                        src={previewUrl}
                        alt="Preview setoran"
                        className="max-h-72 w-full object-contain"
                      />
                      <button
                        type="button"
                        onClick={() => fileInputRef.current?.click()}
                        className="absolute bottom-3 right-3 rounded-lg bg-slate-900/80 px-3 py-1.5 text-xs font-semibold text-white backdrop-blur hover:bg-slate-900"
                      >
                        Ganti Foto
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="flex w-full flex-col items-center justify-center rounded-2xl border-2 border-dashed border-slate-300 bg-slate-50 px-6 py-10 text-center transition hover:border-emerald-400 hover:bg-emerald-50/40"
                    >
                      <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-emerald-100 text-emerald-700">
                        <CameraIcon className="h-6 w-6" />
                      </span>
                      <p className="mt-3 text-sm font-semibold text-slate-800">
                        Klik untuk memilih atau memotret botol plastik
                      </p>
                      <p className="mt-1 text-xs text-slate-500">
                        JPG, PNG, atau WEBP • Pastikan foto terang dan jelas
                      </p>
                    </button>
                  )}
                </div>

                <div className="mt-4">
                  <label
                    htmlFor="user-note"
                    className="block text-xs font-semibold text-slate-700"
                  >
                    Catatan Warga (Opsional)
                  </label>
                  <input
                    id="user-note"
                    type="text"
                    value={userNote}
                    onChange={(e) => setUserNote(e.target.value)}
                    placeholder="Contoh: 2 botol deterjen sudah dicuci bersih"
                    className="mt-1.5 w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm outline-none transition focus:border-emerald-500 focus:ring-2 focus:ring-emerald-100"
                  />
                </div>

                {depositError && (
                  <div className="mt-4 flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800">
                    <AlertTriangleIcon className="mt-0.5 h-4 w-4" />
                    <span>{depositError}</span>
                  </div>
                )}

                <button
                  type="submit"
                  disabled={submittingDeposit || !file}
                  className="mt-5 inline-flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 px-5 py-3 text-sm font-bold text-white shadow-sm transition hover:bg-emerald-700 disabled:cursor-not-allowed disabled:bg-slate-300"
                >
                  {submittingDeposit ? (
                    <>
                      <LoaderIcon className="h-4 w-4" />
                      Agen AI sedang menganalisis foto & mengecek anomali...
                    </>
                  ) : (
                    <>
                      <SparklesIcon className="h-4 w-4" />
                      Analisis dengan Agen AI & Kirim Draf
                    </>
                  )}
                </button>
              </form>

              {depositResult && (
                <div className="space-y-4 rounded-2xl border border-emerald-200 bg-white p-5 shadow-sm sm:p-6">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      {depositResult.anomalyFlag ? (
                        <AlertTriangleIcon className="h-5 w-5 text-amber-600" />
                      ) : (
                        <CheckCircleIcon className="h-5 w-5 text-emerald-600" />
                      )}
                      <h3 className="text-base font-bold text-slate-900">
                        Draf Setoran Berhasil Dibuat
                      </h3>
                    </div>
                    <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-600 tabular-nums">
                      {depositResult.durationSec} dtk
                    </span>
                  </div>

                  <div className="flex flex-wrap gap-2">
                    <span
                      className={`rounded-full border px-2.5 py-0.5 text-xs font-semibold ${getPlasticBadgeClass(
                        depositResult.detectedType
                      )}`}
                    >
                      {depositResult.detectedType}
                    </span>
                    <span className="rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-xs font-semibold text-emerald-700 tabular-nums">
                      Proyeksi +{formatPoints(depositResult.awardedPoints)} poin
                    </span>
                    <span
                      className={`rounded-full border px-2.5 py-0.5 text-xs font-semibold ${
                        depositResult.anomalyFlag
                          ? 'border-amber-200 bg-amber-50 text-amber-800'
                          : 'border-emerald-200 bg-emerald-50 text-emerald-700'
                      }`}
                    >
                      {depositResult.anomalyFlag
                        ? 'Ditandai Anomali (Cek Pengurus)'
                        : 'Status: Aman / Menunggu Verifikasi'}
                    </span>
                  </div>

                  <div className="rounded-xl bg-slate-50 p-4">
                    <MarkdownLite content={depositResult.summary} />
                  </div>

                  <AgentTraceViewer steps={depositResult.steps} />
                </div>
              )}
            </div>

            {/* Sidebar Referensi Tarif */}
            <aside className="space-y-4">
              <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
                <h3 className="text-sm font-bold text-slate-900">
                  Tarif Poin Plastik BUMDes
                </h3>
                <p className="mt-1 text-xs text-slate-500">
                  Poin dihitung server berdasarkan estimasi berat (kg) &
                  dikonfirmasi pengurus saat penimbangan.
                </p>
                <div className="mt-4 space-y-2.5">
                  {(data?.plastic_rates ?? []).map((rate) => (
                    <div
                      key={rate.id}
                      className="rounded-xl border border-slate-100 bg-slate-50 p-3"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span
                          className={`rounded-md border px-2 py-0.5 text-xs font-bold ${getPlasticBadgeClass(
                            rate.code
                          )}`}
                        >
                          {rate.code}
                        </span>
                        <span className="text-sm font-extrabold text-emerald-700 tabular-nums">
                          {formatPoints(rate.points_per_kg)} poin/kg
                        </span>
                      </div>
                      <p className="mt-1.5 text-xs text-slate-600">
                        {rate.label}
                      </p>
                    </div>
                  ))}
                </div>
              </div>
            </aside>
          </div>
        )}

        {/* Tab 2: Tukar Poin */}
        {tab === 'CATALOG' && (
          <div className="mt-5">
            <div className="mb-4 flex flex-wrap gap-2">
              {categories.map((cat) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setCategoryFilter(cat)}
                  className={`rounded-full px-3.5 py-1.5 text-xs font-semibold transition ${
                    categoryFilter === cat
                      ? 'bg-slate-900 text-white'
                      : 'border border-slate-200 bg-white text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  {cat === 'SEMUA' ? 'Semua Kategori' : cat}
                </button>
              ))}
            </div>

            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {filteredProducts.map((product) => {
                const canAfford = balance >= product.point_price;
                const outOfStock = product.stock_available <= 0;
                return (
                  <div
                    key={product.id}
                    className="flex flex-col justify-between rounded-2xl border border-slate-200 bg-white p-5 shadow-sm transition hover:border-emerald-300"
                  >
                    <div>
                      <div className="flex items-start justify-between gap-2">
                        <span className="rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600">
                          {product.category}
                        </span>
                        <span className="text-xs text-slate-500 tabular-nums">
                          Stok: {product.stock_available}
                        </span>
                      </div>
                      <h3 className="mt-3 text-base font-bold text-slate-900">
                        {product.name}
                      </h3>
                      <p className="mt-2 text-xl font-extrabold text-emerald-700 tabular-nums">
                        {formatPoints(product.point_price)}
                        <span className="ml-1 text-xs font-semibold text-slate-500">
                          poin
                        </span>
                      </p>
                      {!canAfford && !outOfStock && (
                        <p className="mt-1 text-xs text-amber-700 tabular-nums">
                          Kurang{' '}
                          {formatPoints(product.point_price - balance)} poin
                        </p>
                      )}
                    </div>

                    <button
                      type="button"
                      disabled={!canAfford || outOfStock}
                      onClick={() => {
                        setRedeemError(null);
                        setRedeemQty(1);
                        setSelectedProduct(product);
                      }}
                      className="mt-5 inline-flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-bold text-white transition hover:bg-emerald-700 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-500"
                    >
                      <GiftIcon className="h-4 w-4" />
                      {outOfStock
                        ? 'Stok Habis'
                        : canAfford
                        ? 'Tukar Jadi Voucher'
                        : 'Poin Belum Cukup'}
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Tab 3: Voucher Saya */}
        {tab === 'VOUCHERS' && (
          <div className="mt-5 space-y-5">
            {latestVoucher && (
              <div className="rounded-2xl border border-emerald-300 bg-emerald-50 p-4 text-sm text-emerald-900">
                <div className="flex items-center gap-2 font-bold">
                  <CheckCircleIcon className="h-5 w-5 text-emerald-600" />
                  Voucher {latestVoucher.voucher_code} berhasil diterbitkan!
                </div>
                <p className="mt-1 text-xs text-emerald-800">
                  Tunjukkan kode di bawah ini ke kasir BUMDes untuk mengambil{' '}
                  {latestVoucher.qty}x {latestVoucher.product?.name ?? 'barang'}.
                </p>
              </div>
            )}

            {wargaRedemptions.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-10 text-center text-sm text-slate-500">
                Belum ada voucher penukaran. Tukarkan poinmu di tab{' '}
                <button
                  type="button"
                  onClick={() => setTab('CATALOG')}
                  className="font-semibold text-emerald-700 underline"
                >
                  Tukar Poin
                </button>
                .
              </div>
            ) : (
              <div className="grid gap-4 md:grid-cols-2">
                {wargaRedemptions.map((r) => {
                  const badge = getStatusBadge(r.status);
                  const isReserved = r.status === 'RESERVED';
                  return (
                    <div
                      key={r.id}
                      className={`rounded-2xl border p-5 shadow-sm ${
                        isReserved
                          ? 'border-2 border-dashed border-sky-300 bg-white'
                          : 'border-slate-200 bg-white/80'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-2 text-xs font-semibold text-slate-500">
                          <ReceiptIcon className="h-4 w-4 text-sky-600" />
                          <span>{formatDateTime(r.created_at)}</span>
                        </div>
                        <span
                          className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${badge.cls}`}
                        >
                          {badge.label}
                        </span>
                      </div>

                      <h3 className="mt-3 text-base font-bold text-slate-900">
                        {r.qty}× {r.product?.name ?? 'Produk BUMDes'}
                      </h3>
                      <p className="text-xs font-medium text-slate-500 tabular-nums">
                        Total ditahan: {formatPoints(r.total_points)} poin
                      </p>

                      <div className="mt-4 flex items-center justify-between gap-3 rounded-xl bg-slate-900 px-4 py-3 text-white">
                        <div>
                          <p className="text-[10px] uppercase tracking-wider text-slate-400">
                            Kode Voucher Kasir
                          </p>
                          <p className="font-mono text-lg font-extrabold tracking-widest">
                            {r.voucher_code}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleCopyVoucher(r.voucher_code)}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-white/15 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-white/25"
                        >
                          <CopyIcon className="h-3.5 w-3.5" />
                          {copiedCode === r.voucher_code ? 'Disalin!' : 'Salin'}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* Tab 4: Riwayat & Mutasi */}
        {tab === 'HISTORY' && (
          <div className="mt-5 grid gap-5 lg:grid-cols-2">
            <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
              <h2 className="text-base font-bold text-slate-900">
                Riwayat Setoran Botol ({wargaDeposits.length})
              </h2>
              <div className="mt-4 space-y-3">
                {wargaDeposits.length === 0 && (
                  <p className="text-sm text-slate-500">
                    Belum ada setoran tercatat.
                  </p>
                )}
                {wargaDeposits.map((d) => {
                  const badge = getStatusBadge(d.status);
                  return (
                    <div
                      key={d.id}
                      className="flex gap-3 rounded-xl border border-slate-100 bg-slate-50 p-3"
                    >
                      <img
                        src={d.image_url}
                        alt="Setoran plastik"
                        className="h-16 w-16 shrink-0 rounded-lg border border-slate-200 object-cover bg-white"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span
                            className={`rounded-md border px-2 py-0.5 text-[11px] font-bold ${getPlasticBadgeClass(
                              d.detected_type
                            )}`}
                          >
                            {d.detected_type ?? 'UNKNOWN'}
                          </span>
                          <span
                            className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold ${badge.cls}`}
                          >
                            {badge.label}
                          </span>
                        </div>
                        <p className="mt-1 text-xs text-slate-600 tabular-nums">
                          {d.estimated_qty} unit •{' '}
                          {formatWeight(d.estimated_weight_kg)} •{' '}
                          <strong className="text-emerald-700">
                            {formatPoints(d.awarded_points)} poin
                          </strong>
                        </p>
                        {d.review_note && (
                          <p className="mt-1 text-[11px] text-slate-500">
                            Catatan pengurus: {d.review_note}
                          </p>
                        )}
                        <p className="mt-0.5 text-[11px] text-slate-400">
                          {formatDateTime(d.created_at)}
                        </p>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>

            <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
              <h2 className="text-base font-bold text-slate-900">
                Mutasi Buku Besar Poin
              </h2>
              <div className="mt-4 divide-y divide-slate-100">
                {(data?.ledger ?? []).length === 0 && (
                  <p className="text-sm text-slate-500">Belum ada transaksi.</p>
                )}
                {(data?.ledger ?? []).map((tx) => {
                  const isPositive = tx.delta >= 0;
                  return (
                    <div
                      key={tx.id}
                      className="flex items-start justify-between gap-3 py-3"
                    >
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-slate-800">
                          {tx.tx_type}
                        </p>
                        <p className="mt-0.5 text-xs text-slate-500">
                          {tx.note || '-'}
                        </p>
                        <p className="mt-0.5 text-[11px] text-slate-400">
                          {formatDateTime(tx.created_at)}
                        </p>
                      </div>
                      <span
                        className={`shrink-0 text-sm font-extrabold tabular-nums ${
                          isPositive ? 'text-emerald-700' : 'text-rose-600'
                        }`}
                      >
                        {isPositive ? '+' : ''}
                        {formatPoints(tx.delta)}
                      </span>
                    </div>
                  );
                })}
              </div>
            </section>
          </div>
        )}
      </main>

      {/* Modal Konfirmasi Penukaran */}
      {selectedProduct && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-xl">
            <h3 className="text-lg font-bold text-slate-900">
              Konfirmasi Penukaran Poin
            </h3>
            <p className="mt-1 text-sm text-slate-600">
              {selectedProduct.name}
            </p>

            <div className="mt-4 flex items-center justify-between rounded-xl bg-slate-50 p-3">
              <span className="text-xs font-semibold text-slate-600">
                Jumlah Unit
              </span>
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => setRedeemQty((q) => Math.max(1, q - 1))}
                  className="flex h-8 w-8 items-center justify-center rounded-lg border border-slate-300 bg-white font-bold text-slate-700 hover:bg-slate-100"
                >
                  -
                </button>
                <span className="w-6 text-center text-sm font-bold tabular-nums">
                  {redeemQty}
                </span>
                <button
                  type="button"
                  onClick={() =>
                    setRedeemQty((q) =>
                      Math.min(selectedProduct.stock_available, q + 1)
                    )
                  }
                  className="flex h-8 w-8 items-center justify-center rounded-lg border border-slate-300 bg-white font-bold text-slate-700 hover:bg-slate-100"
                >
                  +
                </button>
              </div>
            </div>

            <div className="mt-4 space-y-1.5 text-sm tabular-nums">
              <div className="flex justify-between text-slate-600">
                <span>Total Poin</span>
                <strong className="text-slate-900">
                  {formatPoints(selectedProduct.point_price * redeemQty)} poin
                </strong>
              </div>
              <div className="flex justify-between text-slate-600">
                <span>Sisa Saldo Setelah Ditukar</span>
                <strong
                  className={
                    balance - selectedProduct.point_price * redeemQty < 0
                      ? 'text-rose-600'
                      : 'text-emerald-700'
                  }
                >
                  {formatPoints(
                    balance - selectedProduct.point_price * redeemQty
                  )}{' '}
                  poin
                </strong>
              </div>
            </div>

            {redeemError && (
              <p className="mt-3 rounded-lg border border-rose-200 bg-rose-50 p-2.5 text-xs text-rose-700">
                {redeemError}
              </p>
            )}

            <div className="mt-6 flex gap-2.5">
              <button
                type="button"
                onClick={() => setSelectedProduct(null)}
                className="flex-1 rounded-xl border border-slate-300 px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50"
              >
                Batal
              </button>
              <button
                type="button"
                disabled={
                  submittingRedeem ||
                  balance < selectedProduct.point_price * redeemQty
                }
                onClick={handleConfirmRedeem}
                className="flex-1 inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-bold text-white hover:bg-emerald-700 disabled:bg-slate-300"
              >
                {submittingRedeem && <LoaderIcon className="h-4 w-4" />}
                Terbitkan Voucher
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}