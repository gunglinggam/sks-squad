import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { createAdminSupabase } from '@/lib/supabase/server';
import { formatErrorMessage } from '@/lib/errors';
import { executeAgentTool, runWarehouseAgent } from '@/lib/agent/orchestrator';

export const runtime = 'nodejs';
export const maxDuration = 60;

const DEMO_ADMIN_ID = '22222222-2222-2222-2222-222222222222';

const uuidSchema = z
  .string()
  .regex(
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    'Format UUID tidak valid.'
  );

const planBodySchema = z.object({
  admin_id: uuidSchema.default(DEMO_ADMIN_ID),
  prompt: z.string().max(500).optional(),
});

export async function GET() {
  try {
    const supabase = createAdminSupabase();

    const [summary, collectorsRes, ordersRes, runsRes] = await Promise.all([
      executeAgentTool('get_warehouse_summary', {}),
      supabase.from('collectors').select('*').order('name', { ascending: true }),
      supabase
        .from('collector_orders')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(50),
      supabase
        .from('agent_runs')
        .select('*')
        .eq('scope', 'WAREHOUSE')
        .order('created_at', { ascending: false })
        .limit(10),
    ]);

    if (collectorsRes.error) {
      throw new Error(formatErrorMessage(collectorsRes.error));
    }
    if (ordersRes.error) throw new Error(formatErrorMessage(ordersRes.error));
    if (runsRes.error) throw new Error(formatErrorMessage(runsRes.error));

    const collectorMap = new Map(
      (collectorsRes.data ?? []).map((c) => [c.id, c])
    );

    const orders = (ordersRes.data ?? []).map((o) => ({
      ...o,
      collector: collectorMap.get(o.collector_id) ?? null,
    }));

    return NextResponse.json({
      ok: true,
      summary,
      collectors: collectorsRes.data ?? [],
      orders,
      agent_runs: runsRes.data ?? [],
    });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: formatErrorMessage(err) },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  try {
    let rawBody: unknown = {};
    try {
      rawBody = await req.json();
    } catch {
      rawBody = {};
    }

    const parsed = planBodySchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        {
          ok: false,
          error: 'Payload rencana gudang tidak valid.',
          details: parsed.error.flatten(),
        },
        { status: 400 }
      );
    }

    const result = await runWarehouseAgent({
      adminId: parsed.data.admin_id,
      userPrompt: parsed.data.prompt,
    });

    return NextResponse.json(
      {
        ok: true,
        agent_run_id: result.runId,
        final_status: result.finalStatus,
        summary: result.summary,
        drafted_orders: result.draftedOrders,
        steps: result.steps,
        duration_ms: result.durationMs,
      },
      { status: result.draftedOrders.length > 0 ? 201 : 200 }
    );
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: formatErrorMessage(err) },
      { status: 500 }
    );
  }
}