// Background Marking Worker for Ziviso / Mentora.
// Polls public.marking_jobs via atomic claim_next_marking_job() RPC,
// executes full multi-page marking against the local in-process Deno marking engine
// (ZERO 150s timeout, ZERO 150MB RAM limit, pixel-exact ticks on ALL pages),
// and persists finished scripts directly to public.marked_student_papers.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") || "";
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
const ENGINE_URL = Deno.env.get("MARKING_ENGINE_URL") || "http://127.0.0.1:8788";
const WORKER_CONCURRENCY = Math.max(1, parseInt(Deno.env.get("WORKER_CONCURRENCY") || "10", 10));
const POLL_INTERVAL_MS = Math.max(500, parseInt(Deno.env.get("POLL_INTERVAL_MS") || "2000", 10));
const HEALTH_PORT = parseInt(Deno.env.get("HEALTH_PORT") || Deno.env.get("PORT") || "0", 10);

if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
  console.error("[MarkingWorker] FATAL: SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set.");
  Deno.exit(1);
}

// Optional lightweight HTTP health endpoint (required if deployed as a Render Web Service / Free Tier)
if (HEALTH_PORT > 0 && HEALTH_PORT !== 8788) {
  Deno.serve({ port: HEALTH_PORT }, () =>
    new Response(
      JSON.stringify({
        ok: true,
        service: "mentora-marking-worker",
        concurrency: WORKER_CONCURRENCY,
        model: Deno.env.get("CAIMEX_MODEL") || "default",
      }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    )
  );
  console.log(`[MarkingWorker] Health endpoint listening on :${HEALTH_PORT}`);
}

const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false }
});

interface MarkingJob {
  id: string;
  paper_id: string;
  created_by: string | null;
  student_name: string;
  student_id_number: string | null;
  page_images: string[];
  payload: Record<string, any>;
  status: string;
  attempts: number;
  max_attempts: number;
}

async function processJob(job: MarkingJob, slotId: number): Promise<void> {
  const t0 = Date.now();
  const pageCount = Array.isArray(job.page_images) ? job.page_images.length : 0;
  console.log(`[Worker #${slotId}] Claimed job ${job.id} | Student: "${job.student_name}" (${pageCount} pages, attempt ${job.attempts}/${job.max_attempts})`);

  try {
    await supabase
      .from("marking_jobs")
      .update({ progress_message: `Marking ${pageCount} page(s) with AI Examiner...` })
      .eq("id", job.id);

    const requestBody = {
      ...(job.payload || {}),
      action: "assess_attempt",
      paper_id: job.paper_id,
      images: job.page_images,
      seed: 42,
      temperature: 0.0,
      metadata: {
        ...((job.payload && job.payload.metadata) || {}),
        student_name: job.student_name,
        student_id_number: job.student_id_number || undefined,
        role: "teacher_bulk_marking"
      }
    };

    const resp = await fetch(ENGINE_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(requestBody)
    });

    if (!resp.ok) {
      const errText = await resp.text().catch(() => `HTTP ${resp.status}`);
      throw new Error(`Marking engine returned HTTP ${resp.status}: ${errText.slice(0, 300)}`);
    }

    const data = await resp.json();
    const assessment = data?.assessment || data;
    if (!assessment || typeof assessment !== "object") {
      throw new Error("Marking engine returned empty assessment payload.");
    }

    const totalScore = Number(assessment.total_score ?? assessment.score ?? 0);
    const maxScore = Number(assessment.total_max_score ?? assessment.max_score ?? 100);
    const percentage = maxScore > 0 ? Math.round((totalScore / maxScore) * 100) : 0;

    // Extract marked_image_url if AI image edit was requested
    const markedImageUrl =
      assessment.marked_image_url ||
      assessment.pages?.find((p: any) => p?.marked_image_url)?.marked_image_url ||
      null;

    // Preserve canonical page order if sorter reordered pages
    const canonicalPageImages = Array.isArray(assessment.pages) && assessment.pages.length > 0
      ? assessment.pages.map((p: any, idx: number) => p?.original_image_url || job.page_images[idx]).filter(Boolean)
      : job.page_images;

    const { data: inserted, error: insertErr } = await supabase
      .from("marked_student_papers")
      .insert({
        paper_id: job.paper_id,
        student_name: job.student_name,
        student_id_number: job.student_id_number || null,
        total_score: totalScore,
        max_score: maxScore,
        percentage,
        page_images: canonicalPageImages,
        marked_image_url: markedImageUrl,
        assessment_result: assessment,
        created_by: job.created_by || null
      })
      .select("id")
      .single();

    if (insertErr) {
      throw new Error(`Failed to save marked_student_papers: ${insertErr.message}`);
    }

    const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
    await supabase
      .from("marking_jobs")
      .update({
        status: "completed",
        marked_paper_id: inserted?.id || null,
        progress_message: `Marked ${totalScore}/${maxScore} (${percentage}%) in ${elapsed}s`,
        error_message: null,
        completed_at: new Date().toISOString()
      })
      .eq("id", job.id);

    console.log(`[Worker #${slotId}] Completed job ${job.id} ("${job.student_name}") -> ${totalScore}/${maxScore} (${percentage}%) in ${elapsed}s`);
  } catch (err: any) {
    const msg = String(err?.message || err || "Unknown worker error").slice(0, 500);
    console.error(`[Worker #${slotId}] Failed job ${job.id} ("${job.student_name}"):`, msg);

    const canRetry = (job.attempts || 1) < (job.max_attempts || 3);
    await supabase
      .from("marking_jobs")
      .update({
        status: canRetry ? "pending" : "failed",
        started_at: null,
        progress_message: canRetry
          ? `Retrying after error (attempt ${job.attempts}/${job.max_attempts})...`
          : `Failed: ${msg}`,
        error_message: msg,
        ...(canRetry ? {} : { completed_at: new Date().toISOString() })
      })
      .eq("id", job.id);
  }
}

async function workerLoop(slotId: number): Promise<void> {
  console.log(`[Worker #${slotId}] Ready (polling every ${POLL_INTERVAL_MS}ms, engine=${ENGINE_URL})`);
  while (true) {
    try {
      const { data, error } = await supabase.rpc("claim_next_marking_job");
      if (error) {
        console.warn(`[Worker #${slotId}] claim_next_marking_job error:`, error.message);
        await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS * 2));
        continue;
      }

      const job = Array.isArray(data) ? data[0] : data;
      if (job && job.id) {
        await processJob(job as MarkingJob, slotId);
        continue; // Immediately check for next queued job
      }
    } catch (err) {
      console.warn(`[Worker #${slotId}] Poll error:`, err);
    }
    await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));
  }
}

console.log(`[MarkingWorker] Starting ${WORKER_CONCURRENCY} concurrent worker slot(s)...`);
await Promise.all(
  Array.from({ length: WORKER_CONCURRENCY }, (_, idx) => workerLoop(idx + 1))
);
