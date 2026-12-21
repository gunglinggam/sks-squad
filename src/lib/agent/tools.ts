import { createAdminSupabase } from '@/lib/supabase/server';
import { formatErrorMessage } from '@/lib/errors';

export const depositVisionToolDeclarations = [
  {
    name: 'submit_visual_inspection',
    description:
      'Melaporkan hasil inspeksi visual foto setoran botol plastik (wajib murni berdasarkan isi foto).',
    parameters: {
      type: 'OBJECT',
      properties: {
        detected_type: {
          type: 'STRING',
          description: 'Salah satu dari: HDPE, PET, LDPE, atau UNKNOWN.',
        },
        estimated_qty: {
          type: 'NUMBER',
          description: 'Perkiraan jumlah botol/kemasan plastik yang terlihat.',
        },
        estimated_weight_kg: {
          type: 'NUMBER',
          description: 'Perkiraan total berat plastik bersih dalam kg (mis. 0.45).',
        },
        ai_confidence: {
          type: 'NUMBER',
          description: 'Tingkat keyakinan klasifikasi antara 0.0 sampai 1.0.',
        },
        is_blurry_or_mixed: {
          type: 'BOOLEAN',
          description:
            'True jika foto buram, gelap, tercampur sampah non-plastik, atau bukan botol plastik HDPE/PET/LDPE.',
        },
        note_matches_image: {
          type: 'BOOLEAN',
          description:
            'True jika catatan warga (jika ada) sesuai dengan isi foto; true juga jika tidak ada catatan.',
        },
        visual_reason: {
          type: 'STRING',
          description:
            'Penjelasan singkat kondisi foto, ciri plastik, dan alasan jika ada anomali (Bahasa Indonesia).',
        },
      },
      required: [
        'detected_type',
        'estimated_qty',
        'estimated_weight_kg',
        'ai_confidence',
        'is_blurry_or_mixed',
        'note_matches_image',
        'visual_reason',
      ],
    },
  },
];

export const warehouseToolDeclarations = [
  {
    name: 'get_warehouse_summary',
    description:
      'Menghitung stok plastik berstatus APPROVED di gudang, dikurangi pengiriman APPROVED_DISPATCHED dan draf PO yang sedang menunggu persetujuan.',
    parameters: { type: 'OBJECT', properties: {} },
  },
  {
    name: 'compare_collector_prices',
    description:
      'Membandingkan harga/kg, kelayakan minimum angkut, ongkos kirim, dan margin bersih ke setiap pengepul untuk jenis plastik dan berat tertentu.',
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
    description:
      'Membuat draf PO penjualan ke pengepul berstatus DRAFT_PENDING_APPROVAL. Nilai rupiah diverifikasi ulang otomatis oleh server.',
    parameters: {
      type: 'OBJECT',
      properties: {
        collector_id: { type: 'STRING' },
        plastic_type: { type: 'STRING' },
        total_weight_kg: { type: 'NUMBER' },
      },
      required: ['collector_id', 'plastic_type', 'total_weight_kg'],
    },
  },
];

// Alias kompatibilitas
export const agentToolDeclarations = [
  ...depositVisionToolDeclarations,
  ...warehouseToolDeclarations,
];

function round2(n: number): number {
  return Number(n.toFixed(2));
}

export function normalizePlasticType(raw: unknown): string {
  const s = String(raw ?? '').trim().toUpperCase();
  if (s.includes('HDPE')) return 'HDPE';
  if (s.includes('LDPE')) return 'LDPE';
  if (s.includes('PET')) return 'PET';
  return 'UNKNOWN';
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function executeAgentTool(name: string, args: Record<string, any>) {
  const supabase = createAdminSupabase();

  switch (name) {
    case 'get_plastic_rates': {
      const { data, error } = await supabase
        .from('plastic_rates')
        .select('*')
        .order('code', { ascending: true });
      if (error) throw new Error(formatErrorMessage(error));
      return { rates: data ?? [] };
    }

    case 'check_deposit_anomaly': {
      const userId = String(args.user_id ?? '');
      const imageHash = String(args.image_hash ?? '');
      const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

      const [dupeRes, countRes] = await Promise.all([
        supabase
          .from('deposits')
          .select('id, created_at')
          .eq('image_hash', imageHash)
          .limit(3),
        supabase
          .from('deposits')
          .select('*', { count: 'exact', head: true })
          .eq('user_id', userId)
          .gte('created_at', since),
      ]);

      if (dupeRes.error) throw new Error(formatErrorMessage(dupeRes.error));
      if (countRes.error) throw new Error(formatErrorMessage(countRes.error));

      const reasons: string[] = [];
      if ((dupeRes.data ?? []).length > 0) {
        reasons.push('Foto duplikat terdeteksi (hash identik pernah disetor).');
      }
      if ((countRes.count ?? 0) >= 5) {
        reasons.push('Frekuensi setoran melebihi 5 kali dalam 24 jam.');
      }

      return {
        anomaly_flag: reasons.length > 0,
        anomaly_reason: reasons.length > 0 ? reasons.join(' ') : null,
        duplicate_count: (dupeRes.data ?? []).length,
        recent_deposits_24h: countRes.count ?? 0,
      };
    }

    case 'create_pending_deposit': {
      const confidence = Math.min(1, Math.max(0, Number(args.ai_confidence ?? 0)));
      const weightKg = Math.max(0, round2(Number(args.estimated_weight_kg ?? 0)));
      const qty = Math.max(0, Math.round(Number(args.estimated_qty ?? 0)));
      const anomalyFlag = Boolean(args.anomaly_flag) || confidence < 0.75;
      const anomalyReason =
        (typeof args.anomaly_reason === 'string' && args.anomaly_reason.trim()) ||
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
          detected_type: normalizePlasticType(args.detected_type),
          estimated_qty: qty,
          estimated_weight_kg: weightKg,
          ai_confidence: Number(confidence.toFixed(3)),
          anomaly_flag: anomalyFlag,
          anomaly_reason: anomalyReason,
          awarded_points: Math.max(0, Math.round(Number(args.awarded_points ?? 0))),
          status: 'PENDING_REVIEW',
        })
        .select()
        .single();

      if (error) throw new Error(formatErrorMessage(error));
      return {
        deposit_id: data.id,
        status: data.status,
        detected_type: data.detected_type,
        awarded_points: data.awarded_points,
        anomaly_flag: data.anomaly_flag,
      };
    }

    case 'match_reward_catalog': {
      const points = Number(args.projected_points ?? 0);
      const { data, error } = await supabase
        .from('bumdes_products')
        .select('id, name, category, point_price, stock_available')
        .eq('is_active', true)
        .gt('stock_available', 0)
        .order('point_price', { ascending: true });
      if (error) throw new Error(formatErrorMessage(error));

      const products = data ?? [];
      const affordable = products.filter((p) => p.point_price <= points);
      const nextTarget = products.find((p) => p.point_price > points) ?? null;
      return { affordable, next_target: nextTarget };
    }

    case 'get_warehouse_summary': {
      const [depRes, ordRes] = await Promise.all([
        supabase
          .from('deposits')
          .select('detected_type, estimated_weight_kg')
          .eq('status', 'APPROVED'),
        supabase
          .from('collector_orders')
          .select('plastic_type, total_weight_kg, status')
          .in('status', ['APPROVED_DISPATCHED', 'DRAFT_PENDING_APPROVAL']),
      ]);

      if (depRes.error) throw new Error(formatErrorMessage(depRes.error));
      if (ordRes.error) throw new Error(formatErrorMessage(ordRes.error));

      const approvedByType: Record<string, number> = {};
      const dispatchedByType: Record<string, number> = {};
      const draftByType: Record<string, number> = {};

      for (const row of depRes.data ?? []) {
        const key = normalizePlasticType(row.detected_type);
        if (key === 'UNKNOWN') continue;
        approvedByType[key] = round2(
          (approvedByType[key] ?? 0) + Number(row.estimated_weight_kg ?? 0)
        );
      }

      for (const row of ordRes.data ?? []) {
        const key = normalizePlasticType(row.plastic_type);
        const w = Number(row.total_weight_kg ?? 0);
        if (row.status === 'APPROVED_DISPATCHED') {
          dispatchedByType[key] = round2((dispatchedByType[key] ?? 0) + w);
        } else if (row.status === 'DRAFT_PENDING_APPROVAL') {
          draftByType[key] = round2((draftByType[key] ?? 0) + w);
        }
      }

      const allTypes = Array.from(
        new Set([
          ...Object.keys(approvedByType),
          ...Object.keys(dispatchedByType),
          ...Object.keys(draftByType),
        ])
      ).sort();

      const totalsKgByType: Record<string, number> = {};
      const breakdown = allTypes.map((type) => {
        const approvedKg = approvedByType[type] ?? 0;
        const dispatchedKg = dispatchedByType[type] ?? 0;
        const draftReservedKg = draftByType[type] ?? 0;
        const availableToSellKg = Math.max(0, round2(approvedKg - dispatchedKg));
        const unplannedKg = Math.max(
          0,
          round2(approvedKg - dispatchedKg - draftReservedKg)
        );
        totalsKgByType[type] = availableToSellKg;
        return {
          plastic_type: type,
          approved_kg: approvedKg,
          dispatched_kg: dispatchedKg,
          draft_reserved_kg: draftReservedKg,
          available_to_sell_kg: availableToSellKg,
          unplanned_kg: unplannedKg,
        };
      });

      return { totals_kg_by_type: totalsKgByType, breakdown };
    }

    case 'compare_collector_prices': {
      const plasticType = normalizePlasticType(args.plastic_type);
      const weight = Math.max(0, round2(Number(args.total_weight_kg ?? 0)));
      const { data, error } = await supabase.from('collectors').select('*');
      if (error) throw new Error(formatErrorMessage(error));

      const comparison = (data ?? [])
        .map((c) => {
          const pricePerKg = Number(c.price_per_kg?.[plasticType] ?? 0);
          const minPickupKg = Number(c.min_pickup_kg ?? 0);
          const shippingCost = Number(c.shipping_cost ?? 0);
          const grossValue = Math.round(pricePerKg * weight);
          const netValue = grossValue - shippingCost;
          const eligible = weight + 0.001 >= minPickupKg && pricePerKg > 0;
          return {
            collector_id: c.id,
            collector_name: c.name,
            eligible,
            min_pickup_kg: minPickupKg,
            price_per_kg: pricePerKg,
            gross_value: grossValue,
            shipping_cost: shippingCost,
            net_value: netValue,
            net_per_kg: weight > 0 ? Math.round(netValue / weight) : 0,
          };
        })
        .sort((a, b) => {
          if (a.eligible !== b.eligible) return a.eligible ? -1 : 1;
          return b.net_value - a.net_value;
        });

      return { plastic_type: plasticType, total_weight_kg: weight, comparison };
    }

    case 'draft_collector_po': {
      const collectorId = String(args.collector_id ?? '');
      const plasticType = normalizePlasticType(args.plastic_type);
      const weight = round2(Number(args.total_weight_kg ?? 0));

      if (plasticType === 'UNKNOWN' || weight <= 0) {
        return {
          error: 'Jenis plastik tidak valid atau berat harus lebih dari 0 kg.',
        };
      }

      // Guardrail server 1: pastikan pengepul ada & ambil tarif asli dari DB
      const { data: collector, error: colErr } = await supabase
        .from('collectors')
        .select('*')
        .eq('id', collectorId)
        .maybeSingle();
      if (colErr) throw new Error(formatErrorMessage(colErr));
      if (!collector) {
        return { error: `Pengepul dengan ID ${collectorId} tidak ditemukan.` };
      }

      const minPickupKg = Number(collector.min_pickup_kg ?? 0);
      if (weight + 0.001 < minPickupKg) {
        return {
          error: `Berat ${weight} kg belum memenuhi minimum angkut ${collector.name} (${minPickupKg} kg).`,
        };
      }

      // Guardrail server 2: cegah oversell terhadap stok bebas (unplanned_kg)
      const summary = (await executeAgentTool('get_warehouse_summary', {})) as {
        breakdown: Array<{ plastic_type: string; unplanned_kg: number }>;
      };
      const row = summary.breakdown.find((b) => b.plastic_type === plasticType);
      const unplannedKg = row?.unplanned_kg ?? 0;
      if (weight > unplannedKg + 0.001) {
        return {
          error: `Stok bebas ${plasticType} tidak mencukupi (tersedia ${unplannedKg} kg, diminta ${weight} kg).`,
        };
      }

      // Guardrail server 3: hitung ulang nilai rupiah agar model tidak bisa mengarang harga
      const pricePerKg = Number(collector.price_per_kg?.[plasticType] ?? 0);
      if (pricePerKg <= 0) {
        return {
          error: `${collector.name} tidak menerima jenis plastik ${plasticType}.`,
        };
      }

      const grossValue = Math.round(pricePerKg * weight);
      const shippingCost = Math.round(Number(collector.shipping_cost ?? 0));
      const netValue = grossValue - shippingCost;

      if (netValue <= 0) {
        return {
          error: `Margin bersih ke ${collector.name} tidak menguntungkan (Rp${netValue}), draf PO dibatalkan.`,
        };
      }

      const { data, error } = await supabase
        .from('collector_orders')
        .insert({
          collector_id: collector.id,
          plastic_type: plasticType,
          total_weight_kg: weight,
          gross_value: grossValue,
          shipping_cost: shippingCost,
          net_value: netValue,
          status: 'DRAFT_PENDING_APPROVAL',
        })
        .select()
        .single();

      if (error) throw new Error(formatErrorMessage(error));

      return {
        order_id: data.id,
        collector_name: collector.name,
        plastic_type: data.plastic_type,
        total_weight_kg: Number(data.total_weight_kg),
        gross_value: data.gross_value,
        shipping_cost: data.shipping_cost,
        net_value: data.net_value,
        status: data.status,
      };
    }

    default:
      throw new Error(`Tool tidak dikenal: ${name}`);
  }
}