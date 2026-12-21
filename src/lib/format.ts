export const DEMO_WARGA_ID = '11111111-1111-1111-1111-111111111111';
export const DEMO_ADMIN_ID = '22222222-2222-2222-2222-222222222222';

export function formatRupiah(value: number): string {
  const rounded = Math.round(Number(value || 0));
  const prefix = rounded < 0 ? '-Rp' : 'Rp';
  return `${prefix}${Math.abs(rounded).toLocaleString('id-ID')}`;
}

export function formatPoints(value: number): string {
  return Math.round(Number(value || 0)).toLocaleString('id-ID');
}

export function formatWeight(value: number): string {
  return `${Number(value || 0).toLocaleString('id-ID', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })} kg`;
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '-';
  try {
    return new Date(iso).toLocaleString('id-ID', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

export function getPlasticBadgeClass(type: string | null | undefined): string {
  const t = String(type ?? '').toUpperCase();
  if (t === 'HDPE') return 'bg-emerald-50 text-emerald-700 border-emerald-200';
  if (t === 'PET') return 'bg-sky-50 text-sky-700 border-sky-200';
  if (t === 'LDPE') return 'bg-amber-50 text-amber-700 border-amber-200';
  return 'bg-slate-100 text-slate-600 border-slate-200';
}

export function getStatusBadge(status: string): { label: string; cls: string } {
  switch (status) {
    case 'PENDING_REVIEW':
    case 'DRAFT_PENDING_APPROVAL':
    case 'WAITING_APPROVAL':
      return {
        label:
          status === 'PENDING_REVIEW'
            ? 'Menunggu Verifikasi'
            : status === 'DRAFT_PENDING_APPROVAL'
            ? 'Draf Menunggu HITL'
            : 'Menunggu Persetujuan',
        cls: 'bg-amber-50 text-amber-800 border-amber-200',
      };
    case 'APPROVED':
    case 'APPROVED_DISPATCHED':
    case 'COMPLETED':
      return {
        label:
          status === 'APPROVED'
            ? 'Disetujui'
            : status === 'APPROVED_DISPATCHED'
            ? 'Disetujui & Dikirim'
            : 'Selesai',
        cls: 'bg-emerald-50 text-emerald-700 border-emerald-200',
      };
    case 'RESERVED':
      return {
        label: 'Siap Diambil',
        cls: 'bg-sky-50 text-sky-700 border-sky-200',
      };
    case 'REJECTED':
    case 'CANCELLED':
    case 'FAILED':
      return {
        label:
          status === 'REJECTED'
            ? 'Ditolak'
            : status === 'CANCELLED'
            ? 'Dibatalkan'
            : 'Gagal',
        cls: 'bg-rose-50 text-rose-700 border-rose-200',
      };
    default:
      return {
        label: status,
        cls: 'bg-slate-100 text-slate-700 border-slate-200',
      };
  }
}

export interface AgentStep {
  tool_name: string;
  args: Record<string, unknown>;
  result: unknown;
  duration_ms?: number;
  ts: string;
}

export interface AgentRunRecord {
  id: string;
  scope: 'DEPOSIT' | 'REDEMPTION' | 'WAREHOUSE';
  user_prompt: string;
  steps: AgentStep[];
  final_status: string;
  related_ref_id: string | null;
  created_at: string;
}

export interface ProfileRecord {
  id: string;
  email: string;
  full_name: string;
  role: 'WARGA' | 'ADMIN_BUMDES';
  wallet_code: string;
  saving_goal_label: string;
  saving_goal_points: number;
}

export interface PlasticRateRecord {
  id: string;
  code: string;
  label: string;
  points_per_unit: number;
  points_per_kg: number;
}

export interface DepositRecord {
  id: string;
  user_id: string;
  image_url: string;
  image_hash: string;
  user_note: string | null;
  detected_type: string | null;
  estimated_qty: number;
  estimated_weight_kg: number;
  ai_confidence: number | null;
  ai_result: { summary?: string; agent_run_id?: string } | null;
  anomaly_flag: boolean;
  anomaly_reason: string | null;
  awarded_points: number;
  status: 'PENDING_REVIEW' | 'APPROVED' | 'REJECTED';
  review_note: string | null;
  created_at: string;
  reviewed_at: string | null;
  user: ProfileRecord | null;
}

export interface LedgerRecord {
  id: string;
  delta: number;
  tx_type: string;
  note: string | null;
  created_at: string;
}

export interface ProductRecord {
  id: string;
  name: string;
  category: string;
  point_price: number;
  stock_available: number;
  stock_reserved: number;
  is_active: boolean;
}

export interface RedemptionRecord {
  id: string;
  user_id: string;
  product_id: string;
  qty: number;
  total_points: number;
  voucher_code: string;
  status: 'RESERVED' | 'COMPLETED' | 'CANCELLED';
  created_at: string;
  verified_at: string | null;
  product: ProductRecord | null;
  user: ProfileRecord | null;
}

export interface CollectorRecord {
  id: string;
  name: string;
  min_pickup_kg: number;
  shipping_cost: number;
  price_per_kg: Record<string, number>;
}

export interface CollectorOrderRecord {
  id: string;
  collector_id: string;
  plastic_type: string;
  total_weight_kg: number;
  gross_value: number;
  shipping_cost: number;
  net_value: number;
  status: 'DRAFT_PENDING_APPROVAL' | 'APPROVED_DISPATCHED' | 'REJECTED';
  created_at: string;
  approved_at: string | null;
  collector: CollectorRecord | null;
}

export interface WarehouseBreakdownRow {
  plastic_type: string;
  approved_kg: number;
  dispatched_kg: number;
  draft_reserved_kg: number;
  available_to_sell_kg: number;
  unplanned_kg: number;
}

export interface OverviewPayload {
  ok: boolean;
  error?: string;
  warga_profile: ProfileRecord | null;
  admin_profile: ProfileRecord | null;
  balance: number;
  plastic_rates: PlasticRateRecord[];
  deposits: DepositRecord[];
  ledger: LedgerRecord[];
  products: ProductRecord[];
  redemptions: RedemptionRecord[];
  collectors: CollectorRecord[];
  orders: CollectorOrderRecord[];
  warehouse_summary: {
    totals_kg_by_type: Record<string, number>;
    breakdown: WarehouseBreakdownRow[];
  };
  agent_runs: AgentRunRecord[];
}