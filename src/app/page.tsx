'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Navbar } from '@/components/Navbar';
import {
  ArrowRightIcon,
  CameraIcon,
  GiftIcon,
  ShieldCheckIcon,
  SparklesIcon,
  TruckIcon,
} from '@/components/Icons';
import {
  formatPoints,
  formatWeight,
  type OverviewPayload,
} from '@/lib/format';

export default function HomePage() {
  const [data, setData] = useState<OverviewPayload | null>(null);

  useEffect(() => {
    fetch('/api/overview', { cache: 'no-store' })
      .then((r) => r.json())
      .then((d: OverviewPayload) => {
        if (d.ok) setData(d);
      })
      .catch(() => {});
  }, []);

  const totalStockKg = data
    ? data.warehouse_summary.breakdown.reduce(
        (acc, b) => acc + Number(b.available_to_sell_kg || 0),
        0
      )
    : 0;
  const pendingDeposits = data
    ? data.deposits.filter((d) => d.status === 'PENDING_REVIEW').length
    : 0;
  const pendingOrders = data
    ? data.orders.filter((o) => o.status === 'DRAFT_PENDING_APPROVAL').length
    : 0;

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <Navbar />

      <main className="mx-auto max-w-6xl px-4 py-10 sm:px-6 sm:py-14">
        <section className="overflow-hidden rounded-3xl border border-emerald-200/70 bg-gradient-to-br from-emerald-700 via-emerald-600 to-teal-700 p-7 text-white shadow-lg sm:p-12">
          <div className="inline-flex items-center gap-2 rounded-full bg-white/15 px-3 py-1 text-xs font-medium backdrop-blur">
            <SparklesIcon className="h-3.5 w-3.5 text-emerald-200" />
            <span>Demo Tech League 2026 • Data Sintetis</span>
          </div>

          <h1 className="mt-5 max-w-3xl text-3xl font-extrabold tracking-tight sm:text-5xl">
            Ubah Botol Plastik Menjadi Tabungan Poin Sembako di BUMDes
          </h1>
          <p className="mt-4 max-w-2xl text-sm leading-relaxed text-emerald-50/90 sm:text-base">
            SirkulaPay memadukan visi komputer Gemini untuk memilah plastik HDPE,
            PET, dan LDPE, buku besar poin anti-ganda, voucher penukaran ala
            ritel modern, serta agen penjualan pengepul dengan verifikasi{' '}
            <strong className="font-semibold text-white">
              Human-in-the-Loop
            </strong>
            .
          </p>

          <div className="mt-8 flex flex-wrap gap-3">
            <Link
              href="/warga"
              className="inline-flex items-center gap-2 rounded-xl bg-white px-5 py-3 text-sm font-bold text-emerald-800 shadow-sm transition hover:bg-emerald-50"
            >
              Buka Portal Warga
              <ArrowRightIcon className="h-4 w-4" />
            </Link>
            <Link
              href="/admin"
              className="inline-flex items-center gap-2 rounded-xl border border-white/30 bg-emerald-800/40 px-5 py-3 text-sm font-bold text-white backdrop-blur transition hover:bg-emerald-800/60"
            >
              Buka Dasbor Pengurus BUMDes
              <ShieldCheckIcon className="h-4 w-4" />
            </Link>
          </div>
        </section>

        <section className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <p className="text-xs font-medium text-slate-500">
              Saldo Demo Warga (Budi)
            </p>
            <p className="mt-2 text-2xl font-extrabold text-emerald-700 tabular-nums">
              {data ? `${formatPoints(data.balance)} poin` : '...'}
            </p>
            <p className="mt-1 text-xs text-slate-500">
              Tersinkron dari buku besar ledger
            </p>
          </div>
          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <p className="text-xs font-medium text-slate-500">
              Stok Plastik Siap Jual
            </p>
            <p className="mt-2 text-2xl font-extrabold text-slate-900 tabular-nums">
              {data ? formatWeight(totalStockKg) : '...'}
            </p>
            <p className="mt-1 text-xs text-slate-500">
              Akumulasi HDPE, PET, dan LDPE
            </p>
          </div>
          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <p className="text-xs font-medium text-slate-500">
              Setoran Menunggu HITL
            </p>
            <p className="mt-2 text-2xl font-extrabold text-amber-600 tabular-nums">
              {data ? pendingDeposits : '...'}
            </p>
            <p className="mt-1 text-xs text-slate-500">
              Perlu persetujuan pengurus
            </p>
          </div>
          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <p className="text-xs font-medium text-slate-500">
              Draf PO Pengepul Aktif
            </p>
            <p className="mt-2 text-2xl font-extrabold text-sky-700 tabular-nums">
              {data ? pendingOrders : '...'}
            </p>
            <p className="mt-1 text-xs text-slate-500">
              Hasil optimasi margin bersih AI
            </p>
          </div>
        </section>

        <section className="mt-10 grid gap-5 md:grid-cols-3">
          <div className="rounded-2xl border border-slate-200 bg-white p-6">
            <span className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-50 text-emerald-700">
              <CameraIcon className="h-5 w-5" />
            </span>
            <h2 className="mt-4 text-base font-bold text-slate-900">
              1. Setor & Inspeksi Visual AI
            </h2>
            <p className="mt-2 text-sm leading-relaxed text-slate-600">
              Warga mengunggah foto botol plastik. Agen Gemini mengenali jenis
              dan estimasi berat, mendeteksi foto duplikat lewat hash SHA-256,
              lalu membuat draf berstatus menunggu verifikasi.
            </p>
          </div>

          <div className="rounded-2xl border border-slate-200 bg-white p-6">
            <span className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-sky-50 text-sky-700">
              <GiftIcon className="h-5 w-5" />
            </span>
            <h2 className="mt-4 text-base font-bold text-slate-900">
              2. Tukar Sembako via Voucher
            </h2>
            <p className="mt-2 text-sm leading-relaxed text-slate-600">
              Setelah disetujui pengurus, poin masuk ke buku besar dan bisa
              ditukar barang BUMDes menjadi kode voucher unik{' '}
              <code className="rounded bg-slate-100 px-1 text-xs">
                SP-XXXX-XXXX
              </code>{' '}
              dengan reservasi stok atomik.
            </p>
          </div>

          <div className="rounded-2xl border border-slate-200 bg-white p-6">
            <span className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-amber-50 text-amber-700">
              <TruckIcon className="h-5 w-5" />
            </span>
            <h2 className="mt-4 text-base font-bold text-slate-900">
              3. Optimasi Penjualan Pengepul
            </h2>
            <p className="mt-2 text-sm leading-relaxed text-slate-600">
              Agen gudang membandingkan harga/kg, ongkos kirim, dan batas
              minimum angkut seluruh pengepul untuk menyusun draf PO paling
              menguntungkan sebelum disetujui pengurus.
            </p>
          </div>
        </section>
      </main>
    </div>
  );
}