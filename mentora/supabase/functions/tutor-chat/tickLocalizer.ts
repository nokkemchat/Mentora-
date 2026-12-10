// Pixel-Exact Set-of-Mark Ink-Line Tick Localizer.
// Instead of asking an LLM to guess raw (x, y) coordinates (which drifts into blank space),
// we detect every REAL handwritten ink line directly from image pixels (pure Deno / imagescript),
// stamp numbered line tags (#1, #2, #3...) next to each line on a temporary copy of the page,
// and ask the VLM ONLY to pick { line_id, position: "mid" | "end" } for each earned mark.
// Every tick is then deterministically snapped to the real pixel-measured ink band!

import { Image } from "https://deno.land/x/imagescript@1.3.0/mod.ts";
import { encodeBase64, decodeBase64 } from "https://deno.land/std@0.224.0/encoding/base64.ts";
import { AtomicSubpartOutput, safeParseJsonObject, isMissingOrForeignSubpartNote } from "./atomicSubpartAgent.ts";

export interface InkLine {
  id: number;
  ymin: number; // 0..1000
  ymax: number; // 0..1000
  xmin: number; // 0..1000
  xmax: number; // 0..1000
  yMid: number; // 0..1000
}

// Minimal 5x7 bitmap font for digits 0-9
const DIGIT_FONT: Record<string, string[]> = {
  "0": ["01110", "10001", "10011", "10101", "11001", "10001", "01110"],
  "1": ["00100", "01100", "00100", "00100", "00100", "00100", "01110"],
  "2": ["01110", "10001", "00001", "00110", "01000", "10000", "11111"],
  "3": ["11110", "00001", "00001", "01110", "00001", "00001", "11110"],
  "4": ["00010", "00110", "01010", "10010", "11111", "00010", "00010"],
  "5": ["11111", "10000", "11110", "00001", "00001", "10001", "01110"],
  "6": ["00110", "01000", "10000", "11110", "10001", "10001", "01110"],
  "7": ["11111", "00001", "00010", "00100", "01000", "01000", "01000"],
  "8": ["01110", "10001", "10001", "01110", "10001", "10001", "01110"],
  "9": ["01110", "10001", "10001", "01111", "00001", "00010", "01100"],
};

function drawFilledRect(img: Image, x0: number, y0: number, w: number, h: number, color: number) {
  const startX = Math.max(1, Math.round(x0));
  const startY = Math.max(1, Math.round(y0));
  const endX = Math.min(img.width, Math.round(x0 + w));
  const endY = Math.min(img.height, Math.round(y0 + h));
  for (let y = startY; y <= endY; y++) {
    for (let x = startX; x <= endX; x++) {
      img.setPixelAt(x, y, color);
    }
  }
}

function drawBorderBox(img: Image, x0: number, y0: number, x1: number, y1: number, color: number) {
  drawFilledRect(img, x0, y0, x1 - x0, 1, color);
  drawFilledRect(img, x0, y1, x1 - x0, 1, color);
  drawFilledRect(img, x0, y0, 1, y1 - y0, color);
  drawFilledRect(img, x1, y0, 1, y1 - y0, color);
}

function drawDigitTag(
  img: Image,
  text: string,
  centerX: number,
  centerY: number,
  scale: number,
  textColor: number,
  bgColor: number
) {
  const charW = 5 * scale;
  const charH = 7 * scale;
  const gap = scale;
  const totalW = text.length * charW + Math.max(0, text.length - 1) * gap;
  const pad = Math.max(3, scale + 1);
  const bgX = Math.round(centerX - totalW / 2 - pad);
  const bgY = Math.round(centerY - charH / 2 - pad);
  drawFilledRect(img, bgX, bgY, totalW + pad * 2, charH + pad * 2, bgColor);

  let cursorX = Math.round(centerX - totalW / 2);
  const startY = Math.round(centerY - charH / 2);
  for (const ch of text) {
    const glyph = DIGIT_FONT[ch];
    if (glyph) {
      for (let row = 0; row < 7; row++) {
        for (let col = 0; col < 5; col++) {
          if (glyph[row][col] === "1") {
            drawFilledRect(img, cursorX + col * scale, startY + row * scale, scale - 1, scale - 1, textColor);
          }
        }
      }
    }
    cursorX += charW + gap;
  }
}

async function fetchImageBytes(imageUrl: string): Promise<Uint8Array | null> {
  try {
    if (imageUrl.startsWith("data:image/")) {
      const commaIdx = imageUrl.indexOf(",");
      if (commaIdx === -1) return null;
      return decodeBase64(imageUrl.slice(commaIdx + 1));
    }
    if (imageUrl.startsWith("http://") || imageUrl.startsWith("https://")) {
      const resp = await fetch(imageUrl);
      if (!resp.ok) return null;
      return new Uint8Array(await resp.arrayBuffer());
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Pixel-exact handwriting line detector.
 * Distinguishes real dark handwriting strokes from faint notebook ruled lines
 * using luminance thresholding + vertical column stroke thickness (>= 3 dark pixels per column).
 */
export function detectInkLines(img: Image): InkLine[] {
  const w = img.width;
  const h = img.height;

  // Exclude spiral binding / desk margin (left 13%, right 5%, top 4%, bottom 4%)
  const xStart = Math.max(1, Math.round(w * 0.13));
  const xEnd = Math.min(w, Math.round(w * 0.95));
  const yStart = Math.max(1, Math.round(h * 0.04));
  const yEnd = Math.min(h, Math.round(h * 0.96));

  // Estimate paper background luminance
  const samples: number[] = [];
  for (let y = yStart; y <= yEnd; y += 8) {
    for (let x = xStart; x <= xEnd; x += 8) {
      const c = img.getPixelAt(x, y);
      const r = (c >>> 24) & 0xff;
      const g = (c >>> 16) & 0xff;
      const b = (c >>> 8) & 0xff;
      samples.push(0.299 * r + 0.587 * g + 0.114 * b);
    }
  }
  samples.sort((a, b) => a - b);
  const paperLum = samples[Math.floor(samples.length * 0.65)] || 195;
  // Handwritten ink is much darker than paper and faint ruled notebook lines
  const inkThresh = Math.max(35, paperLum - 78);

  const step = 4;
  const gw = Math.ceil((xEnd - xStart) / step);
  const gh = Math.ceil((yEnd - yStart) / step);
  const mask = new Uint8Array(gw * gh);

  for (let gy = 0; gy < gh; gy++) {
    const py = yStart + gy * step;
    for (let gx = 0; gx < gw; gx++) {
      const px = xStart + gx * step;
      const c = img.getPixelAt(px, py);
      const r = (c >>> 24) & 0xff;
      const g = (c >>> 16) & 0xff;
      const b = (c >>> 8) & 0xff;
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      if (lum < inkThresh) {
        mask[gy * gw + gx] = 1;
      }
    }
  }

  // Strip full-width horizontal ruled lines (> 60% dark columns in a single row)
  const rowCounts = new Int32Array(gh);
  for (let gy = 0; gy < gh; gy++) {
    let cnt = 0;
    const rowOff = gy * gw;
    for (let gx = 0; gx < gw; gx++) {
      if (mask[rowOff + gx]) cnt++;
    }
    if (cnt > gw * 0.60) {
      for (let gx = 0; gx < gw; gx++) mask[rowOff + gx] = 0;
      rowCounts[gy] = 0;
    } else {
      rowCounts[gy] = cnt;
    }
  }

  // Light 3-row smoothing
  const smooth = new Float32Array(gh);
  for (let gy = 0; gy < gh; gy++) {
    let sum = 0;
    for (let d = -1; d <= 1; d++) {
      const ny = gy + d;
      if (ny >= 0 && ny < gh) sum += rowCounts[ny];
    }
    smooth[gy] = sum / 3;
  }

  const minRowInk = Math.max(4, Math.round(gw * 0.012));
  const rawBands: Array<{ y0: number; y1: number }> = [];
  let inBand = false;
  let bandStart = 0;
  for (let gy = 0; gy < gh; gy++) {
    if (!inBand && smooth[gy] >= minRowInk) {
      inBand = true;
      bandStart = gy;
    } else if (inBand && smooth[gy] < minRowInk) {
      inBand = false;
      if (gy - bandStart >= 3) {
        rawBands.push({ y0: bandStart, y1: gy - 1 });
      }
    }
  }
  if (inBand && gh - bandStart >= 3) {
    rawBands.push({ y0: bandStart, y1: gh - 1 });
  }

  // Merge tiny vertical gaps (< 0.35% page height) so broken strokes stay together
  const merged: Array<{ y0: number; y1: number }> = [];
  const maxGap = Math.max(2, Math.round((h * 0.0035) / step));
  for (const b of rawBands) {
    const prev = merged[merged.length - 1];
    if (prev && b.y0 - prev.y1 <= maxGap) {
      prev.y1 = b.y1;
    } else {
      merged.push({ ...b });
    }
  }

  // Build final InkLines: require real handwriting height (>= 1.3% page height) and
  // compute tight horizontal bounds using only columns with >= 2 dark pixels vertically
  // (ignoring 1px ruled-line tails).
  const lines: InkLine[] = [];
  for (const b of merged) {
    const py0 = yStart + b.y0 * step;
    const py1 = yStart + b.y1 * step;
    const ymin = Math.round((py0 / h) * 1000);
    const ymax = Math.round((py1 / h) * 1000);
    if (ymax - ymin < 13) continue; // Drop thin horizontal ruled lines (~4-8 units tall)

    let minGx = gw;
    let maxGx = -1;
    let totalInk = 0;
    for (let gx = 0; gx < gw; gx++) {
      let colInk = 0;
      for (let gy = b.y0; gy <= b.y1; gy++) {
        if (mask[gy * gw + gx]) colInk++;
      }
      if (colInk >= 2) {
        totalInk += colInk;
        if (gx < minGx) minGx = gx;
        if (gx > maxGx) maxGx = gx;
      }
    }
    if (maxGx <= minGx || totalInk < 12) continue;

    const px0 = xStart + minGx * step;
    const px1 = xStart + maxGx * step;
    const xmin = Math.round((px0 / w) * 1000);
    const xmax = Math.round((px1 / w) * 1000);

    lines.push({
      id: lines.length + 1,
      ymin,
      ymax,
      xmin,
      xmax,
      yMid: Math.round((ymin + ymax) / 2),
    });
  }

  return lines;
}

/**
 * Detects real ink lines on a student page and renders bold Set-of-Mark line ID tags
 * (#1, #2, #3...) in the left margin + subtle bounding outlines on a temporary image copy.
 */
export async function buildTaggedInkLineImage(
  imageUrl: string
): Promise<{ taggedDataUrl: string; lines: InkLine[] } | null> {
  try {
    const bytes = await fetchImageBytes(imageUrl);
    if (!bytes || bytes.length < 100) return null;

    const img = await Image.decode(bytes);
    if (img.width > 1000) {
      const newH = Math.round((img.height * 1000) / img.width);
      img.resize(1000, newH);
    }

    const lines = detectInkLines(img);
    if (lines.length === 0) return null;

    const w = img.width;
    const h = img.height;
    const boxColor = Image.rgbaToColor(0, 120, 255, 95);
    const tagBg = Image.rgbaToColor(220, 38, 38, 255); // High-contrast red pill right at the exact tick anchor!
    const tagFg = Image.rgbaToColor(255, 255, 255, 255);
    const scale = w >= 750 ? 2 : 1;

    for (const ln of lines) {
      const x0 = Math.round((ln.xmin / 1000) * w);
      const x1 = Math.round((ln.xmax / 1000) * w);
      const y0 = Math.round((ln.ymin / 1000) * h);
      const y1 = Math.round((ln.ymax / 1000) * h);
      const yMidPx = Math.round(((ln.ymin + ln.ymax) / 2000) * h);
      drawBorderBox(img, x0, y0, x1, y1, boxColor);
      // Place bold numbered tag DIRECTLY AT THE RIGHT END of the handwritten line (right where the red tick will sit!)
      // so the VLM reads the tag literally touching the end of the equation — NEVER tracing across the page!
      const tagX = Math.min(Math.round(w * 0.92), x1 + Math.max(16, Math.round(w * 0.025)));
      drawDigitTag(img, String(ln.id), tagX, yMidPx, scale, tagFg, tagBg);
    }

    const jpegBytes = await img.encodeJPEG(85);
    return {
      taggedDataUrl: `data:image/jpeg;base64,${encodeBase64(jpegBytes)}`,
      lines,
    };
  } catch (err) {
    console.warn("[TickLocalizer] Failed to build Set-of-Mark ink-line image:", err);
    return null;
  }
}

interface PendingTickRef {
  id: number;
  subpart: AtomicSubpartOutput;
  subpartKey: string;
  markIndex: number;
  markCode: string;
  criterion: string;
  studentPhrase: string;
  comment: string;
}

/**
 * Runs ONE dedicated Set-of-Mark ink-line anchoring call per page.
 * The model NEVER guesses (x, y) coordinates — it only selects which detected ink line_id
 * (1..K) and horizontal position ("start" | "mid" | "end") each earned mark belongs to.
 * TypeScript snaps every tick directly to the real pixel-measured ink band!
 */
export async function localizeBookletTicks(
  subparts: AtomicSubpartOutput[],
  canonicalImages: string[],
  callChatCompletion: (messages: any[], temperature?: number, seed?: number) => Promise<any>
): Promise<void> {
  if (!Array.isArray(subparts) || subparts.length === 0 || !Array.isArray(canonicalImages) || canonicalImages.length === 0) {
    return;
  }

  const byPage = new Map<number, AtomicSubpartOutput[]>();
  for (const sp of subparts) {
    const p = sp.page_index;
    if (typeof p !== "number" || p < 0 || p >= canonicalImages.length) continue;
    if ((sp as any).unattempted || isMissingOrForeignSubpartNote(sp)) continue;
    if ((Number(sp.score) || 0) <= 0) continue;
    if (!byPage.has(p)) byPage.set(p, []);
    byPage.get(p)!.push(sp);
  }

  const pageEntries = Array.from(byPage.entries());
  // Supabase Edge Functions enforce a strict ~150MB RAM and ~2s CPU limit per request.
  // Decoding/encoding images in WASM (imagescript) consumes ~200-350ms CPU per page, so:
  //   1. Only run WASM ink-line tagging on <= 3 pages (and sequentially, 1 bitmap in RAM at a time)
  //      with a hard 750ms cumulative CPU budget.
  //   2. For larger booklets (4+ pages) or once the CPU budget is spent, use the zero-CPU
  //      remote-URL tick localizer (pure fetch I/O, 0ms WASM CPU, 0MB bitmap RAM) so HTTP 546
  //      WORKER_LIMIT can NEVER occur!
  const isDedicatedWorker = Deno.env.get("ENABLE_FULL_WASM_TICKS") === "1";
  const allowWasmTagging = isDedicatedWorker || pageEntries.length <= 3;
  let wasmCpuUsedMs = 0;
  const MAX_WASM_CPU_MS = isDedicatedWorker ? 60000 : 750;

  // Prepare per-page tasks: if WASM tagging is enabled, build tagged images SEQUENTIALLY first
  // (max 1 decoded bitmap in memory at once), then fire all VLM fetch calls in parallel!
  interface PreparedPage {
    pageIdx: number;
    pageImageUrl: string;
    pendingTicks: PendingTickRef[];
    subpartList: Array<{ key: string; finalAnswer: string; subpart: AtomicSubpartOutput }>;
    tagged: { taggedDataUrl: string; lines: InkLine[] } | null;
  }

  const preparedPages: PreparedPage[] = [];
  for (const [pageIdx, pageSubs] of pageEntries) {
    const pageImageUrl = canonicalImages[pageIdx];
    if (!pageImageUrl) continue;

    const pendingTicks: PendingTickRef[] = [];
    const subpartList: Array<{ key: string; finalAnswer: string; subpart: AtomicSubpartOutput }> = [];
    let nextId = 1;

    for (const sp of pageSubs) {
      const earnedCount = Math.min(Math.max(0, Number(sp.score) || 0), Number(sp.max_score) || 0);
      if (earnedCount <= 0) continue;

      const spKey = `Q${sp.question_number}${sp.part_label}`;
      subpartList.push({
        key: spKey,
        finalAnswer: sp.student_answer_detected || "",
        subpart: sp
      });

      const earnedPoints = Array.isArray(sp.marking_points)
        ? sp.marking_points.filter((mp) => mp && mp.is_earned)
        : [];
      const hasOnePointPerMark = earnedPoints.length >= earnedCount;

      let added = 0;
      for (const mp of earnedPoints) {
        if (added >= earnedCount) break;
        const codePrefix = mp.mark_code && mp.mark_code !== "✓" ? `[${mp.mark_code}] ` : "";
        const phraseSuffix = mp.student_phrase ? ` — "${mp.student_phrase}"` : "";
        const baseComment = `${codePrefix}${mp.criterion || `Part ${sp.part_label} mark earned`}${phraseSuffix}`.trim();
        const weight = hasOnePointPerMark ? 1 : Math.max(1, Number(mp.mark_value) || 1);

        for (let w = 0; w < weight && added < earnedCount; w++) {
          pendingTicks.push({
            id: nextId++,
            subpart: sp,
            subpartKey: spKey,
            markIndex: added,
            markCode: mp.mark_code || "✓",
            criterion: mp.criterion || "",
            studentPhrase: mp.student_phrase || sp.student_answer_detected || "",
            comment: baseComment
          });
          added++;
        }
      }

      while (added < earnedCount) {
        const awardedStr = sp.marks_awarded?.[added] || `Part ${sp.part_label} mark ${added + 1} earned`;
        pendingTicks.push({
          id: nextId++,
          subpart: sp,
          subpartKey: spKey,
          markIndex: added,
          markCode: "✓",
          criterion: awardedStr,
          studentPhrase: sp.student_answer_detected || awardedStr,
          comment: awardedStr
        });
        added++;
      }
    }

    if (pendingTicks.length === 0) continue;

    let tagged: { taggedDataUrl: string; lines: InkLine[] } | null = null;
    if (allowWasmTagging && wasmCpuUsedMs < MAX_WASM_CPU_MS) {
      const tStart = Date.now();
      tagged = await buildTaggedInkLineImage(pageImageUrl);
      wasmCpuUsedMs += Date.now() - tStart;
    }

    preparedPages.push({ pageIdx, pageImageUrl, pendingTicks, subpartList, tagged });
  }

  const pageTasks = preparedPages.map(async ({ pageIdx, pageImageUrl, pendingTicks, subpartList, tagged }) => {
    const tickListText = pendingTicks.map((t) => {
      const phrase = t.studentPhrase ? ` | student wrote: "${t.studentPhrase}"` : "";
      return `${t.id}. [${t.subpartKey}] mark #${t.markIndex + 1} (${t.markCode}): ${t.criterion.slice(0, 140)}${phrase}`;
    }).join("\n");

    const subpartListText = subpartList.map((s) =>
      `- "${s.key}" (final answer: "${s.finalAnswer}")`
    ).join("\n");

    // Path A: Pixel-anchored Right-End Red Tag localization (when WASM tagging ran within CPU budget)
    if (tagged && tagged.lines.length > 0) {
      const lineById = new Map<number, InkLine>(tagged.lines.map((l) => [l.id, l]));
      const prompt = `You are an exam-script marking-point matcher.
On the attached image, EVERY real handwritten line has a RED NUMBERED TAG (1 to ${tagged.lines.length}) placed IMMEDIATELY AT THE RIGHT END of that handwritten line!

TASK 1 — MATCH EACH EARNED MARK TO ITS EXACT RED LINE TAG:
For EVERY numbered mark below, look directly at the handwritten equation/answer AND the RED NUMBERED TAG touching its right end, and choose:
- "line_id": the integer red tag number (1..${tagged.lines.length}) of the EXACT handwritten line where that mark is earned!
  * Read the red tag DIRECTLY NEXT TO the equation (e.g., if "= €715.52" has red tag 1 next to it, return 1; if "= $3940.65" has red tag 9 next to it, return 9!).
  * NEVER skip a subpart (every subpart on the page MUST have its ticks on ITS OWN lines — two DIFFERENT subparts like (c)(i) and (c)(ii) MUST NEVER share the same line_id!).
  * NEVER pick a header/title line or a crossed-out wrong line!
  * When a subpart has multiple marks across multiple handwritten lines, assign EACH mark to its OWN distinct line_id (Step 1 line, Step 2 line, Final answer line).
- "position": ALWAYS use "end" (places the tick neatly at the right end of that equation, NEVER covering words like "spent" or "2022"!). Only use "mid" if TWO separate marks are genuinely earned on the exact same single line AND the line has a clear calculation before the final answer.

EARNED MARKS TO MATCH:
${tickListText}

TASK 2 — SUBPART FINAL ANSWER LINE:
For each subpart below, return the integer red tag number (1..${tagged.lines.length}) of that subpart's FINAL ANSWER LINE (where its final boxed/concluding value sits, so the right-margin score badge aligns directly with that subpart's final line):
${subpartListText}

OUTPUT STRICTLY VALID JSON:
{
  "matches": [
    { "id": number, "line_id": number, "position": "end" | "mid" }
  ],
  "subpart_line": {
    "Q1(a)": number
  }
}`;

      try {
        const res = await callChatCompletion(
          [
            {
              role: "system",
              content: "You match each earned marking point to the exact red numbered line tag (1..N) shown at the right end of each handwritten line. Output strictly valid JSON."
            },
            {
              role: "user",
              content: [
                { type: "text", text: prompt },
                { type: "image_url", image_url: { url: tagged.taggedDataUrl, detail: "high" } }
              ]
            }
          ],
          0.0,
          42
        );

        const content = res?.data?.choices?.[0]?.message?.content;
        const parsed = typeof content === "string" ? safeParseJsonObject(content) : null;
        if (!parsed || !Array.isArray(parsed.matches)) return;

        const matchMap = new Map<number, { lineId: number; position: string }>();
        for (const m of parsed.matches) {
          const id = Number(m?.id);
          const lineId = Number(m?.line_id);
          if (Number.isFinite(id) && lineById.has(lineId)) {
            matchMap.set(id, {
              lineId,
              position: String(m?.position || "end").toLowerCase()
            });
          }
        }

        const ticksBySubpart = new Map<AtomicSubpartOutput, Array<{ x: number; y: number; comment: string }>>();
        for (const ref of pendingTicks) {
          const m = matchMap.get(ref.id);
          if (!m) continue;
          const ln = lineById.get(m.lineId)!;
          const span = Math.max(40, ln.xmax - ln.xmin);
          const rawX = m.position === "mid"
            ? Math.min(Math.round(ln.xmin + span * 0.72), 760)
            : Math.min(ln.xmax + 12, 785);
          const rawY = Math.min(Math.max(ln.yMid + 18, 30), 860);

          if (!ticksBySubpart.has(ref.subpart)) ticksBySubpart.set(ref.subpart, []);
          ticksBySubpart.get(ref.subpart)!.push({
            x: Math.min(Math.max(rawX, 140), 785),
            y: rawY,
            comment: ref.comment
          });
        }

        ticksBySubpart.forEach((ticks, sp) => {
          (sp as any).localized_ticks = ticks;
        });

        if (parsed.subpart_line && typeof parsed.subpart_line === "object") {
          for (const s of subpartList) {
            const ln = lineById.get(Number(parsed.subpart_line[s.key]));
            if (ln) s.subpart.line_y = Math.min(Math.max(ln.yMid, 35), 860);
          }
        }

        console.log(`[TickLocalizer] Page ${pageIdx}: snapped ${matchMap.size}/${pendingTicks.length} ticks onto ${tagged.lines.length} pixel-measured ink lines.`);
        return;
      } catch (err) {
        console.warn(`[TickLocalizer] Page ${pageIdx} Set-of-Mark localization failed (non-fatal):`, err);
        return;
      }
    }

    // Path B: Zero-CPU Remote-URL Tick Localizer (for large multi-page booklets, 0ms WASM CPU, 0MB RAM)
    const zeroCpuPrompt = `You are a precision exam-script tick localizer.
For EVERY earned mark below, locate the EXACT handwritten equation/answer on the attached page image and return its 0-1000 coordinates:
- "x": integer 0-1000 immediately to the RIGHT END of that specific handwritten expression/value (NEVER in the blank left margin, keep x <= 785).
- "y": integer 0-1000 on the exact vertical CENTER of that handwritten line.
- Spread multi-mark subparts across their distinct working lines (Step 1, Step 2, Final answer). Two DIFFERENT subparts must NEVER share the same coordinates.

EARNED MARKS ON THIS PAGE:
${tickListText}

SUBPART FINAL ANSWER Y:
${subpartListText}

OUTPUT STRICTLY VALID JSON:
{
  "points": [{ "id": number, "x": number, "y": number }],
  "subpart_y": { "Q1(a)": number }
}`;

    try {
      const res = await callChatCompletion(
        [
          { role: "system", content: "You locate exact 0-1000 coordinates at the right end of each earned handwritten step. Output strictly valid JSON." },
          {
            role: "user",
            content: [
              { type: "text", text: zeroCpuPrompt },
              { type: "image_url", image_url: { url: pageImageUrl, detail: "high" } }
            ]
          }
        ],
        0.0,
        42
      );
      const content = res?.data?.choices?.[0]?.message?.content;
      const parsed = typeof content === "string" ? safeParseJsonObject(content) : null;
      if (!parsed || !Array.isArray(parsed.points)) return;

      const ptMap = new Map<number, { x: number; y: number }>();
      for (const pt of parsed.points) {
        const id = Number(pt?.id);
        const rx = Number(pt?.x);
        const ry = Number(pt?.y);
        if (Number.isFinite(id) && Number.isFinite(rx) && Number.isFinite(ry) && rx >= 0 && ry >= 0) {
          const nx = rx > 0 && rx <= 1 ? Math.round(rx * 1000) : Math.round(rx);
          const ny = ry > 0 && ry <= 1 ? Math.round(ry * 1000) : Math.round(ry);
          if (nx <= 1000 && ny <= 1000) {
            ptMap.set(id, {
              x: Math.min(Math.max(nx, 140), 785),
              y: Math.min(Math.max(ny + 14, 30), 860)
            });
          }
        }
      }

      const ticksBySubpart = new Map<AtomicSubpartOutput, Array<{ x: number; y: number; comment: string }>>();
      for (const ref of pendingTicks) {
        const loc = ptMap.get(ref.id);
        if (!loc) continue;
        if (!ticksBySubpart.has(ref.subpart)) ticksBySubpart.set(ref.subpart, []);
        ticksBySubpart.get(ref.subpart)!.push({ x: loc.x, y: loc.y, comment: ref.comment });
      }
      ticksBySubpart.forEach((ticks, sp) => {
        (sp as any).localized_ticks = ticks;
      });

      if (parsed.subpart_y && typeof parsed.subpart_y === "object") {
        for (const s of subpartList) {
          const rawY = Number(parsed.subpart_y[s.key]);
          if (Number.isFinite(rawY) && rawY > 0) {
            const ny = rawY <= 1 ? Math.round(rawY * 1000) : Math.round(rawY);
            if (ny >= 35 && ny <= 860) s.subpart.line_y = ny;
          }
        }
      }
      console.log(`[TickLocalizer] Page ${pageIdx}: localized ${ptMap.size}/${pendingTicks.length} ticks (zero-CPU mode).`);
    } catch (err) {
      console.warn(`[TickLocalizer] Page ${pageIdx} zero-CPU localization failed (non-fatal):`, err);
    }
  });

  await Promise.all(pageTasks);
}
