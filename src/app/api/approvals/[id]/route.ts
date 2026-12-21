import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { createAdminSupabase } from '@/lib/supabase/server';

export const runtime = 'nodejs';

const DEMO_ADMIN_ID = '22222222-2222-2222-2222-222222222222';

const idSchema = z.string().uuid();

const approvalBodySchema = z.object({
  entity_type: z.enum(['DEPOSIT', 'COLLECTOR_ORDER']).default('DEPOSIT'),
  action: z.enum(['APPROVE', 'REJECT']),
  reviewer_id: z.string().uuid().default(DEMO_ADMIN_ID),
  review_note: z.string().max(500).optional(),
  override_points: z.number().int().min(0).max(1_000_000).optional(),
});

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const parsedId = idSchema.safeParse(id);
    if (!parsedId.success) {
      return NextResponse.json(
        { ok: false, error: 'ID tidak valid (harus UUID).' },
        { status: 400 }
      );
    }

    const rawBody = await req.json();
    const parsedBody = approvalBodySchema.safeParse(rawBody);
    if (!parsedBody.success) {
      return NextResponse.json(
        {
          ok: false,
          error: 'Payload persetujuan tidak valid.',
          details: parsedBody.error.flatten(),
        },
        { status: 400 }
      );
    }

    const { entity_type, action, reviewer_id, review_note, override_points } =
      parsedBody.data;
    const supabase = createAdminSupabase();
    const now = new Date().toISOString();

    if (entity_type === 'COLLECTOR_ORDER') {
      const nextStatus =
        action === 'APPROVE' ? 'APPROVED_DISPATCHED' : 'REJECTED';

      const { data: order, error } = await supabase
        .from('collector_orders')
        .update({
          status: nextStatus,
          approved_by: reviewer_id,
          approved_at: now,
        })
        .eq('id', id)
        .eq('status', 'DRAFT_PENDING_APPROVAL')
        .select()
        .maybeSingle();

      if (error) throw error;
      if (!order) {
        return NextResponse.json(
          {
            ok: false,
            error:
              'Order pengepul tidak ditemukan atau sudah pernah diproses sebelumnya.',
          },
          { status: 409 }
        );
      }

      await supabase
        .from('agent_runs')
        .update({ final_status: 'COMPLETED' })
        .eq('related_ref_id', order.id)
        .eq('final_status', 'WAITING_APPROVAL');

      return NextResponse.json({ ok: true, order });
    }

    // entity_type === 'DEPOSIT'
    const { data: existing, error: fetchError } = await supabase
      .from('deposits')
      .select('*')
      .eq('id', id)
      .maybeSingle();

    if (fetchError) throw fetchError;
    if (!existing) {
      return NextResponse.json(
        { ok: false, error: 'Setoran tidak ditemukan.' },
        { status: 404 }
      );
    }

    if (existing.status !== 'PENDING_REVIEW') {
      return NextResponse.json(
        {
          ok: false,
          error: `Setoran sudah berstatus ${existing.status}, tidak dapat diproses ulang.`,
        },
        { status: 409 }
      );
    }

    const nextStatus = action === 'APPROVE' ? 'APPROVED' : 'REJECTED';
    const finalPoints =
      action === 'APPROVE'
        ? (override_points ?? existing.awarded_points)
        : 0;

    // Transisi status atomik mencegah kredit poin ganda (race condition)
    const { data: updated, error: updateError } = await supabase
      .from('deposits')
      .update({
        status: nextStatus,
        awarded_points: finalPoints,
        reviewed_by: reviewer_id,
        review_note: review_note?.trim() || null,
        reviewed_at: now,
      })
      .eq('id', id)
      .eq('status', 'PENDING_REVIEW')
      .select()
      .maybeSingle();

    if (updateError) throw updateError;
    if (!updated) {
      return NextResponse.json(
        {
          ok: false,
          error: 'Setoran baru saja diproses oleh pengurus lain.',
        },
        { status: 409 }
      );
    }

    let newBalance: number | null = null;

    if (action === 'APPROVE') {
      const { error: ledgerError } = await supabase.from('point_ledger').insert({
        user_id: updated.user_id,
        delta: finalPoints,
        tx_type: 'DEPOSIT_CREDIT',
        ref_table: 'deposits',
        ref_id: updated.id,
        note: `Setoran ${updated.detected_type ?? 'PLASTIK'} (${updated.estimated_weight_kg} kg) disetujui${
          review_note?.trim() ? ` - ${review_note.trim()}` : ''
        }`,
      });

      if (ledgerError) {
        // Rollback status agar tabel deposits dan point_ledger tetap sinkron
        await supabase
          .from('deposits')
          .update({
            status: 'PENDING_REVIEW',
            awarded_points: existing.awarded_points,
            reviewed_by: null,
            review_note: null,
            reviewed_at: null,
          })
          .eq('id', id);
        throw new Error(`Gagal mencatat point_ledger: ${ledgerError.message}`);
      }

      const { data: balanceRow } = await supabase
        .from('user_point_balances')
        .select('balance')
        .eq('user_id', updated.user_id)
        .maybeSingle();

      newBalance = balanceRow?.balance ?? null;
    }

    await supabase
      .from('agent_runs')
      .update({ final_status: 'COMPLETED' })
      .eq('related_ref_id', updated.id)
      .eq('final_status', 'WAITING_APPROVAL');

    return NextResponse.json({
      ok: true,
      deposit: updated,
      credited_points: finalPoints,
      new_balance: newBalance,
    });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'Gagal memproses persetujuan.';
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}