import {
  GoogleGenAI,
  type Content,
  type FunctionDeclaration,
} from '@google/genai';
import { createAdminSupabase } from '@/lib/supabase/server';
import { formatErrorMessage } from '@/lib/errors';
import {
  DEPOSIT_VISION_SYSTEM_PROMPT,
  WAREHOUSE_AGENT_SYSTEM_PROMPT,
} from './prompts';
import {
  depositVisionToolDeclarations,
  executeAgentTool,
  normalizePlasticType,
} from './tools';

export interface AgentStepLog {
  tool_name: string;
  args: Record<string, unknown>;
  result: unknown;
  duration_ms?: number;
  ts: string;
}

export interface RunDepositAgentInput {
  userId: string;
  imageUrl: string;
  imageHash: string;
  imageBase64: string;
  mimeType: string;
  userNote?: string;
}

export interface RunDepositAgentOutput {
  runId: string;
  depositId: string;
  summary: string;
  anomalyFlag: boolean;
  steps: AgentStepLog[];
  durationMs: number;
}

export interface RunWarehouseAgentInput {
  adminId?: string;
  userPrompt?: string;
}

export interface DraftedCollectorOrder {
  order_id: string;
  collector_name: string;
  plastic_type: string;
  total_weight_kg: number;
  gross_value: number;
  shipping_cost: number;
  net_value: number;
  status: string;
}

export interface RunWarehouseAgentOutput {
  runId: string;
  summary: string;
  draftedOrders: DraftedCollectorOrder[];
  steps: AgentStepLog[];
  finalStatus: 'WAITING_APPROVAL' | 'COMPLETED';
  durationMs: number;
}

interface VisualInspectionResult {
  detected_type: string;
  estimated_qty: number;
  estimated_weight_kg: number;
  ai_confidence: number;
  is_blurry_or_mixed: boolean;
  note_matches_image: boolean;
  visual_reason: string;
}

interface WarehouseSummaryResult {
  totals_kg_by_type: Record<string, number>;
  breakdown: Array<{
    plastic_type: string;
    approved_kg: number;
    dispatched_kg: number;
    draft_reserved_kg: number;
    available_to_sell_kg: number;
    unplanned_kg: number;
  }>;
}

interface CollectorComparisonItem {
  collector_id: string;
  collector_name: string;
  eligible: boolean;
  min_pickup_kg: number;
  price_per_kg: number;
  gross_value: number;
  shipping_cost: number;
  net_value: number;
  net_per_kg: number;
}

interface WarehouseDecisionItem {
  plastic_type: string;
  action: 'DRAFT_PO' | 'HOLD';
  collector_id?: string | null;
  reason: string;
}

const warehousePlanToolDeclarations = [
  {
    name: 'submit_warehouse_plan',
    description:
      'Mengirim keputusan final penjualan/penahanan setiap jenis plastik beserta ringkasan analisis untuk disetujui pengurus BUMDes.',
    parameters: {
      type: 'OBJECT',
      properties: {
        decisions: {
          type: 'ARRAY',
          description: 'Daftar keputusan per jenis plastik yang memiliki unplanned_kg > 0.',
          items: {
            type: 'OBJECT',
            properties: {
              plastic_type: {
                type: 'STRING',
                description: 'HDPE, PET, atau LDPE.',
              },
              action: {
                type: 'STRING',
                description: 'DRAFT_PO atau HOLD.',
              },
              collector_id: {
                type: 'STRING',
                description: 'UUID pengepul terpilih jika action = DRAFT_PO.',
              },
              reason: {
                type: 'STRING',
                description: 'Alasan singkat dalam Bahasa Indonesia.',
              },
            },
            required: ['plastic_type', 'action', 'reason'],
          },
        },
        summary_markdown: {
          type: 'STRING',
          description: 'Ringkasan terstruktur hasil audit stok dan margin pengepul (Markdown Bahasa Indonesia).',
        },
      },
      required: ['decisions', 'summary_markdown'],
    },
  },
];

const DEFAULT_WAREHOUSE_PROMPT =
  'Audit seluruh stok plastik siap jual di gudang BUMDes, bandingkan margin bersih semua pengepul (setelah ongkos kirim dan syarat minimum angkut), lalu buatkan draf PO paling menguntungkan hanya untuk jenis plastik yang memenuhi minimum angkut dan menghasilkan margin bersih positif. Beri peringatan jika ada margin sangat tipis.';

function getGeminiClient() {
  const apiKey = process.env.GEMINI_API_KEY;
  const model = process.env.GEMINI_MODEL;
  if (!apiKey || !model) {
    throw new Error('GEMINI_API_KEY atau GEMINI_MODEL belum diisi di .env.local.');
  }
  return {
    ai: new GoogleGenAI({ apiKey, apiVersion: 'v1beta' }),
    model,
  };
}

function isTransientGeminiError(err: unknown): boolean {
  const msg = formatErrorMessage(err).toUpperCase();
  return (
    msg.includes('503') ||
    msg.includes('429') ||
    msg.includes('504') ||
    msg.includes('UNAVAILABLE') ||
    msg.includes('RESOURCE_EXHAUSTED') ||
    msg.includes('HIGH DEMAND') ||
    msg.includes('OVERLOADED') ||
    msg.includes('ECONNRESET') ||
    msg.includes('ETIMEDOUT') ||
    msg.includes('ECONNABORTED') ||
    msg.includes('FETCH FAILED')
  );
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function generateWithRetry(
  ai: GoogleGenAI,
  primaryModel: string,
  request: Omit<
    Parameters<GoogleGenAI['models']['generateContent']>[0],
    'model'
  >
) {
  const fallbackModel = process.env.GEMINI_FALLBACK_MODEL?.trim();
  const useFallback = Boolean(fallbackModel && fallbackModel !== primaryModel);

  const plan = useFallback
    ? [
        { model: primaryModel, delayBeforeMs: 0 },
        { model: fallbackModel!, delayBeforeMs: 700 },
      ]
    : [
        { model: primaryModel, delayBeforeMs: 0 },
        { model: primaryModel, delayBeforeMs: 1800 },
      ];

  let lastError: unknown;

  for (const step of plan) {
    if (step.delayBeforeMs > 0) await sleep(step.delayBeforeMs);
    try {
      return await ai.models.generateContent({ ...request, model: step.model });
    } catch (err) {
      lastError = err;
      if (!isTransientGeminiError(err)) throw err;
    }
  }

  throw lastError;
}

function formatRupiah(n: number): string {
  return `Rp${Math.round(n).toLocaleString('id-ID')}`;
}

export async function startAgentRun(
  scope: 'DEPOSIT' | 'REDEMPTION' | 'WAREHOUSE',
  userPrompt: string,
  triggerBy?: string
) {
  const supabase = createAdminSupabase();
  const { data, error } = await supabase
    .from('agent_runs')
    .insert({
      trigger_by: triggerBy ?? null,
      scope,
      user_prompt: userPrompt,
      final_status: 'RUNNING',
      steps: [],
    })
    .select()
    .single();
  if (error) throw new Error(formatErrorMessage(error));
  return data.id as string;
}

export async function appendAgentStep(
  runId: string,
  step: AgentStepLog,
  existingSteps: AgentStepLog[]
) {
  const nextSteps = [...existingSteps, step];
  const supabase = createAdminSupabase();
  const { error } = await supabase
    .from('agent_runs')
    .update({ steps: nextSteps })
    .eq('id', runId);
  if (error) throw new Error(formatErrorMessage(error));
  return nextSteps;
}

export async function finishAgentRun(
  runId: string,
  finalStatus: 'WAITING_APPROVAL' | 'COMPLETED' | 'FAILED',
  relatedRefId?: string,
  stepsToSave?: AgentStepLog[]
) {
  const supabase = createAdminSupabase();
  const payload: Record<string, unknown> = {
    final_status: finalStatus,
    related_ref_id: relatedRefId ?? null,
  };
  if (stepsToSave) payload.steps = stepsToSave;
  const { error } = await supabase
    .from('agent_runs')
    .update(payload)
    .eq('id', runId);
  if (error) throw new Error(formatErrorMessage(error));
}

function parseVisualInspection(raw: Record<string, unknown>): VisualInspectionResult {
  const confidence = Number(raw.ai_confidence ?? 0);
  const weight = Number(raw.estimated_weight_kg ?? 0);
  const qty = Number(raw.estimated_qty ?? 0);
  return {
    detected_type: normalizePlasticType(raw.detected_type),
    estimated_qty: Number.isFinite(qty) && qty >= 0 ? Math.round(qty) : 0,
    estimated_weight_kg:
      Number.isFinite(weight) && weight >= 0 ? Number(weight.toFixed(2)) : 0,
    ai_confidence: Number.isFinite(confidence)
      ? Math.min(1, Math.max(0, confidence))
      : 0,
    is_blurry_or_mixed: Boolean(raw.is_blurry_or_mixed),
    note_matches_image:
      raw.note_matches_image === undefined ? true : Boolean(raw.note_matches_image),
    visual_reason:
      typeof raw.visual_reason === 'string' && raw.visual_reason.trim().length > 0
        ? raw.visual_reason.trim()
        : 'Analisis visual selesai.',
  };
}

function tryExtractJsonObject(text: string): Record<string, unknown> | null {
  const match = text.match(/\{[\s\S]*\}/);
  if (!match) return null;
  try {
    const parsed = JSON.parse(match[0]);
    return parsed && typeof parsed === 'object'
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export async function runDepositAgent(
  input: RunDepositAgentInput
): Promise<RunDepositAgentOutput> {
  const startedAt = Date.now();
  const { ai, model } = getGeminiClient();

  const userPrompt = [
    'Periksa foto setoran plastik ini dan panggil tool submit_visual_inspection satu kali.',
    `Catatan warga (verifikasi terhadap foto, jangan langsung dipercaya): ${
      input.userNote?.trim() || '(tidak ada catatan)'
    }`,
  ].join('\n');

  const runId = await startAgentRun('DEPOSIT', userPrompt, input.userId);
  const steps: AgentStepLog[] = [];
  let depositId: string | undefined;

  try {
    const visionDeclarations =
      depositVisionToolDeclarations as unknown as FunctionDeclaration[];

    const visionPromise = (async () => {
      const t0 = Date.now();
      const contents: Content[] = [
        {
          role: 'user',
          parts: [
            { text: userPrompt },
            {
              inlineData: {
                mimeType: input.mimeType,
                data: input.imageBase64,
              },
            },
          ],
        },
      ];

      let res = await generateWithRetry(ai, model, {
        contents,
        config: {
          systemInstruction: DEPOSIT_VISION_SYSTEM_PROMPT,
          tools: [{ functionDeclarations: visionDeclarations }],
          temperature: 0.1,
        },
      });

      let rawArgs: Record<string, unknown> | null =
        (res.functionCalls?.[0]?.args as Record<string, unknown> | undefined) ??
        null;

      if (!rawArgs && res.text) {
        rawArgs = tryExtractJsonObject(res.text);
      }

      if (!rawArgs) {
        res = await generateWithRetry(ai, model, {
          contents: [
            ...contents,
            {
              role: 'user',
              parts: [
                {
                  text: 'Wajib panggil function submit_visual_inspection sekarang dengan argumen lengkap.',
                },
              ],
            },
          ],
          config: {
            systemInstruction: DEPOSIT_VISION_SYSTEM_PROMPT,
            tools: [{ functionDeclarations: visionDeclarations }],
            temperature: 0,
          },
        });
        rawArgs =
          (res.functionCalls?.[0]?.args as Record<string, unknown> | undefined) ??
          (res.text ? tryExtractJsonObject(res.text) : null);
      }

      if (!rawArgs) {
        throw new Error(
          'Model AI tidak mengembalikan hasil inspeksi visual terstruktur.'
        );
      }

      return {
        inspection: parseVisualInspection(rawArgs),
        durationMs: Date.now() - t0,
      };
    })();

    const ratesPromise = (async () => {
      const t0 = Date.now();
      const result = (await executeAgentTool('get_plastic_rates', {})) as {
        rates: Array<{
          code: string;
          label: string;
          points_per_unit: number;
          points_per_kg: number;
        }>;
      };
      return { result, durationMs: Date.now() - t0 };
    })();

    const anomalyPromise = (async () => {
      const t0 = Date.now();
      const args = { user_id: input.userId, image_hash: input.imageHash };
      const result = (await executeAgentTool('check_deposit_anomaly', args)) as {
        anomaly_flag: boolean;
        anomaly_reason: string | null;
        recent_deposits_24h: number;
      };
      return { args, result, durationMs: Date.now() - t0 };
    })();

    const balancePromise = (async () => {
      const supabase = createAdminSupabase();
      const { data } = await supabase
        .from('user_point_balances')
        .select('balance')
        .eq('user_id', input.userId)
        .maybeSingle();
      return Number(data?.balance ?? 0);
    })();

    const [visionOut, ratesOut, anomalyOut, currentBalance] = await Promise.all([
      visionPromise,
      ratesPromise,
      anomalyPromise,
      balancePromise,
    ]);

    const { inspection } = visionOut;
    const nowIso = new Date().toISOString();

    steps.push(
      {
        tool_name: 'submit_visual_inspection',
        args: { user_note: input.userNote?.trim() || null },
        result: inspection,
        duration_ms: visionOut.durationMs,
        ts: nowIso,
      },
      {
        tool_name: 'get_plastic_rates',
        args: {},
        result: ratesOut.result,
        duration_ms: ratesOut.durationMs,
        ts: nowIso,
      },
      {
        tool_name: 'check_deposit_anomaly',
        args: anomalyOut.args,
        result: anomalyOut.result,
        duration_ms: anomalyOut.durationMs,
        ts: nowIso,
      }
    );

    const matchedRate =
      ratesOut.result.rates.find(
        (r) => normalizePlasticType(r.code) === inspection.detected_type
      ) ?? null;

    const awardedPoints =
      matchedRate && inspection.estimated_weight_kg > 0
        ? Math.round(
            inspection.estimated_weight_kg * Number(matchedRate.points_per_kg)
          )
        : 0;

    const anomalyReasons: string[] = [];
    if (anomalyOut.result.anomaly_flag && anomalyOut.result.anomaly_reason) {
      anomalyReasons.push(anomalyOut.result.anomaly_reason);
    }
    if (inspection.detected_type === 'UNKNOWN' || !matchedRate) {
      anomalyReasons.push(
        'Jenis plastik tidak teridentifikasi sebagai HDPE, PET, atau LDPE.'
      );
    }
    if (inspection.is_blurry_or_mixed) {
      anomalyReasons.push(`Kondisi foto perlu dicek: ${inspection.visual_reason}`);
    }
    if (!inspection.note_matches_image) {
      anomalyReasons.push(
        'Catatan warga tidak sesuai dengan objek yang terlihat di foto.'
      );
    }
    if (inspection.ai_confidence < 0.75) {
      anomalyReasons.push(
        `Skor keyakinan AI rendah (${inspection.ai_confidence.toFixed(2)} < 0.75).`
      );
    }
    if (inspection.estimated_weight_kg <= 0) {
      anomalyReasons.push('Estimasi berat plastik 0 kg, perlu penimbangan manual.');
    }

    const finalAnomalyFlag = anomalyReasons.length > 0;
    const finalAnomalyReason = finalAnomalyFlag ? anomalyReasons.join(' ') : null;

    const projectedTotalBalance = currentBalance + awardedPoints;
    const tMatch = Date.now();
    const matchArgs = { projected_points: projectedTotalBalance };
    const matchResult = (await executeAgentTool(
      'match_reward_catalog',
      matchArgs
    )) as {
      affordable: Array<{ name: string; point_price: number }>;
      next_target: { name: string; point_price: number } | null;
    };

    steps.push({
      tool_name: 'match_reward_catalog',
      args: {
        ...matchArgs,
        current_balance: currentBalance,
        deposit_points: awardedPoints,
      },
      result: matchResult,
      duration_ms: Date.now() - tMatch,
      ts: new Date().toISOString(),
    });

    const tCreate = Date.now();
    const createArgs = {
      user_id: input.userId,
      image_url: input.imageUrl,
      image_hash: input.imageHash,
      user_note: input.userNote?.trim() || null,
      detected_type: inspection.detected_type,
      estimated_qty: inspection.estimated_qty,
      estimated_weight_kg: inspection.estimated_weight_kg,
      ai_confidence: inspection.ai_confidence,
      anomaly_flag: finalAnomalyFlag,
      anomaly_reason: finalAnomalyReason,
      awarded_points: awardedPoints,
    };
    const created = (await executeAgentTool(
      'create_pending_deposit',
      createArgs
    )) as { deposit_id: string; status: string; anomaly_flag: boolean };
    depositId = created.deposit_id;

    steps.push({
      tool_name: 'create_pending_deposit',
      args: createArgs,
      result: created,
      duration_ms: Date.now() - tCreate,
      ts: new Date().toISOString(),
    });

    await finishAgentRun(runId, 'WAITING_APPROVAL', depositId, steps);

    const bestAffordable =
      matchResult.affordable.length > 0
        ? matchResult.affordable[matchResult.affordable.length - 1]
        : null;

    const rewardLine = matchResult.next_target
      ? `Proyeksi saldo setelah disetujui: ${projectedTotalBalance.toLocaleString('id-ID')} poin (kurang ${(matchResult.next_target.point_price - projectedTotalBalance).toLocaleString('id-ID')} poin menuju **${matchResult.next_target.name}**).`
      : bestAffordable
      ? `Proyeksi saldo setelah disetujui: ${projectedTotalBalance.toLocaleString('id-ID')} poin (cukup untuk menukar **${bestAffordable.name}**).`
      : `Proyeksi saldo setelah disetujui: ${projectedTotalBalance.toLocaleString('id-ID')} poin.`;

    const summary = [
      `Draf setoran **${depositId}** tersimpan berstatus **PENDING_REVIEW** (menunggu verifikasi pengurus BUMDes).`,
      `- **Jenis terdeteksi:** ${inspection.detected_type} (keyakinan: ${inspection.ai_confidence.toFixed(2)})`,
      `- **Estimasi jumlah & berat:** ${inspection.estimated_qty} unit, ±${inspection.estimated_weight_kg.toFixed(2)} kg`,
      `- **Proyeksi poin (tarif kg):** ${awardedPoints.toLocaleString('id-ID')} poin${matchedRate ? ` (${matchedRate.points_per_kg} poin/kg)` : ''}`,
      `- **Status anomali:** ${finalAnomalyFlag ? `Perlu cek manual — ${finalAnomalyReason}` : 'Aman (tidak ada anomali terdeteksi)'}`,
      `- **Rekomendasi toko BUMDes:** ${rewardLine}`,
    ].join('\n');

    return {
      runId,
      depositId,
      summary,
      anomalyFlag: finalAnomalyFlag,
      steps,
      durationMs: Date.now() - startedAt,
    };
  } catch (err) {
    await finishAgentRun(runId, 'FAILED', depositId, steps).catch(() => {});
    throw err;
  }
}

export async function runWarehouseAgent(
  input: RunWarehouseAgentInput = {}
): Promise<RunWarehouseAgentOutput> {
  const startedAt = Date.now();
  const { ai, model } = getGeminiClient();
  const userPrompt = input.userPrompt?.trim() || DEFAULT_WAREHOUSE_PROMPT;

  const runId = await startAgentRun('WAREHOUSE', userPrompt, input.adminId);
  const steps: AgentStepLog[] = [];
  const draftedOrders: DraftedCollectorOrder[] = [];

  try {
    // Fase 1: Ambil ringkasan gudang & bandingkan semua pengepul secara paralel
    const tSum = Date.now();
    const summary = (await executeAgentTool(
      'get_warehouse_summary',
      {}
    )) as WarehouseSummaryResult;

    steps.push({
      tool_name: 'get_warehouse_summary',
      args: {},
      result: summary,
      duration_ms: Date.now() - tSum,
      ts: new Date().toISOString(),
    });

    const unplannedItems = summary.breakdown.filter((b) => b.unplanned_kg > 0);

    if (unplannedItems.length === 0) {
      const emptySummary =
        'Audit gudang selesai. Saat ini **tidak ada stok plastik bebas (`unplanned_kg = 0`)** yang perlu dibuatkan draf PO baru — seluruh stok sudah masuk draf menunggu persetujuan atau telah dikirim.';
      await finishAgentRun(runId, 'COMPLETED', undefined, steps);
      return {
        runId,
        summary: emptySummary,
        draftedOrders: [],
        steps,
        finalStatus: 'COMPLETED',
        durationMs: Date.now() - startedAt,
      };
    }

    const comparisonsOut = await Promise.all(
      unplannedItems.map(async (item) => {
        const t0 = Date.now();
        const args = {
          plastic_type: item.plastic_type,
          total_weight_kg: item.unplanned_kg,
        };
        const result = (await executeAgentTool(
          'compare_collector_prices',
          args
        )) as {
          plastic_type: string;
          total_weight_kg: number;
          comparison: CollectorComparisonItem[];
        };
        return { args, result, durationMs: Date.now() - t0 };
      })
    );

    for (const c of comparisonsOut) {
      steps.push({
        tool_name: 'compare_collector_prices',
        args: c.args,
        result: c.result,
        duration_ms: c.durationMs,
        ts: new Date().toISOString(),
      });
    }

    // Fase 2: Satu panggilan Gemini untuk menentukan keputusan & menyusun analisis bisnis
    const planDeclarations =
      warehousePlanToolDeclarations as unknown as FunctionDeclaration[];

    const promptText = [
      `Instruksi pengurus BUMDes: ${userPrompt}`,
      '',
      'Data stok gudang saat ini (JSON):',
      JSON.stringify(summary.breakdown),
      '',
      'Perbandingan harga seluruh pengepul per jenis plastik yang memiliki unplanned_kg > 0 (JSON):',
      JSON.stringify(comparisonsOut.map((c) => c.result)),
      '',
      'Wajib panggil tool submit_warehouse_plan satu kali.',
    ].join('\n');

    const contents: Content[] = [{ role: 'user', parts: [{ text: promptText }] }];
    const tPlan = Date.now();

    let res = await generateWithRetry(ai, model, {
      contents,
      config: {
        systemInstruction: WAREHOUSE_AGENT_SYSTEM_PROMPT,
        tools: [{ functionDeclarations: planDeclarations }],
        temperature: 0.1,
      },
    });

    let rawArgs: Record<string, unknown> | null =
      (res.functionCalls?.[0]?.args as Record<string, unknown> | undefined) ??
      (res.text ? tryExtractJsonObject(res.text) : null);

    if (!rawArgs) {
      res = await generateWithRetry(ai, model, {
        contents: [
          ...contents,
          {
            role: 'user',
            parts: [
              {
                text: 'Wajib panggil function submit_warehouse_plan sekarang dengan array decisions dan summary_markdown.',
              },
            ],
          },
        ],
        config: {
          systemInstruction: WAREHOUSE_AGENT_SYSTEM_PROMPT,
          tools: [{ functionDeclarations: planDeclarations }],
          temperature: 0,
        },
      });
      rawArgs =
        (res.functionCalls?.[0]?.args as Record<string, unknown> | undefined) ??
        (res.text ? tryExtractJsonObject(res.text) : null);
    }

    if (!rawArgs) {
      throw new Error(
        'Model AI tidak mengembalikan keputusan rencana gudang terstruktur.'
      );
    }

    const rawDecisions = Array.isArray(rawArgs.decisions) ? rawArgs.decisions : [];
    const decisions: WarehouseDecisionItem[] = rawDecisions
      .filter((d): d is Record<string, unknown> => Boolean(d && typeof d === 'object'))
      .map((d) => ({
        plastic_type: normalizePlasticType(d.plastic_type),
        action:
          String(d.action ?? 'HOLD').trim().toUpperCase() === 'DRAFT_PO'
            ? 'DRAFT_PO'
            : 'HOLD',
        collector_id: typeof d.collector_id === 'string' ? d.collector_id.trim() : null,
        reason:
          typeof d.reason === 'string' && d.reason.trim()
            ? d.reason.trim()
            : 'Keputusan dihitung berdasarkan margin bersih.',
      }));

    let finalSummary =
      typeof rawArgs.summary_markdown === 'string'
        ? rawArgs.summary_markdown.trim()
        : '';

    steps.push({
      tool_name: 'submit_warehouse_plan',
      args: { prompt: userPrompt },
      result: { decisions, summary_length: finalSummary.length },
      duration_ms: Date.now() - tPlan,
      ts: new Date().toISOString(),
    });

    // Fase 3: Eksekusi draf PO secara paralel dengan guardrail server penuh
    const unplannedMap = new Map(
      unplannedItems.map((u) => [u.plastic_type, u.unplanned_kg])
    );
    const seenTypes = new Set<string>();
    const poTasks = decisions.filter((d) => {
      if (d.action !== 'DRAFT_PO' || !d.collector_id) return false;
      if (!unplannedMap.has(d.plastic_type) || seenTypes.has(d.plastic_type)) {
        return false;
      }
      seenTypes.add(d.plastic_type);
      return true;
    });

    const poResults = await Promise.all(
      poTasks.map(async (d) => {
        const t0 = Date.now();
        const args = {
          collector_id: d.collector_id!,
          plastic_type: d.plastic_type,
          total_weight_kg: unplannedMap.get(d.plastic_type)!,
        };
        try {
          const result = (await executeAgentTool(
            'draft_collector_po',
            args
          )) as Record<string, unknown>;
          return { args, result, durationMs: Date.now() - t0 };
        } catch (err) {
          return {
            args,
            result: { error: formatErrorMessage(err) },
            durationMs: Date.now() - t0,
          };
        }
      })
    );

    for (const pr of poResults) {
      steps.push({
        tool_name: 'draft_collector_po',
        args: pr.args,
        result: pr.result,
        duration_ms: pr.durationMs,
        ts: new Date().toISOString(),
      });
      if (pr.result.order_id) {
        draftedOrders.push(pr.result as unknown as DraftedCollectorOrder);
      }
    }

    const finalStatus: 'WAITING_APPROVAL' | 'COMPLETED' =
      draftedOrders.length > 0 ? 'WAITING_APPROVAL' : 'COMPLETED';

    await finishAgentRun(runId, finalStatus, draftedOrders[0]?.order_id, steps);

    if (!finalSummary) {
      finalSummary =
        draftedOrders.length > 0
          ? draftedOrders
              .map(
                (o) =>
                  `- **${o.plastic_type}** ${o.total_weight_kg} kg → ${o.collector_name} (bersih ${formatRupiah(o.net_value)}, status: ${o.status})`
              )
              .join('\n')
          : 'Audit selesai. Tidak ada draf PO baru yang dibuat saat ini.';
    }

    return {
      runId,
      summary: finalSummary,
      draftedOrders,
      steps,
      finalStatus,
      durationMs: Date.now() - startedAt,
    };
  } catch (err) {
    await finishAgentRun(
      runId,
      'FAILED',
      draftedOrders[0]?.order_id,
      steps
    ).catch(() => {});
    throw err;
  }
}

export { executeAgentTool };