import { createAdminSupabase } from '@/lib/supabase/server';

export const agentToolDeclarations = [
  {
    name: 'get_plastic_rates',
    description: 'Mengambil daftar tarif poin dan jenis plastik aktif dari database BUMDes.',
    parameters: { type: 'OBJECT', properties: {} },
  },
  {
    name: 'check_deposit_anomaly',
    description: 'Memeriksa duplikasi image_hash dan lonjakan setoran warga dalam 24 jam terakhir.',
    parameters: {
      type: 'OBJECT',
      properties: {
        user_id: { type: 'STRING' },
        image_hash: { type: 'STRING' },
      },
      required: ['user_id', 'image_hash'],
    },
  },
  {
    name: 'create_pending_deposit',
    description: 'Menyimpan draf setoran berstatus PENDING_REVIEW (belum menambah saldo warga).',
    parameters: {
      type: 'OBJECT',
      properties: {
        user_id: { type: 'STRING' },
        image_url: { type: 'STRING' },
        image_hash: { type: 'STRING' },
        user_note: { type: 'STRING' },
        detected_type: { type: 'STRING' },
        estimated_qty: { type: 'NUMBER' },
        estimated_weight_kg: { type: 'NUMBER' },
        ai_confidence: { type: 'NUMBER' },
        anomaly_flag: { type: 'BOOLEAN' },
        anomaly_reason: { type: 'STRING' },
        awarded_points: { type: 'NUMBER' },
      },
      required: ['user_id', 'image_url', 'image_hash', 'detected_type', 'awarded_points'],
    },
  },
  {
    name: 'match_reward_catalog',
    description: 'Mencari barang toko BUMDes yang bisa ditukar atau paling dekat dengan proyeksi poin.',
    parameters: {
      type: 'OBJECT',
      properties: { projected_points: { type: 'NUMBER' } },
      required: ['projected_points'],
    },
  },
  {
    name: 'get_warehouse_summary',
    description: 'Menghitung total berat plastik berstatus APPROVED per jenis di gudang BUMDes.',
    parameters: { type: 'OBJECT', properties: {} },
  },
  {
    name: 'compare_collector_prices',
    description: 'Membandingkan margin bersih penjualan per jenis plastik ke setiap pengepul.',
    parameters: {
      type: 'OBJECT',
      properties: {
        plastic_type: { type: 'STRING' },
        total_weight_kg: { type: 'NUMBER' },
      },
      required: ['plastic_type', 'total_weight_kg'],
    },
  },
  {
    name: 'draft_collector_po',
    description: 'Membuat draf PO penjualan ke pengepul dengan status DRAFT_PENDING_APPROVAL.',
    parameters: {
      type: 'OBJECT',
      properties: {
        collector_id: { type: 'STRING' },
        plastic_type: { type: 'STRING' },
        total_weight_kg: { type: 'NUMBER' },
        gross_value: { type: 'NUMBER' },
        shipping_cost: { type: 'NUMBER' },
        net_value: { type: 'NUMBER' },
      },
      required: ['collector_id', 'plastic_type', 'total_weight_kg', 'net_value'],
    },
  },
];

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function executeAgentTool(name: string, args: Record<string, any>) {
  const supabase = createAdminSupabase();

  switch (name) {
    case 'get_plastic_rates': {
      const { data, error } = await supabase.from('plastic_rates').select('*');
      if (error) throw error;
      return { rates: data };
    }

    case 'check_deposit_anomaly': {
      const { user_id, image_hash } = args;
      const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

      const [{ data: dupes }, { count: recentCount }] = await Promise.all([
        supabase.from('deposits').select('id, created_at').eq('image_hash', image_hash).limit(3),
        supabase
          .from('deposits')
          .select('*', { count: 'exact', head: true })
          .eq('user_id', user_id)
          .gte('created_at', since),
      ]);

      const reasons: string[] = [];
      if (dupes && dupes.length > 0) reasons.push('Foto duplikat terdeteksi (hash identik pernah disetor).');
      if ((recentCount ?? 0) >= 5) reasons.push('Frekuensi setoran melebihi 5 kali dalam 24 jam.');

      return {
        anomaly_flag: reasons.length > 0,
        anomaly_reason: reasons.length > 0 ? reasons.join(' ') : null,
        recent_deposits_24h: recentCount ?? 0,
      };
    }

    case 'create_pending_deposit': {
      // Deterministic guard di server: paksa flag jika confidence < 0.75
      const confidence = Number(args.ai_confidence ?? 0);
      const anomalyFlag = Boolean(args.anomaly_flag) || confidence < 0.75;
      const anomalyReason =
        args.anomaly_reason ||
        (confidence < 0.75
          ? `Skor keyakinan AI rendah (${confidence.toFixed(2)} < 0.75), perlu cek manual.`
          : null);

      const { data, error } = await supabase
        .from('deposits')
        .insert({
          user_id: args.user_id,
          image_url: args.image_url,
          image_hash: args.image_hash,
          user_note: args.user_note ?? null,
          detected_type: args.detected_type,
          estimated_qty: Number(args.estimated_qty ?? 1),
          estimated_weight_kg: Number(args.estimated_weight_kg ?? 0),
          ai_confidence: confidence,
          anomaly_flag: anomalyFlag,
          anomaly_reason: anomalyReason,
          awarded_points: Math.round(Number(args.awarded_points ?? 0)),
          status: 'PENDING_REVIEW',
        })
        .select()
        .single();

      if (error) throw error;
      return { deposit_id: data.id, status: data.status, anomaly_flag: data.anomaly_flag };
    }

    case 'match_reward_catalog': {
      const points = Number(args.projected_points ?? 0);
      const { data, error } = await supabase
        .from('bumdes_products')
        .select('id, name, category, point_price, stock_available')
        .eq('is_active', true)
        .gt('stock_available', 0)
        .order('point_price', { ascending: true });
      if (error) throw error;

      const affordable = (data ?? []).filter((p) => p.point_price <= points);
      const nextTarget = (data ?? []).find((p) => p.point_price > points) ?? null;
      return { affordable, next_target: nextTarget };
    }

    case 'get_warehouse_summary': {
      const { data, error } = await supabase
        .from('deposits')
        .select('detected_type, estimated_weight_kg')
        .eq('status', 'APPROVED');
      if (error) throw error;

      const totals: Record<string, number> = {};
      for (const row of data ?? []) {
        const key = row.detected_type ?? 'UNKNOWN';
        totals[key] = Number(((totals[key] ?? 0) + Number(row.estimated_weight_kg ?? 0)).toFixed(2));
      }
      return { totals_kg_by_type: totals };
    }

    case 'compare_collector_prices': {
      const plasticType = String(args.plastic_type);
      const weight = Number(args.total_weight_kg ?? 0);
      const { data, error } = await supabase.from('collectors').select('*');
      if (error) throw error;

      const comparison = (data ?? [])
        .map((c) => {
          const pricePerKg = Number(c.price_per_kg?.[plasticType] ?? 0);
          const grossValue = Math.round(pricePerKg * weight);
          const shippingCost = Number(c.shipping_cost ?? 0);
          return {
            collector_id: c.id,
            collector_name: c.name,
            eligible: weight >= Number(c.min_pickup_kg),
            min_pickup_kg: Number(c.min_pickup_kg),
            price_per_kg: pricePerKg,
            gross_value: grossValue,
            shipping_cost: shippingCost,
            net_value: grossValue - shippingCost,
          };
        })
        .sort((a, b) => b.net_value - a.net_value);

      return { plastic_type: plasticType, total_weight_kg: weight, comparison };
    }

    case 'draft_collector_po': {
      const { data, error } = await supabase
        .from('collector_orders')
        .insert({
          collector_id: args.collector_id,
          plastic_type: args.plastic_type,
          total_weight_kg: Number(args.total_weight_kg),
          gross_value: Math.round(Number(args.gross_value ?? 0)),
          shipping_cost: Math.round(Number(args.shipping_cost ?? 0)),
          net_value: Math.round(Number(args.net_value)),
          status: 'DRAFT_PENDING_APPROVAL',
        })
        .select()
        .single();
      if (error) throw error;
      return { order_id: data.id, status: data.status, net_value: data.net_value };
    }

    default:
      throw new Error(`Tool tidak dikenal: ${name}`);
  }
}