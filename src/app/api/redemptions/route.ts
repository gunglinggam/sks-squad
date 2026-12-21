import crypto from 'crypto';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { createAdminSupabase } from '@/lib/supabase/server';
import { formatErrorMessage } from '@/lib/errors';

export const runtime = 'nodejs';

const DEMO_WARGA_ID = '11111111-1111-1111-1111-111111111111';

const uuidSchema = z
  .string()
  .regex(
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    'Format UUID tidak valid.'
  );

const createRedemptionSchema = z.object({
  user_id: uuidSchema.default(DEMO_WARGA_ID),
  product_id: uuidSchema,
  qty: z.number().int().min(1).max(20).default(1),
});

function generateVoucherCode(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.randomBytes(8);
  let raw = '';
  for (let i = 0; i < 8; i++) raw += alphabet[bytes[i] % alphabet.length];
  return `SP-${raw.slice(0, 4)}-${raw.slice(4, 8)}`;
}

async function restoreProductStock(
  supabase: ReturnType<typeof createAdminSupabase>,
  productId: string,
  qty: number
) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const { data: p } = await supabase
      .from('bumdes_products')
      .select('stock_available, stock_reserved')
      .eq('id', productId)
      .maybeSingle();
    if (!p) return;

    const { data: updated } = await supabase
      .from('bumdes_products')
      .update({
        stock_available: p.stock_available + qty,
        stock_reserved: Math.max(0, p.stock_reserved - qty),
      })
      .eq('id', productId)
      .eq('stock_available', p.stock_available)
      .eq('stock_reserved', p.stock_reserved)
      .select('id')
      .maybeSingle();

    if (updated) return;
  }
}

export async function GET(req: NextRequest) {
  try {
    const supabase = createAdminSupabase();
    const { searchParams } = new URL(req.url);
    const userId = searchParams.get('user_id');
    const status = searchParams.get('status');
    const voucherCode = searchParams.get('voucher_code');

    let query = supabase
      .from('redemptions')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(50);

    if (userId) query = query.eq('user_id', userId);
    if (status) query = query.eq('status', status);
    if (voucherCode) {
      query = query.eq('voucher_code', voucherCode.trim().toUpperCase());
    }

    const [redRes, prodRes, balRes] = await Promise.all([
      query,
      supabase
        .from('bumdes_products')
        .select('*')
        .eq('is_active', true)
        .order('point_price', { ascending: true }),
      supabase
        .from('user_point_balances')
        .select('balance')
        .eq('user_id', userId || DEMO_WARGA_ID)
        .maybeSingle(),
    ]);

    if (redRes.error) throw new Error(formatErrorMessage(redRes.error));
    if (prodRes.error) throw new Error(formatErrorMessage(prodRes.error));

    const redemptions = redRes.data ?? [];
    const userIds = Array.from(new Set(redemptions.map((r) => r.user_id)));

    const { data: profiles } =
      userIds.length > 0
        ? await supabase
            .from('profiles')
            .select('id, full_name, wallet_code')
            .in('id', userIds)
        : { data: [] };

    const profileMap = new Map((profiles ?? []).map((p) => [p.id, p]));
    const productMap = new Map((prodRes.data ?? []).map((p) => [p.id, p]));

    const enriched = redemptions.map((r) => ({
      ...r,
      product: productMap.get(r.product_id) ?? null,
      user: profileMap.get(r.user_id) ?? null,
    }));

    return NextResponse.json({
      ok: true,
      balance: Number(balRes.data?.balance ?? 0),
      products: prodRes.data ?? [],
      data: enriched,
    });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: formatErrorMessage(err) },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  const supabase = createAdminSupabase();
  let reservedProductId: string | null = null;
  let reservedQty = 0;
  let createdRedemptionId: string | null = null;
  let createdLedgerId: string | null = null;

  try {
    const rawBody = await req.json();
    const parsed = createRedemptionSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        {
          ok: false,
          error: 'Payload penukaran tidak valid.',
          details: parsed.error.flatten(),
        },
        { status: 400 }
      );
    }

    const { user_id: userId, product_id: productId, qty } = parsed.data;

    // 1. Ambil produk & saldo terkini
    const [prodRes, balRes] = await Promise.all([
      supabase
        .from('bumdes_products')
        .select('*')
        .eq('id', productId)
        .eq('is_active', true)
        .maybeSingle(),
      supabase
        .from('user_point_balances')
        .select('balance')
        .eq('user_id', userId)
        .maybeSingle(),
    ]);

    if (prodRes.error) throw new Error(formatErrorMessage(prodRes.error));
    if (balRes.error) throw new Error(formatErrorMessage(balRes.error));

    const product = prodRes.data;
    if (!product) {
      return NextResponse.json(
        { ok: false, error: 'Produk BUMDes tidak ditemukan atau nonaktif.' },
        { status: 404 }
      );
    }

    const totalPoints = product.point_price * qty;
    const currentBalance = Number(balRes.data?.balance ?? 0);

    if (product.stock_available < qty) {
      return NextResponse.json(
        {
          ok: false,
          error: `Stok ${product.name} tidak mencukupi (tersisa ${product.stock_available}).`,
        },
        { status: 409 }
      );
    }

    if (currentBalance < totalPoints) {
      return NextResponse.json(
        {
          ok: false,
          error: `Saldo poin tidak mencukupi (saldo: ${currentBalance}, dibutuhkan: ${totalPoints}).`,
        },
        { status: 409 }
      );
    }

    // 2. Reservasi stok secara optimis (mencegah balapan stok)
    const { data: reservedProd, error: stockErr } = await supabase
      .from('bumdes_products')
      .update({
        stock_available: product.stock_available - qty,
        stock_reserved: product.stock_reserved + qty,
      })
      .eq('id', productId)
      .eq('stock_available', product.stock_available)
      .eq('stock_reserved', product.stock_reserved)
      .select()
      .maybeSingle();

    if (stockErr) throw new Error(formatErrorMessage(stockErr));
    if (!reservedProd) {
      return NextResponse.json(
        {
          ok: false,
          error: 'Stok produk baru saja berubah, silakan coba lagi.',
        },
        { status: 409 }
      );
    }

    reservedProductId = productId;
    reservedQty = qty;

    // 3. Buat record redemption dengan kode voucher unik
    let redemption = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      const voucherCode = generateVoucherCode();
      const { data, error } = await supabase
        .from('redemptions')
        .insert({
          user_id: userId,
          product_id: productId,
          qty,
          total_points: totalPoints,
          voucher_code: voucherCode,
          status: 'RESERVED',
        })
        .select()
        .single();

      if (!error && data) {
        redemption = data;
        break;
      }
      if (error && error.code !== '23505') {
        throw new Error(formatErrorMessage(error));
      }
    }

    if (!redemption) {
      throw new Error('Gagal membuat kode voucher unik, silakan ulangi.');
    }
    createdRedemptionId = redemption.id;

    // 4. Tahan poin di buku besar (REDEEM_HOLD)
    const { data: ledgerRow, error: ledgerErr } = await supabase
      .from('point_ledger')
      .insert({
        user_id: userId,
        delta: -totalPoints,
        tx_type: 'REDEEM_HOLD',
        ref_table: 'redemptions',
        ref_id: redemption.id,
        note: `Reservasi ${qty}x ${product.name} (${redemption.voucher_code})`,
      })
      .select('id')
      .single();

    if (ledgerErr) throw new Error(formatErrorMessage(ledgerErr));
    createdLedgerId = ledgerRow.id;

    // 5. Verifikasi ulang saldo pasca-hold (cegah double-spend konkuren)
    const { data: afterBalRow, error: afterBalErr } = await supabase
      .from('user_point_balances')
      .select('balance')
      .eq('user_id', userId)
      .maybeSingle();

    if (afterBalErr) throw new Error(formatErrorMessage(afterBalErr));
    const newBalance = Number(afterBalRow?.balance ?? 0);

    if (newBalance < 0) {
      await supabase.from('point_ledger').delete().eq('id', createdLedgerId);
      createdLedgerId = null;
      await supabase.from('redemptions').delete().eq('id', createdRedemptionId);
      createdRedemptionId = null;
      await restoreProductStock(supabase, reservedProductId, reservedQty);
      reservedProductId = null;

      return NextResponse.json(
        {
          ok: false,
          error: 'Saldo poin tidak mencukupi (transaksi bersamaan terdeteksi).',
        },
        { status: 409 }
      );
    }

    return NextResponse.json(
      {
        ok: true,
        redemption: {
          ...redemption,
          product: {
            id: reservedProd.id,
            name: reservedProd.name,
            category: reservedProd.category,
            point_price: reservedProd.point_price,
          },
        },
        new_balance: newBalance,
      },
      { status: 201 }
    );
  } catch (err) {
    // Rollback berurutan bila terjadi kegagalan di tengah proses
    if (createdLedgerId) {
      await supabase.from('point_ledger').delete().eq('id', createdLedgerId);
    }
    if (createdRedemptionId) {
      await supabase.from('redemptions').delete().eq('id', createdRedemptionId);
    }
    if (reservedProductId && reservedQty > 0) {
      await restoreProductStock(supabase, reservedProductId, reservedQty);
    }
    return NextResponse.json(
      { ok: false, error: formatErrorMessage(err) },
      { status: 500 }
    );
  }
}