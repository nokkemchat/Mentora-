CREATE TABLE IF NOT EXISTS public.marking_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  paper_id uuid NOT NULL REFERENCES public.papers(id) ON DELETE CASCADE,
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  student_name text NOT NULL,
  student_id_number text,
  page_images jsonb NOT NULL DEFAULT '[]'::jsonb,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'completed', 'failed')),
  progress_message text DEFAULT 'Queued for marking...',
  attempts integer NOT NULL DEFAULT 0,
  max_attempts integer NOT NULL DEFAULT 3,
  marked_paper_id uuid REFERENCES public.marked_student_papers(id) ON DELETE SET NULL,
  error_message text,
  created_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  completed_at timestamptz
);

CREATE INDEX IF NOT EXISTS idx_marking_jobs_status_created ON public.marking_jobs (status, created_at);
CREATE INDEX IF NOT EXISTS idx_marking_jobs_paper_id ON public.marking_jobs (paper_id, created_at DESC);

ALTER TABLE public.marking_jobs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Authenticated users can insert marking_jobs" ON public.marking_jobs;
CREATE POLICY "Authenticated users can insert marking_jobs"
  ON public.marking_jobs FOR INSERT TO authenticated
  WITH CHECK (true);

DROP POLICY IF EXISTS "Authenticated users can read marking_jobs" ON public.marking_jobs;
CREATE POLICY "Authenticated users can read marking_jobs"
  ON public.marking_jobs FOR SELECT TO authenticated
  USING (true);

DROP POLICY IF EXISTS "Authenticated users can update own marking_jobs" ON public.marking_jobs;
CREATE POLICY "Authenticated users can update own marking_jobs"
  ON public.marking_jobs FOR UPDATE TO authenticated
  USING (created_by = auth.uid() OR created_by IS NULL);

CREATE OR REPLACE FUNCTION public.claim_next_marking_job()
RETURNS SETOF public.marking_jobs
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  claimed_job public.marking_jobs;
BEGIN
  UPDATE public.marking_jobs
  SET status = 'pending',
      progress_message = 'Re-queued after worker timeout...',
      started_at = NULL
  WHERE status = 'processing'
    AND started_at < now() - interval '10 minutes'
    AND attempts < max_attempts;

  SELECT *
  INTO claimed_job
  FROM public.marking_jobs
  WHERE status = 'pending'
    AND attempts < max_attempts
  ORDER BY created_at ASC
  FOR UPDATE SKIP LOCKED
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  UPDATE public.marking_jobs
  SET status = 'processing',
      attempts = attempts + 1,
      started_at = now(),
      progress_message = 'Starting AI examiner...'
  WHERE id = claimed_job.id
  RETURNING * INTO claimed_job;

  RETURN NEXT claimed_job;
END;
$$;
