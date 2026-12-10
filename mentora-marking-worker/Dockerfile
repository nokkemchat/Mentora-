FROM denoland/deno:2.1.4

WORKDIR /app

# Copy the shared tutor-chat marking engine (exact lowercase git path for Linux) and worker
COPY mentora/supabase/functions/tutor-chat ./tutor-chat
COPY mentora-marking-worker/worker.ts ./worker.ts

# Pre-cache Deno dependencies at build time for instant startup
RUN deno cache --no-check ./tutor-chat/index.ts ./worker.ts

ENV MARKING_ENGINE_URL=http://127.0.0.1:8788
ENV WORKER_CONCURRENCY=10
ENV SUBPART_CONCURRENCY=8
ENV ENABLE_FULL_WASM_TICKS=1
ENV CAIMEX_BASE_URL=https://caimex.econetai.co.zw:2052/v1
ENV CAIMEX_MODEL=qwen3.5-122b

EXPOSE 10000

CMD ["sh", "-c", "PORT=8788 deno run --no-check --allow-net --allow-env --allow-read ./tutor-chat/index.ts & sleep 2 && exec deno run --no-check --allow-net --allow-env --allow-read ./worker.ts"]
