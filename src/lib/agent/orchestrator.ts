import { createAdminSupabase } from '@/lib/supabase/server';
import { executeAgentTool } from './tools';

export interface AgentStepLog {
  tool_name: string;
  args: Record<string, unknown>;
  result: unknown;
  ts: string;
}

export async function startAgentRun(
  scope: 'DEPOSIT' | 'REDEMPTION' | 'WAREHOUSE',
  userPrompt: string,
  triggerBy?: string
) {
  const supabase = createAdminSupabase();
  const { data, error } = await supabase
    .from('agent_runs')
    .insert({ trigger_by: triggerBy ?? null, scope, user_prompt: userPrompt, final_status: 'RUNNING', steps: [] })
    .select()
    .single();
  if (error) throw error;
  return data.id as string;
}

export async function appendAgentStep(runId: string, step: AgentStepLog, existingSteps: AgentStepLog[]) {
  const nextSteps = [...existingSteps, step];
  const supabase = createAdminSupabase();
  await supabase.from('agent_runs').update({ steps: nextSteps }).eq('id', runId);
  return nextSteps;
}

export async function finishAgentRun(
  runId: string,
  finalStatus: 'WAITING_APPROVAL' | 'COMPLETED' | 'FAILED',
  relatedRefId?: string
) {
  const supabase = createAdminSupabase();
  await supabase
    .from('agent_runs')
    .update({ final_status: finalStatus, related_ref_id: relatedRefId ?? null })
    .eq('id', runId);
}

export { executeAgentTool };