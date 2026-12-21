import { NextRequest, NextResponse } from 'next/server';
import { createAdminSupabase } from '@/lib/supabase/server';
import { formatErrorMessage } from '@/lib/errors';
import { executeAgentTool } from '@/lib/agent/orchestrator';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const DEMO_WARGA_ID = '11111111-1111-1111-1111-111111111111';
const DEMO_ADMIN_ID = '22222222-2222-2222-2222-222222222222';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);
    const requestedUserId = searchParams.get('user_id');
    const userId =
      requestedUserId && UUID_RE.test(requestedUserId)
        ? requestedUserId
        : DEMO_WARGA_ID;

    const supabase = createAdminSupabase();

    const [
      profilesRes,
      balRes,
      ratesRes,
      depositsRes,
      ledgerRes,
      productsRes,
      redemptionsRes,
      collectorsRes,
      ordersRes,
      runsRes,
      warehouseSummary,
    ] = await Promise.all([
      supabase.from('profiles').select('*'),
      supabase
        .from('user_point_balances')
        .select('balance')
        .eq('user_id', userId)
        .maybeSingle(),
      supabase
        .from('plastic_rates')
        .select('*')
        .order('code', { ascending: true }),
      supabase
        .from('deposits')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(50),
      supabase
        .from('point_ledger')
        .select('*')
        .eq('user_id', userId)
        .order('created_at', { ascending: false })
        .limit(30),
      supabase
        .from('bumdes_products')
        .select('*')
        .eq('is_active', true)
        .order('point_price', { ascending: true }),
      supabase
        .from('redemptions')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(50),
      supabase
        .from('collectors')
        .select('*')
        .order('name', { ascending: true }),
      supabase
        .from('collector_orders')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(50),
      supabase
        .from('agent_runs')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(30),
      executeAgentTool('get_warehouse_summary', {}),
    ]);

    const firstError =
      profilesRes.error ||
      balRes.error ||
      ratesRes.error ||
      depositsRes.error ||
      ledgerRes.error ||
      productsRes.error ||
      redemptionsRes.error ||
      collectorsRes.error ||
      ordersRes.error ||
      runsRes.error;

    if (firstError) throw new Error(formatErrorMessage(firstError));

    const profiles = profilesRes.data ?? [];
    const profileMap = new Map(profiles.map((p) => [p.id, p]));
    const productMap = new Map(
      (productsRes.data ?? []).map((p) => [p.id, p])
    );
    const collectorMap = new Map(
      (collectorsRes.data ?? []).map((c) => [c.id, c])
    );

    const deposits = (depositsRes.data ?? []).map((d) => ({
      ...d,
      user: profileMap.get(d.user_id) ?? null,
    }));

    const redemptions = (redemptionsRes.data ?? []).map((r) => ({
      ...r,
      product: productMap.get(r.product_id) ?? null,
      user: profileMap.get(r.user_id) ?? null,
    }));

    const orders = (ordersRes.data ?? []).map((o) => ({
      ...o,
      collector: collectorMap.get(o.collector_id) ?? null,
    }));

    return NextResponse.json({
      ok: true,
      warga_profile: profileMap.get(userId) ?? null,
      admin_profile: profileMap.get(DEMO_ADMIN_ID) ?? null,
      balance: Number(balRes.data?.balance ?? 0),
      plastic_rates: ratesRes.data ?? [],
      deposits,
      ledger: ledgerRes.data ?? [],
      products: productsRes.data ?? [],
      redemptions,
      collectors: collectorsRes.data ?? [],
      orders,
      warehouse_summary: warehouseSummary,
      agent_runs: runsRes.data ?? [],
    });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: formatErrorMessage(err) },
      { status: 500 }
    );
  }
}