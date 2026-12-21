import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { createAdminSupabase } from '@/lib/supabase/server';
import { sha256Buffer } from '@/lib/hash';
import { runDepositAgent } from '@/lib/agent/orchestrator';

export const runtime = 'nodejs';
export const maxDuration = 60;

const DEMO_WARGA_ID = '11111111-1111-1111-1111-111111111111';
const MAX_FILE_BYTES = 5 * 1024 * 1024; // 5 MB

const ALLOWED_MIME_EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

const depositMetaSchema = z.object({
  user_id: z.string().uuid().default(DEMO_WARGA_ID),
  user_note: z.string().max(300).optional(),
});

function formatErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === 'object' && err !== null) {
    const e = err as Record<string, unknown>;
    const parts = [e.message, e.details, e.hint, e.code].filter(
      (v): v is string => typeof v === 'string' && v.trim().length > 0
    );
    if (parts.length > 0) return parts.join(' | ');
    try {
      return JSON.stringify(err);
    } catch {
      return 'Gagal memproses setoran.';
    }
  }
  return typeof err === 'string' ? err : 'Gagal memproses setoran.';
}

export async function GET(req: NextRequest) {
  try {
    const supabase = createAdminSupabase();
    const { searchParams } = new URL(req.url);
    const status = searchParams.get('status');
    const userId = searchParams.get('user_id');

    let query = supabase
      .from('deposits')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(50);

    if (status) query = query.eq('status', status);
    if (userId) query = query.eq('user_id', userId);

    const { data: deposits, error } = await query;
    if (error) throw error;

    const depositIds = (deposits ?? []).map((d) => d.id);
    const userIds = Array.from(new Set((deposits ?? []).map((d) => d.user_id)));

    const [{ data: profiles }, { data: agentRuns }] = await Promise.all([
      userIds.length > 0
        ? supabase
            .from('profiles')
            .select('id, full_name, wallet_code')
            .in('id', userIds)
        : Promise.resolve({ data: [] }),
      depositIds.length > 0
        ? supabase
            .from('agent_runs')
            .select('id, related_ref_id, steps, final_status, created_at')
            .in('related_ref_id', depositIds)
        : Promise.resolve({ data: [] }),
    ]);

    const profileMap = new Map((profiles ?? []).map((p) => [p.id, p]));
    const runMap = new Map((agentRuns ?? []).map((r) => [r.related_ref_id, r]));

    const enriched = (deposits ?? []).map((d) => ({
      ...d,
      depositor: profileMap.get(d.user_id) ?? null,
      agent_run: runMap.get(d.id) ?? null,
    }));

    return NextResponse.json({ ok: true, data: enriched });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Gagal memuat setoran.';
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const supabase = createAdminSupabase();
  let uploadedPath: string | null = null;

  try {
    const formData = await req.formData();
    const file = formData.get('file');
    const rawUserId = formData.get('user_id');
    const rawNote = formData.get('user_note');

    if (!(file instanceof File)) {
      return NextResponse.json(
        { ok: false, error: 'Field file (foto botol plastik) wajib diunggah.' },
        { status: 400 }
      );
    }

    const ext = ALLOWED_MIME_EXT[file.type];
    if (!ext) {
      return NextResponse.json(
        {
          ok: false,
          error: 'Format gambar tidak didukung. Gunakan JPG, PNG, atau WEBP.',
        },
        { status: 400 }
      );
    }

    if (file.size === 0 || file.size > MAX_FILE_BYTES) {
      return NextResponse.json(
        {
          ok: false,
          error: 'Ukuran foto harus antara 1 byte hingga 5 MB.',
        },
        { status: 400 }
      );
    }

    const parsedMeta = depositMetaSchema.safeParse({
      user_id:
        typeof rawUserId === 'string' && rawUserId.trim().length > 0
          ? rawUserId.trim()
          : undefined,
      user_note:
        typeof rawNote === 'string' && rawNote.trim().length > 0
          ? rawNote.trim()
          : undefined,
    });

    if (!parsedMeta.success) {
      return NextResponse.json(
        {
          ok: false,
          error: 'Metadata setoran tidak valid.',
          details: parsedMeta.error.flatten(),
        },
        { status: 400 }
      );
    }

    const { user_id: userId, user_note: userNote } = parsedMeta.data;

    const buffer = Buffer.from(await file.arrayBuffer());
    const imageHash = sha256Buffer(buffer);
    const storagePath = `deposits/${userId}/${Date.now()}-${imageHash.slice(0, 10)}.${ext}`;

    const { error: uploadError } = await supabase.storage
      .from('deposit-photos')
      .upload(storagePath, buffer, {
        contentType: file.type,
        upsert: false,
      });

    if (uploadError) {
      throw new Error(`Upload foto gagal: ${uploadError.message}`);
    }
    uploadedPath = storagePath;

    const {
      data: { publicUrl },
    } = supabase.storage.from('deposit-photos').getPublicUrl(storagePath);

    const agentResult = await runDepositAgent({
      userId,
      imageUrl: publicUrl,
      imageHash,
      imageBase64: buffer.toString('base64'),
      mimeType: file.type,
      userNote,
    });

    const { data: deposit } = await supabase
      .from('deposits')
      .update({
        ai_result: {
          agent_run_id: agentResult.runId,
          summary: agentResult.summary,
        },
      })
      .eq('id', agentResult.depositId)
      .select()
      .single();

    return NextResponse.json(
      {
        ok: true,
        deposit,
        agent_run_id: agentResult.runId,
        summary: agentResult.summary,
        anomaly_flag: agentResult.anomalyFlag,
        steps: agentResult.steps,
      },
      { status: 201 }
    );
} catch (err) {
    console.error('[POST /api/deposits]', err);
    if (uploadedPath) {
      await supabase.storage
        .from('deposit-photos')
        .remove([uploadedPath])
        .catch(() => {});
    }
    return NextResponse.json(
      { ok: false, error: formatErrorMessage(err) },
      { status: 500 }
    );
  }
}