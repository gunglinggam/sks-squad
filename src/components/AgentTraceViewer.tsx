'use client';

import { useState } from 'react';
import type { AgentStep } from '@/lib/format';
import { SparklesIcon } from './Icons';

export function AgentTraceViewer({
  steps,
  title = 'Jejak Tool Calling Agen AI',
}: {
  steps: AgentStep[];
  title?: string;
}) {
  const [openIdx, setOpenIdx] = useState<number | null>(null);
  const totalMs = steps.reduce((acc, s) => acc + (s.duration_ms ?? 0), 0);

  if (!steps || steps.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50 p-4 text-xs text-slate-500">
        Belum ada jejak eksekusi tool yang tersimpan untuk proses ini.
      </div>
    );
  }

  return (
    <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs font-semibold text-slate-800">
          <SparklesIcon className="h-4 w-4 text-emerald-600" />
          <span>{title}</span>
          <span className="rounded-full bg-white px-2 py-0.5 text-[11px] font-medium text-slate-600 border border-slate-200">
            {steps.length} langkah
          </span>
        </div>
        {totalMs > 0 && (
          <span className="text-[11px] font-medium text-slate-500 tabular-nums">
            Total durasi tool: {(totalMs / 1000).toFixed(2)} dtk
          </span>
        )}
      </div>

      <ol className="space-y-2">
        {steps.map((step, idx) => {
          const isOpen = openIdx === idx;
          return (
            <li
              key={`${step.tool_name}-${idx}`}
              className="overflow-hidden rounded-lg border border-slate-200 bg-white"
            >
              <button
                type="button"
                onClick={() => setOpenIdx(isOpen ? null : idx)}
                className="flex w-full items-center justify-between gap-3 px-3 py-2.5 text-left transition hover:bg-slate-50"
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-emerald-100 text-[11px] font-bold text-emerald-800 tabular-nums">
                    {idx + 1}
                  </span>
                  <code className="truncate font-mono text-xs font-semibold text-slate-900">
                    {step.tool_name}
                  </code>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  {typeof step.duration_ms === 'number' && (
                    <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] text-slate-600 tabular-nums">
                      {step.duration_ms >= 1000
                        ? `${(step.duration_ms / 1000).toFixed(2)} dtk`
                        : `${step.duration_ms} ms`}
                    </span>
                  )}
                  <span className="text-[11px] font-medium text-emerald-700">
                    {isOpen ? 'Tutup' : 'Detail'}
                  </span>
                </div>
              </button>

              {isOpen && (
                <div className="grid gap-3 border-t border-slate-100 bg-slate-50 p-3 md:grid-cols-2">
                  <div>
                    <p className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                      Argumen Input
                    </p>
                    <pre className="max-h-52 overflow-auto rounded-lg bg-slate-900 p-2.5 text-[11px] leading-relaxed text-emerald-200">
                      {JSON.stringify(step.args ?? {}, null, 2)}
                    </pre>
                  </div>
                  <div>
                    <p className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                      Hasil Tool
                    </p>
                    <pre className="max-h-52 overflow-auto rounded-lg bg-slate-900 p-2.5 text-[11px] leading-relaxed text-slate-100">
                      {JSON.stringify(step.result ?? {}, null, 2)}
                    </pre>
                  </div>
                </div>
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}