import {
  GoogleGenAI,
  type Content,
  type FunctionDeclaration,
  type Part,
} from '@google/genai';
import { createAdminSupabase } from '@/lib/supabase/server';
import { BUMDES_AGENT_SYSTEM_PROMPT } from './prompts';
import { agentToolDeclarations, executeAgentTool } from './tools';

export interface AgentStepLog {
  tool_name: string;
  args: Record<string, unknown>;
  result: unknown;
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
}

const MAX_AGENT_TURNS = 8;

function mergeReasons(
  modelReason: unknown,
  serverReason: string | null
): string | null {
  const parts: string[] = [];
  if (typeof modelReason === 'string' && modelReason.trim().length > 0) {
    parts.push(modelReason.trim());
  }
  if (serverReason && !parts.some((p) => p.includes(serverReason))) {
    parts.push(serverReason);
  }
  return parts.length > 0 ? parts.join(' ') : null;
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
  if (error) throw error;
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
  if (error) throw error;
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
  if (error) throw error;
}

export async function runDepositAgent(
  input: RunDepositAgentInput
): Promise<RunDepositAgentOutput> {
  const apiKey = process.env.GEMINI_API_KEY;
  const model = process.env.GEMINI_MODEL;

  if (!apiKey || !model) {
    throw new Error('GEMINI_API_KEY atau GEMINI_MODEL belum diisi di .env.local.');
  }

  const ai = new GoogleGenAI({ apiKey });

  const userPrompt = [
    'Analisis foto setoran botol plastik ini dan jalankan seluruh alur setoran menggunakan tool yang tersedia.',
    `Data setoran terverifikasi server:`,
    `- user_id: ${input.userId}`,
    `- image_url: ${input.imageUrl}`,
    `- image_hash: ${input.imageHash}`,
    `- user_note: ${input.userNote?.trim() || '(tidak ada catatan)'}`,
    '',
    'Urutan wajib: get_plastic_rates -> check_deposit_anomaly -> match_reward_catalog -> create_pending_deposit.',
    'Setelah draf setoran tersimpan, berikan ringkasan singkat berbahasa Indonesia: jenis plastik terdeteksi, estimasi jumlah & berat (kg), proyeksi poin, status anomali (jika ada), dan barang BUMDes yang paling dekat.',
  ].join('\n');

  const runId = await startAgentRun('DEPOSIT', userPrompt, input.userId);
  let steps: AgentStepLog[] = [];
  let depositId: string | undefined;
  let anomalyChecked = false;
  let serverAnomalyFlag = false;
  let serverAnomalyReason: string | null = null;
  let finalAnomalyFlag = false;
  let finalSummary = '';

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

  const declarations = agentToolDeclarations as unknown as FunctionDeclaration[];

  try {
    for (let turn = 0; turn < MAX_AGENT_TURNS; turn++) {
      const response = await ai.models.generateContent({
        model,
        contents,
        config: {
          systemInstruction: BUMDES_AGENT_SYSTEM_PROMPT,
          tools: [{ functionDeclarations: declarations }],
          temperature: 0.2,
        },
      });

      const modelContent = response.candidates?.[0]?.content;
      if (modelContent) {
        contents.push(modelContent);
      }

      const functionCalls = response.functionCalls ?? [];
      if (functionCalls.length === 0) {
        finalSummary = response.text?.trim() ?? '';
        break;
      }

      const responseParts: Part[] = [];

      for (const call of functionCalls) {
        const toolName = call.name;
        if (!toolName) continue;

        let toolArgs: Record<string, unknown> = {
          ...((call.args ?? {}) as Record<string, unknown>),
        };
        let toolResult: Record<string, unknown>;

        try {
          if (toolName === 'check_deposit_anomaly') {
            toolArgs = {
              user_id: input.userId,
              image_hash: input.imageHash,
            };
            const res = (await executeAgentTool(
              toolName,
              toolArgs
            )) as Record<string, unknown>;
            anomalyChecked = true;
            serverAnomalyFlag = Boolean(res.anomaly_flag);
            serverAnomalyReason =
              typeof res.anomaly_reason === 'string' ? res.anomaly_reason : null;
            toolResult = res;
          } else if (toolName === 'create_pending_deposit') {
            // Deterministic guard: pastikan cek duplikasi/lonjakan selalu terjadi di server
            if (!anomalyChecked) {
              const guardArgs = {
                user_id: input.userId,
                image_hash: input.imageHash,
              };
              const guardRes = (await executeAgentTool(
                'check_deposit_anomaly',
                guardArgs
              )) as Record<string, unknown>;
              anomalyChecked = true;
              serverAnomalyFlag = Boolean(guardRes.anomaly_flag);
              serverAnomalyReason =
                typeof guardRes.anomaly_reason === 'string'
                  ? guardRes.anomaly_reason
                  : null;
              steps = await appendAgentStep(
                runId,
                {
                  tool_name: 'check_deposit_anomaly (server_guard)',
                  args: guardArgs,
                  result: guardRes,
                  ts: new Date().toISOString(),
                },
                steps
              );
            }

            // Kunci field tepercaya dari server agar model tidak bisa memalsukan hash/user_id
            toolArgs = {
              ...toolArgs,
              user_id: input.userId,
              image_url: input.imageUrl,
              image_hash: input.imageHash,
              user_note: input.userNote?.trim() || null,
              anomaly_flag: Boolean(toolArgs.anomaly_flag) || serverAnomalyFlag,
              anomaly_reason: mergeReasons(
                toolArgs.anomaly_reason,
                serverAnomalyReason
              ),
              awarded_points: Math.max(
                0,
                Math.round(Number(toolArgs.awarded_points ?? 0))
              ),
            };

            const res = (await executeAgentTool(
              toolName,
              toolArgs
            )) as Record<string, unknown>;
            depositId = String(res.deposit_id);
            finalAnomalyFlag = Boolean(res.anomaly_flag);
            toolResult = res;
          } else {
            toolResult = (await executeAgentTool(
              toolName,
              toolArgs
            )) as Record<string, unknown>;
          }
        } catch (toolError) {
          const message =
            toolError instanceof Error ? toolError.message : String(toolError);
          toolResult = { error: message };
        }

        steps = await appendAgentStep(
          runId,
          {
            tool_name: toolName,
            args: toolArgs,
            result: toolResult,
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

    if (!depositId) {
      throw new Error(
        'Agen selesai berjalan tetapi tidak membuat draf setoran (create_pending_deposit tidak terpanggil).'
      );
    }

    await finishAgentRun(runId, 'WAITING_APPROVAL', depositId);

    return {
      runId,
      depositId,
      summary:
        finalSummary ||
        'Draf setoran berhasil dibuat dan menunggu verifikasi pengurus BUMDes.',
      anomalyFlag: finalAnomalyFlag,
      steps,
    };
  } catch (err) {
    await finishAgentRun(runId, 'FAILED', depositId).catch(() => {});
    throw err;
  }
}

export { executeAgentTool };