import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { createAdminSupabase } from '@/lib/supabase/server';
import { formatErrorMessage } from '@/lib/errors';

export const runtime = 'nodejs';

const DEMO_ADMIN_ID = '22222222-2222-2222-2222-222222222222';

const idSchema = z
  .string()
  .regex(
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    'Format UUID tidak valid.'
  );

const verifyBodySchema = z.object({
  action: z.enum(['COMPLETE', 'CANCEL']),
  reviewer_id: idSchema.default(DEMO_ADMIN_ID),
  note: z.string().max(300).optional(),
});

async function settleProductStock(
  supabase: ReturnType<typeof createAdminSupabase>,
  productId: string,
  qty: number,
  action: 'COMPLETE' | 'CANCEL'
) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const { data: p, error } = await supabase
      .from('bumdes_products')
      .select('stock_available, stock_reserved')
      .eq('id', productId)
      .maybeSingle();
    if (error) throw new Error(formatErrorMessage(error));
    if (!p) return;

    const nextAvailable =
      action === 'CANCEL' ? p.stock_available + qty : p.stock_available;
    const nextReserved = Math.max(0, p.stock_reserved - qty);

    const { data: updated, error: updErr } = await supabase
      .from('bumdes_products')
      .update({
        stock_available: nextAvailable,
        stock_reserved: nextReserved,
      })
      .eq('id', productId)
      .eq('stock_available', p.stock_available)
      .eq('stock_reserved', p.stock_reserved)
      .select('id')
      .maybeSingle();

    if (updErr) throw new Error(formatErrorMessage(updErr));
    if (updated) return;
  }
  throw new Error('Gagal memperbarui stok produk karena konflik bersamaan.');
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    if (!idSchema.safeParse(id).success) {
      return NextResponse.json(
        { ok: false, error: 'ID penukaran tidak valid (harus UUID).' },
        { status: 400 }
      );
    }

    const rawBody = await req.json();
    const parsed = verifyBodySchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        {
          ok: false,
          error: 'Payload verifikasi voucher tidak valid.',
          details: parsed.error.flatten(),
        },
        { status: 400 }
      );
    }

    const { action, reviewer_id, note } = parsed.data;
    const supabase = createAdminSupabase();
    const nextStatus = action === 'COMPLETE' ? 'COMPLETED' : 'CANCELLED';
    const now = new Date().toISOString();

    // Transisi status atomik mencegah klik ganda kasir
    const { data: updated, error: updErr } = await supabase
      .from('redemptions')
      .update({
        status: nextStatus,
        verified_by: reviewer_id,
        verified_at: now,
      })
      .eq('id', id)
      .eq('status', 'RESERVED')
      .select()
      .maybeSingle();

    if (updErr) throw new Error(formatErrorMessage(updErr));
    if (!updated) {
      return NextResponse.json(
        {
          ok: false,
          error:
            'Voucher tidak ditemukan atau sudah pernah diverifikasi/dibatalkan.',
        },
        { status: 409 }
      );
    }

    try {
      await settleProductStock(supabase, updated.product_id, updated.qty, action);

      if (action === 'CANCEL') {
        const { error: releaseErr } = await supabase
          .from('point_ledger')
          .insert({
            user_id: updated.user_id,
            delta: updated.total_points,
            tx_type: 'REDEEM_RELEASE',
            ref_table: 'redemptions',
            ref_id: updated.id,
            note: `Pembatalan voucher ${updated.voucher_code}${
              note?.trim() ? ` - ${note.trim()}` : ''
            }`,
          });
        if (releaseErr) throw new Error(formatErrorMessage(releaseErr));
      }
    } catch (postErr) {
      // Rollback status redemption bila penyesuaian stok/ledger gagal
      await supabase
        .from('redemptions')
        .update({ status: 'RESERVED', verified_by: null, verified_at: null })
        .eq('id', id);
      throw postErr;
    }

    const { data: balRow } = await supabase
      .from('user_point_balances')
      .select('balance')
      .eq('user_id', updated.user_id)
      .maybeSingle();

    return NextResponse.json({
      ok: true,
      redemption: updated,
      new_balance: Number(balRow?.balance ?? 0),
    });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: formatErrorMessage(err) },
      { status: 500 }
    );
  }
}