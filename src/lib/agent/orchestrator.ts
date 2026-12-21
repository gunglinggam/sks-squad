import {
  GoogleGenAI,
  type Content,
  type FunctionDeclaration,
  type Part,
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
  warehouseToolDeclarations,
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

const MAX_WAREHOUSE_TURNS = 8;

const DEFAULT_WAREHOUSE_PROMPT =
  'Audit seluruh stok plastik siap jual di gudang BUMDes, bandingkan margin bersih semua pengepul (setelah ongkos kirim dan syarat minimum angkut), lalu buatkan draf PO paling menguntungkan hanya untuk jenis plastik yang memenuhi minimum angkut dan menghasilkan margin bersih positif.';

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
  relatedRefId?: string
) {
  const supabase = createAdminSupabase();
  const { error } = await supabase
    .from('agent_runs')
    .update({
      final_status: finalStatus,
      related_ref_id: relatedRefId ?? null,
    })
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
  let steps: AgentStepLog[] = [];
  let depositId: string | undefined;

  try {
    // Fase 1: Jalankan 1 panggilan multimodal Gemini sekaligus paralelkan lookup DB statis & cek anomali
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

      let res = await ai.models.generateContent({
        model,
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

      // 1x percobaan ulang bila model hanya membalas teks bebas tanpa tool call
      if (!rawArgs) {
        res = await ai.models.generateContent({
          model,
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

    steps = await appendAgentStep(
      runId,
      {
        tool_name: 'submit_visual_inspection',
        args: { user_note: input.userNote?.trim() || null },
        result: inspection,
        duration_ms: visionOut.durationMs,
        ts: new Date().toISOString(),
      },
      steps
    );

    steps = await appendAgentStep(
      runId,
      {
        tool_name: 'get_plastic_rates',
        args: {},
        result: ratesOut.result,
        duration_ms: ratesOut.durationMs,
        ts: new Date().toISOString(),
      },
      steps
    );

    steps = await appendAgentStep(
      runId,
      {
        tool_name: 'check_deposit_anomaly',
        args: anomalyOut.args,
        result: anomalyOut.result,
        duration_ms: anomalyOut.durationMs,
        ts: new Date().toISOString(),
      },
      steps
    );

    // Fase 2: Perhitungan poin deterministik di server (selaras seed.sql: points_per_kg)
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

    // Fase 3: Cocokkan katalog berdasarkan saldo proyeksi setelah disetujui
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
    steps = await appendAgentStep(
      runId,
      {
        tool_name: 'match_reward_catalog',
        args: { ...matchArgs, current_balance: currentBalance, deposit_points: awardedPoints },
        result: matchResult,
        duration_ms: Date.now() - tMatch,
        ts: new Date().toISOString(),
      },
      steps
    );

    // Fase 4: Simpan draf PENDING_REVIEW (HITL)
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

    steps = await appendAgentStep(
      runId,
      {
        tool_name: 'create_pending_deposit',
        args: createArgs,
        result: created,
        duration_ms: Date.now() - tCreate,
        ts: new Date().toISOString(),
      },
      steps
    );

    await finishAgentRun(runId, 'WAITING_APPROVAL', depositId);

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
    await finishAgentRun(runId, 'FAILED', depositId).catch(() => {});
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
  let steps: AgentStepLog[] = [];
  const draftedOrders: DraftedCollectorOrder[] = [];
  const draftedTypesInRun = new Set<string>();
  let finalSummary = '';

  const contents: Content[] = [{ role: 'user', parts: [{ text: userPrompt }] }];
  const declarations = warehouseToolDeclarations as unknown as FunctionDeclaration[];

  try {
    for (let turn = 0; turn < MAX_WAREHOUSE_TURNS; turn++) {
      const response = await ai.models.generateContent({
        model,
        contents,
        config: {
          systemInstruction: WAREHOUSE_AGENT_SYSTEM_PROMPT,
          tools: [{ functionDeclarations: declarations }],
          temperature: 0.1,
        },
      });

      const modelContent = response.candidates?.[0]?.content;
      if (modelContent) contents.push(modelContent);

      const functionCalls = response.functionCalls ?? [];
      if (functionCalls.length === 0) {
        finalSummary = response.text?.trim() ?? '';
        break;
      }

      const responseParts: Part[] = [];

      for (const call of functionCalls) {
        const toolName = call.name;
        if (!toolName) continue;

        const toolArgs = { ...((call.args ?? {}) as Record<string, unknown>) };
        const t0 = Date.now();
        let toolResult: Record<string, unknown>;

        try {
          if (toolName === 'draft_collector_po') {
            const normType = normalizePlasticType(toolArgs.plastic_type);
            if (draftedTypesInRun.has(normType)) {
              toolResult = {
                error: `Draf PO untuk ${normType} sudah dibuat pada eksekusi ini.`,
              };
            } else {
              toolResult = (await executeAgentTool(
                toolName,
                toolArgs
              )) as Record<string, unknown>;
              if (toolResult.order_id) {
                draftedTypesInRun.add(normType);
                draftedOrders.push(toolResult as unknown as DraftedCollectorOrder);
              }
            }
          } else {
            toolResult = (await executeAgentTool(
              toolName,
              toolArgs
            )) as Record<string, unknown>;
          }
        } catch (toolError) {
          toolResult = { error: formatErrorMessage(toolError) };
        }

        steps = await appendAgentStep(
          runId,
          {
            tool_name: toolName,
            args: toolArgs,
            result: toolResult,
            duration_ms: Date.now() - t0,
            ts: new Date().toISOString(),
          },
          steps
        );

        responseParts.push({
          functionResponse: {
            ...(call.id ? { id: call.id } : {}),
            name: toolName,
            response: { result: toolResult },
          },
        });
      }

      contents.push({ role: 'user', parts: responseParts });
    }

    const finalStatus: 'WAITING_APPROVAL' | 'COMPLETED' =
      draftedOrders.length > 0 ? 'WAITING_APPROVAL' : 'COMPLETED';

    await finishAgentRun(runId, finalStatus, draftedOrders[0]?.order_id);

    if (!finalSummary) {
      finalSummary =
        draftedOrders.length > 0
          ? draftedOrders
              .map(
                (o) =>
                  `- **${o.plastic_type}** ${o.total_weight_kg} kg → ${o.collector_name} (bersih ${formatRupiah(o.net_value)}, status: ${o.status})`
              )
              .join('\n')
          : 'Audit selesai. Tidak ada jenis plastik yang memenuhi minimum angkut dengan margin bersih positif saat ini.';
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
    await finishAgentRun(runId, 'FAILED', draftedOrders[0]?.order_id).catch(
      () => {}
    );
    throw err;
  }
}

export { executeAgentTool };