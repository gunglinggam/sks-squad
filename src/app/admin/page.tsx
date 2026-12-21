'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Navbar } from '@/components/Navbar';
import { AgentTraceViewer } from '@/components/AgentTraceViewer';
import { MarkdownLite } from '@/components/MarkdownLite';
import {
  AlertTriangleIcon,
  CheckCircleIcon,
  LoaderIcon,
  RefreshIcon,
  ShieldCheckIcon,
  SparklesIcon,
  TruckIcon,
  XCircleIcon,
} from '@/components/Icons';
import {
  formatDateTime,
  formatPoints,
  formatRupiah,
  formatWeight,
  getPlasticBadgeClass,
  getStatusBadge,
  type AgentRunRecord,
  type AgentStep,
  type DepositRecord,
  type OverviewPayload,
} from '@/lib/format';

type AdminTab = 'DEPOSITS' | 'VOUCHERS' | 'WAREHOUSE' | 'LOGS';
type DepositFilter = 'PENDING_REVIEW' | 'ANOMALY' | 'ALL' | 'APPROVED' | 'REJECTED';

interface FlashMessage {
  type: 'success' | 'error';
  text: string;
}

export default function AdminPage() {
  const [tab, setTab] = useState<AdminTab>('DEPOSITS');
  const [data, setData] = useState<OverviewPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [flash, setFlash] = useState<FlashMessage | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  // Setoran HITL
  const [depositFilter, setDepositFilter] =
    useState<DepositFilter>('PENDING_REVIEW');
  const [reviewNotes, setReviewNotes] = useState<Record<string, string>>({});
  const [lightboxImg, setLightboxImg] = useState<string | null>(null);
  const [traceModal, setTraceModal] = useState<{
    title: string;
    steps: AgentStep[];
  } | null>(null);

  // Kasir Voucher
  const [voucherSearch, setVoucherSearch] = useState('');

  // Agen Gudang
  const [warehousePrompt, setWarehousePrompt] = useState('');
  const [runningWarehouse, setRunningWarehouse] = useState(false);
  const [warehouseResult, setWarehouseResult] = useState<{
    summary: string;
    durationSec: string;
    steps: AgentStep[];
    draftCount: number;
  } | null>(null);

  // Audit Trail
  const [logScope, setLogScope] = useState<'ALL' | 'DEPOSIT' | 'WAREHOUSE'>('ALL');
  const [expandedRunId, setExpandedRunId] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    try {
      const res = await fetch('/api/overview', { cache: 'no-store' });
      const json = (await res.json()) as OverviewPayload;
      if (!res.ok || !json.ok) {
        throw new Error(json.error || 'Gagal memuat data dasbor BUMDes.');
      }
      setData(json);
    } catch (err) {
      setFlash({
        type: 'error',
        text: err instanceof Error ? err.message : 'Gagal memuat data.',
      });
    } finally {
      setLoading(false);
    }
  }, []);

useEffect(() => {
    let active = true;

    fetch('/api/overview', { cache: 'no-store' })
      .then(async (res) => {
        const json = (await res.json()) as OverviewPayload;
        if (!res.ok || !json.ok) {
          throw new Error(json.error || 'Gagal memuat data dasbor BUMDes.');
        }
        return json;
      })
      .then((json) => {
        if (!active) return;
        setData(json);
      })
      .catch((err) => {
        if (!active) return;
        setFlash({
          type: 'error',
          text: err instanceof Error ? err.message : 'Gagal memuat data.',
        });
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, []);

  function findAgentRunForDeposit(d: DepositRecord): AgentRunRecord | null {
    const runs = data?.agent_runs ?? [];
    if (d.ai_result?.agent_run_id) {
      const byId = runs.find((r) => r.id === d.ai_result?.agent_run_id);
      if (byId) return byId;
    }
    return runs.find((r) => r.related_ref_id === d.id) ?? null;
  }

  async function handleDepositDecision(
    depositId: string,
    action: 'APPROVE' | 'REJECT'
  ) {
    setBusyId(depositId);
    setFlash(null);
    try {
      const res = await fetch(`/api/approvals/${depositId}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          entity_type: 'DEPOSIT',
          action,
          review_note:
            reviewNotes[depositId]?.trim() ||
            (action === 'APPROVE'
              ? 'Sesuai verifikasi timbangan BUMDes'
              : 'Ditolak oleh pengurus BUMDes'),
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) {
        throw new Error(json.error || 'Gagal memproses persetujuan.');
      }
      setFlash({
        type: 'success',
        text:
          action === 'APPROVE'
            ? `Setoran disetujui (+${formatPoints(
                json.credited_points ?? 0
              )} poin). Saldo warga terbaru: ${formatPoints(
                json.new_balance ?? 0
              )} poin.`
            : 'Setoran ditolak. Saldo warga tidak berubah.',
      });
      await loadData();
    } catch (err) {
      setFlash({
        type: 'error',
        text: err instanceof Error ? err.message : 'Gagal memproses setoran.',
      });
    } finally {
      setBusyId(null);
    }
  }

  async function handleVoucherAction(
    redemptionId: string,
    action: 'COMPLETE' | 'CANCEL'
  ) {
    setBusyId(redemptionId);
    setFlash(null);
    try {
      const res = await fetch(`/api/redemptions/${redemptionId}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action,
          note:
            action === 'COMPLETE'
              ? 'Barang diserahkan ke warga di kasir BUMDes'
              : 'Voucher dibatalkan oleh kasir, poin dikembalikan',
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) {
        throw new Error(json.error || 'Gagal memproses voucher.');
      }
      setFlash({
        type: 'success',
        text:
          action === 'COMPLETE'
            ? `Voucher ${json.redemption?.voucher_code} selesai diverifikasi.`
            : `Voucher ${json.redemption?.voucher_code} dibatalkan. Saldo warga kembali ${formatPoints(
                json.new_balance ?? 0
              )} poin.`,
      });
      await loadData();
    } catch (err) {
      setFlash({
        type: 'error',
        text: err instanceof Error ? err.message : 'Gagal memproses voucher.',
      });
    } finally {
      setBusyId(null);
    }
  }

  async function handleRunWarehouseAgent() {
    setRunningWarehouse(true);
    setFlash(null);
    setWarehouseResult(null);
    const t0 = Date.now();
    try {
      const res = await fetch('/api/warehouse/plan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          warehousePrompt.trim() ? { prompt: warehousePrompt.trim() } : {}
        ),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) {
        throw new Error(json.error || 'Gagal menjalankan agen gudang.');
      }
      const draftedCount = Array.isArray(json.drafted_orders)
        ? json.drafted_orders.length
        : 0;
      setWarehouseResult({
        summary: json.summary,
        durationSec: ((Date.now() - t0) / 1000).toFixed(1),
        steps: json.steps ?? [],
        draftCount: draftedCount,
      });
      setFlash({
        type: 'success',
        text:
          draftedCount > 0
            ? `Agen selesai dalam ${((Date.now() - t0) / 1000).toFixed(
                1
              )} dtk dan membuat ${draftedCount} draf PO baru.`
            : 'Audit gudang selesai. Tidak ada draf PO baru yang dibuat.',
      });
      await loadData();
    } catch (err) {
      setFlash({
        type: 'error',
        text:
          err instanceof Error
            ? err.message
            : 'Terjadi kesalahan pada agen gudang.',
      });
    } finally {
      setRunningWarehouse(false);
    }
  }

  async function handleOrderDecision(
    orderId: string,
    action: 'APPROVE' | 'REJECT'
  ) {
    setBusyId(orderId);
    setFlash(null);
    try {
      const res = await fetch(`/api/approvals/${orderId}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          entity_type: 'COLLECTOR_ORDER',
          action,
          review_note:
            action === 'APPROVE'
              ? 'Disetujui pengurus untuk penjemputan pengepul'
              : 'Draf PO ditolak pengurus',
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) {
        throw new Error(json.error || 'Gagal memproses PO.');
      }
      setFlash({
        type: 'success',
        text:
          action === 'APPROVE'
            ? 'PO disetujui & dijadwalkan untuk pengiriman ke pengepul.'
            : 'Draf PO ditolak. Stok kembali bebas untuk perencanaan ulang.',
      });
      await loadData();
    } catch (err) {
      setFlash({
        type: 'error',
        text: err instanceof Error ? err.message : 'Gagal memproses PO.',
      });
    } finally {
      setBusyId(null);
    }
  }

  const pendingDeposits = useMemo(
    () => (data?.deposits ?? []).filter((d) => d.status === 'PENDING_REVIEW'),
    [data]
  );
  const anomalyCount = useMemo(
    () => pendingDeposits.filter((d) => d.anomaly_flag).length,
    [pendingDeposits]
  );
  const filteredDeposits = useMemo(() => {
    const list = data?.deposits ?? [];
    if (depositFilter === 'ALL') return list;
    if (depositFilter === 'ANOMALY') return list.filter((d) => d.anomaly_flag);
    return list.filter((d) => d.status === depositFilter);
  }, [data, depositFilter]);

  const reservedVouchers = useMemo(
    () => (data?.redemptions ?? []).filter((r) => r.status === 'RESERVED'),
    [data]
  );
  const filteredVouchers = useMemo(() => {
    const q = voucherSearch.trim().toLowerCase();
    const list = data?.redemptions ?? [];
    if (!q) return list;
    return list.filter(
      (r) =>
        r.voucher_code.toLowerCase().includes(q) ||
        (r.user?.full_name ?? '').toLowerCase().includes(q) ||
        (r.product?.name ?? '').toLowerCase().includes(q)
    );
  }, [data, voucherSearch]);

  const draftOrders = useMemo(
    () =>
      (data?.orders ?? []).filter((o) => o.status === 'DRAFT_PENDING_APPROVAL'),
    [data]
  );
  const draftTotalNet = useMemo(
    () => draftOrders.reduce((acc, o) => acc + Number(o.net_value || 0), 0),
    [draftOrders]
  );
  const totalAvailableKg = useMemo(
    () =>
      (data?.warehouse_summary.breakdown ?? []).reduce(
        (acc, b) => acc + Number(b.available_to_sell_kg || 0),
        0
      ),
    [data]
  );

  const filteredRuns = useMemo(() => {
    const list = data?.agent_runs ?? [];
    if (logScope === 'ALL') return list;
    return list.filter((r) => r.scope === logScope);
  }, [data, logScope]);

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <Navbar />

      <main className="mx-auto max-w-6xl px-4 py-6 sm:px-6 sm:py-8">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-emerald-700">
              <ShieldCheckIcon className="h-4 w-4" />
              Gerbang Verifikasi Human-in-the-Loop
            </p>
            <h1 className="mt-0.5 text-2xl font-extrabold tracking-tight text-slate-900">
              Dasbor Pengurus BUMDes
            </h1>
          </div>
          <button
            type="button"
            onClick={loadData}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 shadow-sm hover:bg-slate-50"
          >
            <RefreshIcon className="h-3.5 w-3.5" />
            Muat Ulang Data
          </button>
        </div>

        {flash && (
          <div
            className={`mt-4 flex items-start justify-between gap-3 rounded-xl border p-3.5 text-sm ${
              flash.type === 'success'
                ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                : 'border-rose-200 bg-rose-50 text-rose-800'
            }`}
          >
            <div className="flex items-start gap-2">
              {flash.type === 'success' ? (
                <CheckCircleIcon className="mt-0.5 h-4 w-4 text-emerald-600" />
              ) : (
                <AlertTriangleIcon className="mt-0.5 h-4 w-4 text-rose-600" />
              )}
              <span>{flash.text}</span>
            </div>
            <button
              type="button"
              onClick={() => setFlash(null)}
              className="text-xs font-bold opacity-60 hover:opacity-100"
            >
              Tutup
            </button>
          </div>
        )}

        {/* KPI Cards */}
        <section className="mt-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <p className="text-xs font-medium text-slate-500">
              Setoran Menunggu HITL
            </p>
            <p className="mt-1 text-3xl font-extrabold text-amber-600 tabular-nums">
              {loading ? '...' : pendingDeposits.length}
            </p>
            <p className="mt-1 text-xs text-slate-500">
              {anomalyCount} perlu perhatian anomali
            </p>
          </div>
          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <p className="text-xs font-medium text-slate-500">
              Voucher Menunggu Kasir
            </p>
            <p className="mt-1 text-3xl font-extrabold text-sky-700 tabular-nums">
              {loading ? '...' : reservedVouchers.length}
            </p>
            <p className="mt-1 text-xs text-slate-500">
              Stok produk tereservasi otomatis
            </p>
          </div>
          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <p className="text-xs font-medium text-slate-500">
              Stok Gudang Siap Jual
            </p>
            <p className="mt-1 text-3xl font-extrabold text-emerald-700 tabular-nums">
              {loading ? '...' : formatWeight(totalAvailableKg)}
            </p>
            <p className="mt-1 text-xs text-slate-500">
              Total setoran APPROVED belum terkirim
            </p>
          </div>
          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <p className="text-xs font-medium text-slate-500">
              Draf PO Menunggu Setuju
            </p>
            <p className="mt-1 text-3xl font-extrabold text-slate-900 tabular-nums">
              {loading ? '...' : draftOrders.length}
            </p>
            <p className="mt-1 text-xs font-semibold text-emerald-700 tabular-nums">
              Proyeksi bersih {formatRupiah(draftTotalNet)}
            </p>
          </div>
        </section>

        {/* Tab Navigasi */}
        <div className="mt-6 flex gap-2 overflow-x-auto pb-1">
          {[
            {
              id: 'DEPOSITS',
              label: 'Antrean Setoran',
              badge: pendingDeposits.length || null,
            },
            {
              id: 'VOUCHERS',
              label: 'Kasir Voucher',
              badge: reservedVouchers.length || null,
            },
            {
              id: 'WAREHOUSE',
              label: 'Gudang & Agen Pengepul',
              badge: draftOrders.length || null,
            },
            { id: 'LOGS', label: 'Audit Trail Agen AI', badge: null },
          ].map((item) => {
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id as AdminTab)}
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
                        : 'bg-amber-100 text-amber-800'
                    }`}
                  >
                    {item.badge}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {/* Tab 1: Antrean Setoran (HITL) */}
        {tab === 'DEPOSITS' && (
          <div className="mt-5 space-y-4">
            <div className="flex flex-wrap gap-2">
              {[
                { id: 'PENDING_REVIEW', label: 'Menunggu Verifikasi' },
                { id: 'ANOMALY', label: 'Hanya Anomali' },
                { id: 'APPROVED', label: 'Disetujui' },
                { id: 'REJECTED', label: 'Ditolak' },
                { id: 'ALL', label: 'Semua' },
              ].map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setDepositFilter(f.id as DepositFilter)}
                  className={`rounded-full px-3.5 py-1.5 text-xs font-semibold transition ${
                    depositFilter === f.id
                      ? 'bg-slate-900 text-white'
                      : 'border border-slate-200 bg-white text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>

            {filteredDeposits.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-10 text-center text-sm text-slate-500">
                Tidak ada setoran pada filter ini.
              </div>
            ) : (
              <div className="space-y-4">
                {filteredDeposits.map((d) => {
                  const badge = getStatusBadge(d.status);
                  const linkedRun = findAgentRunForDeposit(d);
                  const confPct = Math.round(Number(d.ai_confidence ?? 0) * 100);
                  const isPending = d.status === 'PENDING_REVIEW';
                  const isBusy = busyId === d.id;

                  return (
                    <article
                      key={d.id}
                      className={`rounded-2xl border bg-white p-5 shadow-sm ${
                        d.anomaly_flag && isPending
                          ? 'border-amber-300 ring-1 ring-amber-200'
                          : 'border-slate-200'
                      }`}
                    >
                      <div className="grid gap-5 md:grid-cols-[180px_1fr]">
                        <div>
                          <button
                            type="button"
                            onClick={() => setLightboxImg(d.image_url)}
                            className="group relative block w-full overflow-hidden rounded-xl border border-slate-200 bg-slate-100"
                          >
                            <img
                              src={d.image_url}
                              alt="Foto setoran"
                              className="h-44 w-full object-cover transition group-hover:scale-105 md:h-40"
                            />
                            <span className="absolute bottom-2 right-2 rounded bg-slate-900/75 px-2 py-0.5 text-[10px] font-semibold text-white">
                              Perbesar
                            </span>
                          </button>
                          <p className="mt-2 truncate font-mono text-[10px] text-slate-400">
                            SHA256: {d.image_hash.slice(0, 12)}...
                          </p>
                        </div>

                        <div className="min-w-0 space-y-3">
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <div>
                              <h3 className="text-base font-bold text-slate-900">
                                {d.user?.full_name ?? 'Warga'}{' '}
                                <span className="font-mono text-xs font-medium text-slate-500">
                                  ({d.user?.wallet_code ?? '-'})
                                </span>
                              </h3>
                              <p className="text-xs text-slate-500">
                                {formatDateTime(d.created_at)}
                              </p>
                            </div>
                            <div className="flex flex-wrap gap-1.5">
                              <span
                                className={`rounded-full border px-2.5 py-0.5 text-xs font-semibold ${getPlasticBadgeClass(
                                  d.detected_type
                                )}`}
                              >
                                {d.detected_type ?? 'UNKNOWN'}
                              </span>
                              <span
                                className={`rounded-full border px-2.5 py-0.5 text-xs font-semibold ${badge.cls}`}
                              >
                                {badge.label}
                              </span>
                            </div>
                          </div>

                          <div className="grid grid-cols-2 gap-3 rounded-xl bg-slate-50 p-3 text-xs sm:grid-cols-4">
                            <div>
                              <p className="text-slate-500">Jumlah</p>
                              <p className="font-bold text-slate-900 tabular-nums">
                                {d.estimated_qty} unit
                              </p>
                            </div>
                            <div>
                              <p className="text-slate-500">Estimasi Berat</p>
                              <p className="font-bold text-slate-900 tabular-nums">
                                {formatWeight(d.estimated_weight_kg)}
                              </p>
                            </div>
                            <div>
                              <p className="text-slate-500">Keyakinan AI</p>
                              <p
                                className={`font-bold tabular-nums ${
                                  confPct >= 75
                                    ? 'text-emerald-700'
                                    : 'text-amber-700'
                                }`}
                              >
                                {confPct}%
                              </p>
                            </div>
                            <div>
                              <p className="text-slate-500">Proyeksi Poin</p>
                              <p className="font-extrabold text-emerald-700 tabular-nums">
                                {formatPoints(d.awarded_points)} poin
                              </p>
                            </div>
                          </div>

                          {d.anomaly_flag && (
                            <div className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                              <AlertTriangleIcon className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                              <div>
                                <p className="font-bold">Anomali Terdeteksi</p>
                                <p className="mt-0.5">
                                  {d.anomaly_reason ||
                                    'Perlu pemeriksaan manual oleh pengurus.'}
                                </p>
                              </div>
                            </div>
                          )}

                          {d.user_note && (
                            <p className="text-xs text-slate-600">
                              <strong className="text-slate-800">
                                Catatan warga:
                              </strong>{' '}
                              {d.user_note}
                            </p>
                          )}

                          {d.review_note && !isPending && (
                            <p className="text-xs text-slate-600">
                              <strong className="text-slate-800">
                                Catatan verifikasi:
                              </strong>{' '}
                              {d.review_note}
                            </p>
                          )}

                          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                            {linkedRun ? (
                              <button
                                type="button"
                                onClick={() =>
                                  setTraceModal({
                                    title: `Jejak Agen Setoran — ${d.id.slice(
                                      0,
                                      8
                                    )}`,
                                    steps: linkedRun.steps ?? [],
                                  })
                                }
                                className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700 hover:underline"
                              >
                                <SparklesIcon className="h-3.5 w-3.5" />
                                Lihat Jejak Agen AI ({linkedRun.steps.length}{' '}
                                langkah)
                              </button>
                            ) : (
                              <span />
                            )}
                          </div>

                          {isPending && (
                            <div className="flex flex-col gap-2.5 border-t border-slate-100 pt-3 sm:flex-row">
                              <input
                                type="text"
                                value={reviewNotes[d.id] ?? ''}
                                onChange={(e) =>
                                  setReviewNotes((prev) => ({
                                    ...prev,
                                    [d.id]: e.target.value,
                                  }))
                                }
                                placeholder="Catatan pengurus (mis. Berat sesuai timbangan)"
                                className="flex-1 rounded-xl border border-slate-300 px-3 py-2 text-xs outline-none focus:border-emerald-500"
                              />
                              <div className="flex gap-2">
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() =>
                                    handleDepositDecision(d.id, 'REJECT')
                                  }
                                  className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2 text-xs font-bold text-rose-700 transition hover:bg-rose-100 disabled:opacity-50"
                                >
                                  <XCircleIcon className="h-4 w-4" />
                                  Tolak
                                </button>
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() =>
                                    handleDepositDecision(d.id, 'APPROVE')
                                  }
                                  className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-bold text-white transition hover:bg-emerald-700 disabled:opacity-50"
                                >
                                  {isBusy ? (
                                    <LoaderIcon className="h-4 w-4" />
                                  ) : (
                                    <CheckCircleIcon className="h-4 w-4" />
                                  )}
                                  Setujui & Kredit Poin
                                </button>
                              </div>
                            </div>
                          )}
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* Tab 2: Kasir Voucher */}
        {tab === 'VOUCHERS' && (
          <div className="mt-5 space-y-4">
            <input
              type="text"
              value={voucherSearch}
              onChange={(e) => setVoucherSearch(e.target.value)}
              placeholder="Cari kode voucher (SP-XXXX-XXXX), nama warga, atau nama produk..."
              className="w-full rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm shadow-sm outline-none focus:border-emerald-500"
            />

            {filteredVouchers.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-10 text-center text-sm text-slate-500">
                Tidak ada voucher yang cocok dengan pencarian.
              </div>
            ) : (
              <div className="grid gap-4 md:grid-cols-2">
                {filteredVouchers.map((r) => {
                  const badge = getStatusBadge(r.status);
                  const isReserved = r.status === 'RESERVED';
                  const isBusy = busyId === r.id;
                  return (
                    <div
                      key={r.id}
                      className={`rounded-2xl border bg-white p-5 shadow-sm ${
                        isReserved ? 'border-sky-300' : 'border-slate-200'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <span className="font-mono text-lg font-extrabold tracking-wider text-slate-900">
                          {r.voucher_code}
                        </span>
                        <span
                          className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${badge.cls}`}
                        >
                          {badge.label}
                        </span>
                      </div>
                      <p className="mt-2 text-sm font-bold text-slate-800">
                        {r.qty}× {r.product?.name ?? 'Produk BUMDes'}
                      </p>
                      <p className="mt-0.5 text-xs text-slate-500 tabular-nums">
                        {r.user?.full_name ?? 'Warga'} •{' '}
                        {formatPoints(r.total_points)} poin •{' '}
                        {formatDateTime(r.created_at)}
                      </p>

                      {isReserved && (
                        <div className="mt-4 flex gap-2">
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleVoucherAction(r.id, 'CANCEL')}
                            className="flex-1 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-bold text-rose-700 hover:bg-rose-100 disabled:opacity-50"
                          >
                            Batal & Refund
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleVoucherAction(r.id, 'COMPLETE')}
                            className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-3 py-2 text-xs font-bold text-white hover:bg-emerald-700 disabled:opacity-50"
                          >
                            {isBusy && <LoaderIcon className="h-3.5 w-3.5" />}
                            Selesaikan (Diambil)
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* Tab 3: Gudang & Agen Pengepul */}
        {tab === 'WAREHOUSE' && (
          <div className="mt-5 space-y-6">
            {/* Stok Gudang */}
            <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
              <h2 className="text-base font-bold text-slate-900">
                Ringkasan Stok Gudang Plastik
              </h2>
              <div className="mt-4 overflow-x-auto">
                <table className="w-full min-w-[600px] text-left text-sm">
                  <thead>
                    <tr className="border-b border-slate-200 text-xs font-semibold uppercase tracking-wide text-slate-500">
                      <th className="py-2.5 pr-4">Jenis</th>
                      <th className="px-3 py-2.5 text-right">Disetujui</th>
                      <th className="px-3 py-2.5 text-right">Terkirim</th>
                      <th className="px-3 py-2.5 text-right">Draf PO</th>
                      <th className="px-3 py-2.5 text-right">Siap Jual</th>
                      <th className="py-2.5 pl-3 text-right">Stok Bebas</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 tabular-nums">
                    {(data?.warehouse_summary.breakdown ?? []).map((row) => (
                      <tr key={row.plastic_type}>
                        <td className="py-3 pr-4">
                          <span
                            className={`rounded-md border px-2 py-0.5 text-xs font-bold ${getPlasticBadgeClass(
                              row.plastic_type
                            )}`}
                          >
                            {row.plastic_type}
                          </span>
                        </td>
                        <td className="px-3 py-3 text-right text-slate-700">
                          {formatWeight(row.approved_kg)}
                        </td>
                        <td className="px-3 py-3 text-right text-slate-500">
                          {formatWeight(row.dispatched_kg)}
                        </td>
                        <td className="px-3 py-3 text-right text-amber-700">
                          {formatWeight(row.draft_reserved_kg)}
                        </td>
                        <td className="px-3 py-3 text-right font-semibold text-slate-900">
                          {formatWeight(row.available_to_sell_kg)}
                        </td>
                        <td className="py-3 pl-3 text-right font-extrabold text-emerald-700">
                          {formatWeight(row.unplanned_kg)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>

            {/* Panel Agen AI Penjualan Pengepul */}
            <section className="rounded-2xl border border-emerald-200 bg-white p-5 shadow-sm sm:p-6">
              <div className="flex flex-wrap items-center gap-2">
                <SparklesIcon className="h-5 w-5 text-emerald-600" />
                <h2 className="text-base font-bold text-slate-900">
                  Agen Perencana Penjualan Pengepul (AI)
                </h2>
              </div>
              <p className="mt-1 text-xs text-slate-600">
                Agen membandingkan seluruh pengepul berdasarkan stok bebas,
                ongkos kirim, dan batas minimum angkut, lalu menyusun draf PO
                menunggu persetujuan pengurus.
              </p>

              <div className="mt-3 flex flex-wrap gap-2">
                {[
                  'Audit stok bebas dan buatkan draf PO paling menguntungkan.',
                  'Tahan jenis plastik yang margin bersihnya di bawah Rp2.000.',
                ].map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setWarehousePrompt(preset)}
                    className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100"
                  >
                    {preset}
                  </button>
                ))}
              </div>

              <div className="mt-3 flex flex-col gap-3 sm:flex-row">
                <input
                  type="text"
                  value={warehousePrompt}
                  onChange={(e) => setWarehousePrompt(e.target.value)}
                  placeholder="Instruksi opsional untuk agen gudang..."
                  className="flex-1 rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm outline-none focus:border-emerald-500"
                />
                <button
                  type="button"
                  disabled={runningWarehouse}
                  onClick={handleRunWarehouseAgent}
                  className="inline-flex shrink-0 items-center justify-center gap-2 rounded-xl bg-emerald-600 px-5 py-2.5 text-sm font-bold text-white shadow-sm hover:bg-emerald-700 disabled:bg-slate-300"
                >
                  {runningWarehouse ? (
                    <>
                      <LoaderIcon className="h-4 w-4" />
                      Menganalisis...
                    </>
                  ) : (
                    <>
                      <TruckIcon className="h-4 w-4" />
                      Jalankan Audit & Buat Draf PO
                    </>
                  )}
                </button>
              </div>

              {warehouseResult && (
                <div className="mt-5 space-y-4 border-t border-slate-100 pt-5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-sm font-bold text-slate-900">
                      Hasil Audit Agen ({warehouseResult.draftCount} draf PO
                      baru)
                    </p>
                    <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-600 tabular-nums">
                      {warehouseResult.durationSec} dtk
                    </span>
                  </div>
                  <div className="rounded-xl bg-slate-50 p-4">
                    <MarkdownLite content={warehouseResult.summary} />
                  </div>
                  <AgentTraceViewer steps={warehouseResult.steps} />
                </div>
              )}
            </section>

            {/* Daftar Draf PO & Pengiriman */}
            <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
              <h2 className="text-base font-bold text-slate-900">
                Daftar Draf PO & Pengiriman Pengepul
              </h2>
              <div className="mt-4 space-y-3">
                {(data?.orders ?? []).length === 0 ? (
                  <p className="text-sm text-slate-500">
                    Belum ada PO penjualan pengepul.
                  </p>
                ) : (
                  (data?.orders ?? []).map((o) => {
                    const badge = getStatusBadge(o.status);
                    const isDraft = o.status === 'DRAFT_PENDING_APPROVAL';
                    const isBusy = busyId === o.id;
                    return (
                      <div
                        key={o.id}
                        className={`rounded-xl border p-4 ${
                          isDraft
                            ? 'border-amber-200 bg-amber-50/30'
                            : 'border-slate-200 bg-slate-50/50'
                        }`}
                      >
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div>
                            <div className="flex flex-wrap items-center gap-2">
                              <span
                                className={`rounded-md border px-2 py-0.5 text-xs font-bold ${getPlasticBadgeClass(
                                  o.plastic_type
                                )}`}
                              >
                                {o.plastic_type}
                              </span>
                              <span className="text-sm font-bold text-slate-900">
                                {o.collector?.name ?? 'Pengepul'}
                              </span>
                              <span
                                className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${badge.cls}`}
                              >
                                {badge.label}
                              </span>
                            </div>
                            <p className="mt-1.5 text-xs text-slate-600 tabular-nums">
                              Berat: <strong>{formatWeight(o.total_weight_kg)}</strong>{' '}
                              • Bruto: {formatRupiah(o.gross_value)} • Ongkir:{' '}
                              {formatRupiah(o.shipping_cost)} •{' '}
                              <strong className="text-emerald-700">
                                Bersih: {formatRupiah(o.net_value)}
                              </strong>
                            </p>
                            <p className="mt-0.5 text-[11px] text-slate-400">
                              {formatDateTime(o.created_at)}
                            </p>
                          </div>

                          {isDraft && (
                            <div className="flex gap-2">
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => handleOrderDecision(o.id, 'REJECT')}
                                className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-bold text-rose-700 hover:bg-rose-100 disabled:opacity-50"
                              >
                                Tolak PO
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() =>
                                  handleOrderDecision(o.id, 'APPROVE')
                                }
                                className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-bold text-white hover:bg-emerald-700 disabled:opacity-50"
                              >
                                {isBusy && <LoaderIcon className="h-3.5 w-3.5" />}
                                Setujui & Kirim
                              </button>
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </section>

            {/* Tarif Pengepul */}
            <section className="grid gap-4 md:grid-cols-3">
              {(data?.collectors ?? []).map((c) => (
                <div
                  key={c.id}
                  className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm"
                >
                  <h3 className="text-sm font-bold text-slate-900">{c.name}</h3>
                  <p className="mt-1 text-xs text-slate-500 tabular-nums">
                    Min. angkut: {formatWeight(c.min_pickup_kg)} • Ongkir:{' '}
                    {formatRupiah(c.shipping_cost)}
                  </p>
                  <div className="mt-3 space-y-1 text-xs tabular-nums">
                    {Object.entries(c.price_per_kg ?? {}).map(([k, v]) => (
                      <div key={k} className="flex justify-between">
                        <span className="font-semibold text-slate-600">{k}</span>
                        <span className="font-bold text-slate-900">
                          {formatRupiah(Number(v))}/kg
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </section>
          </div>
        )}

        {/* Tab 4: Audit Trail Agen AI */}
        {tab === 'LOGS' && (
          <div className="mt-5 space-y-4">
            <div className="flex flex-wrap gap-2">
              {(['ALL', 'DEPOSIT', 'WAREHOUSE'] as const).map((sc) => (
                <button
                  key={sc}
                  type="button"
                  onClick={() => setLogScope(sc)}
                  className={`rounded-full px-3.5 py-1.5 text-xs font-semibold transition ${
                    logScope === sc
                      ? 'bg-slate-900 text-white'
                      : 'border border-slate-200 bg-white text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  {sc === 'ALL' ? 'Semua Scope' : sc}
                </button>
              ))}
            </div>

            <div className="space-y-3">
              {filteredRuns.map((run) => {
                const badge = getStatusBadge(run.final_status);
                const open = expandedRunId === run.id;
                return (
                  <div
                    key={run.id}
                    className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm"
                  >
                    <button
                      type="button"
                      onClick={() => setExpandedRunId(open ? null : run.id)}
                      className="flex w-full flex-wrap items-center justify-between gap-3 p-4 text-left hover:bg-slate-50"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="rounded bg-slate-900 px-2 py-0.5 text-[10px] font-bold text-white">
                            {run.scope}
                          </span>
                          <span
                            className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold ${badge.cls}`}
                          >
                            {badge.label}
                          </span>
                          <span className="text-[11px] text-slate-400">
                            {formatDateTime(run.created_at)}
                          </span>
                        </div>
                        <p className="mt-1.5 truncate text-xs text-slate-700">
                          {run.user_prompt}
                        </p>
                      </div>
                      <span className="text-xs font-semibold text-emerald-700">
                        {open ? 'Tutup Jejak' : `${run.steps.length} langkah`}
                      </span>
                    </button>
                    {open && (
                      <div className="border-t border-slate-100 p-4">
                        <AgentTraceViewer steps={run.steps} />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </main>

      {/* Modal Perbesar Foto */}
      {lightboxImg && (
        <div
          onClick={() => setLightboxImg(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/80 p-4 backdrop-blur-sm"
        >
          <img
            src={lightboxImg}
            alt="Foto setoran ukuran penuh"
            className="max-h-[85vh] max-w-full rounded-2xl bg-white object-contain shadow-2xl"
          />
        </div>
      )}

      {/* Modal Jejak Agen */}
      {traceModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4 backdrop-blur-sm">
          <div className="max-h-[85vh] w-full max-w-3xl overflow-auto rounded-2xl bg-white p-6 shadow-2xl">
            <div className="mb-4 flex items-center justify-between gap-2">
              <h3 className="text-base font-bold text-slate-900">
                {traceModal.title}
              </h3>
              <button
                type="button"
                onClick={() => setTraceModal(null)}
                className="rounded-lg border border-slate-200 px-3 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                Tutup
              </button>
            </div>
            <AgentTraceViewer steps={traceModal.steps} />
          </div>
        </div>
      )}
    </div>
  );
}