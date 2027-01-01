import type { WorkerEnv } from './types.ts';

/**
 * Mandatory Gemini model for website AI writing evaluation.
 * Never silently fall back to another model.
 */
export const REQUIRED_WRITING_GEMINI_MODEL = 'gemini-3.5-flash-lite';
export const MAX_WRITING_AI_INPUT_CHARS = 12_000;
export const WRITING_GEMINI_TIMEOUT_MS = 25_000;

export type WritingAiErrorCategory =
  | 'rate_limit'
  | 'transient_server'
  | 'network_timeout'
  | 'model_unavailable'
  | 'auth_error'
  | 'invalid_request'
  | 'malformed_output'
  | 'config_error';

export interface WritingAiFeedback {
  correctedVersion: string;
  explanationsBurmese: string;
  coherenceComment: string;
  strengths: string[];
  improvementPriorities: string[];
  isIeltsTask: boolean;
  ieltsNote?: string;
  needsClearerSubmission: boolean;
  feedbackText: string;
  model: string;
  evaluatedAt: string;
}

export type WritingAiEvaluationResult =
  | {
      ok: true;
      feedback: WritingAiFeedback;
    }
  | {
      ok: false;
      errorCode: string;
      errorCategory: WritingAiErrorCategory;
      errorMessage: string;
      httpStatus: number | null;
      retryable: boolean;
      retryAfterMs: number | null;
    };

export const WRITING_TEACHER_SYSTEM_INSTRUCTIONS = [
  'You are a highly skilled, supportive professional English teacher reviewing a student\'s writing.',
  '',
  'Review requirements:',
  '- Preserve the student\'s intended meaning; never invent facts.',
  '- Provide a corrected version first.',
  '- Explain important grammar, vocabulary, spelling, punctuation, and sentence-structure errors in clear Burmese, with short English examples where useful.',
  '- Comment on coherence, cohesion, and organization when relevant.',
  '- Identify strengths and 2-3 practical improvement priorities.',
  '- Do not assign an IELTS band unless the writing clearly identifies itself as an IELTS task. If it is IELTS writing, give cautious criterion-based feedback and explain that an AI estimate is not an official score.',
  '- Be encouraging, specific, age-appropriate, and sufficiently detailed for website feedback.',
  '- If the submission is not English writing or is too unclear to review, politely ask for a clearer English writing submission.',
].join('\n');

export function resolveWritingGeminiApiKeys(env: WorkerEnv): string[] {
  const keys: string[] = [];
  const rawList = (env.GEMINI_API_KEYS || '').trim();
  if (rawList) {
    for (const part of rawList.split(/[,\n]/)) {
      const k = part.trim();
      if (k && !keys.includes(k)) keys.push(k);
    }
  }
  const single = (env.GEMINI_API_KEY || '').trim();
  if (single && !keys.includes(single)) {
    keys.push(single);
  }
  return keys;
}

export function resolveWritingGeminiModel(env: WorkerEnv): {
  ok: true;
  model: string;
} | {
  ok: false;
  errorCode: string;
  errorMessage: string;
} {
  const configured = (env.GEMINI_WRITING_MODEL || '').trim();
  if (!configured || configured === REQUIRED_WRITING_GEMINI_MODEL) {
    return { ok: true, model: REQUIRED_WRITING_GEMINI_MODEL };
  }
  // Never silently switch to a different model.
  return {
    ok: false,
    errorCode: 'MODEL_MISMATCH',
    errorMessage: `Configured model must be "${REQUIRED_WRITING_GEMINI_MODEL}". Automatic fallback to another model is disabled.`,
  };
}

export function sanitizeWritingAiError(
  raw: unknown,
  secrets: Array<string | undefined> = []
): string {
  let msg = raw instanceof Error ? raw.message : String(raw || 'AI evaluation error.');
  for (const s of secrets) {
    const clean = (s || '').trim();
    if (clean.length >= 6) {
      msg = msg.split(clean).join('[REDACTED]');
    }
  }
  msg = msg
    .replace(/\bAIza[0-9A-Za-z_-]{10,}\b/g, '[REDACTED]')
    .replace(/[\r\n\0]+/g, ' ')
    .trim();
  return msg.slice(0, 320);
}

export function parseRetryAfterMs(headerVal: string | null | undefined, nowMs = Date.now()): number | null {
  const raw = (headerVal || '').trim();
  if (!raw) return null;
  if (/^\d+$/.test(raw)) {
    const secs = Number(raw);
    if (Number.isFinite(secs) && secs >= 0) {
      return Math.max(30_000, Math.min(24 * 60 * 60 * 1000, secs * 1000));
    }
  }
  const dateMs = Date.parse(raw);
  if (Number.isFinite(dateMs)) {
    const delta = dateMs - nowMs;
    if (delta > 0) {
      return Math.max(30_000, Math.min(24 * 60 * 60 * 1000, delta));
    }
  }
  return null;
}

function cleanString(raw: unknown, maxLen: number): string {
  return typeof raw === 'string' ? raw.trim().slice(0, maxLen) : '';
}

function cleanStringList(raw: unknown, maxItems = 6, maxLen = 400): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const clean = item.trim().slice(0, maxLen);
    if (clean) out.push(clean);
    if (out.length >= maxItems) break;
  }
  return out;
}

function stripJsonCodeFence(raw: string): string {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return fenced ? fenced[1].trim() : trimmed;
}

export function buildFormattedFeedbackText(fb: {
  correctedVersion: string;
  explanationsBurmese: string;
  coherenceComment: string;
  strengths: string[];
  improvementPriorities: string[];
  isIeltsTask: boolean;
  ieltsNote?: string;
  needsClearerSubmission: boolean;
}): string {
  if (fb.needsClearerSubmission) {
    return [
      fb.explanationsBurmese ||
        'Please share a clearer English writing submission so I can review it properly.',
      fb.correctedVersion ? `\n${fb.correctedVersion}` : '',
    ]
      .filter(Boolean)
      .join('\n')
      .trim()
      .slice(0, 15_000);
  }

  const sections: string[] = [];
  sections.push(`Corrected Version\n${fb.correctedVersion}`);
  sections.push(`Key Explanations (မြန်မာလို ရှင်းလင်းချက်)\n${fb.explanationsBurmese}`);
  if (fb.coherenceComment) {
    sections.push(`Coherence, Cohesion & Organization\n${fb.coherenceComment}`);
  }
  if (fb.strengths.length > 0) {
    sections.push(`Strengths\n${fb.strengths.map((s) => `• ${s}`).join('\n')}`);
  }
  if (fb.improvementPriorities.length > 0) {
    sections.push(
      `Next Improvement Priorities\n${fb.improvementPriorities.map((p, i) => `${i + 1}. ${p}`).join('\n')}`
    );
  }
  if (fb.isIeltsTask && fb.ieltsNote) {
    sections.push(`IELTS Criterion-Based Feedback (AI Estimate — Not Official)\n${fb.ieltsNote}`);
  }
  return sections.join('\n\n').slice(0, 15_000);
}

/**
 * Strictly validates structured Gemini output before saving to Firestore.
 * Rejects empty, malformed, or incomplete responses so jobs never falsely mark Completed.
 */
export function parseAndValidateWritingAiResponse(
  rawText: string,
  model: string,
  nowMs = Date.now()
): { ok: true; feedback: WritingAiFeedback } | { ok: false; error: string } {
  const cleaned = stripJsonCodeFence(rawText);
  if (!cleaned) {
    return { ok: false, error: 'Gemini returned an empty response.' };
  }

  let parsed: Record<string, unknown>;
  try {
    const val = JSON.parse(cleaned);
    if (!val || typeof val !== 'object' || Array.isArray(val)) {
      return { ok: false, error: 'Gemini response must be a JSON object.' };
    }
    parsed = val as Record<string, unknown>;
  } catch {
    return { ok: false, error: 'Gemini returned malformed JSON feedback.' };
  }

  const needsClearerSubmission = parsed.needsClearerSubmission === true;
  const correctedVersion = cleanString(parsed.correctedVersion, 14_000);
  const explanationsBurmese = cleanString(parsed.explanationsBurmese, 11_000);
  const coherenceComment = cleanString(parsed.coherenceComment, 3_500);
  const strengths = cleanStringList(parsed.strengths, 6, 400);
  const improvementPriorities = cleanStringList(parsed.improvementPriorities, 5, 400);
  const isIeltsTask = parsed.isIeltsTask === true;
  const ieltsNote = isIeltsTask ? cleanString(parsed.ieltsNote, 1_800) : undefined;

  if (needsClearerSubmission) {
    const politeMsg = explanationsBurmese || correctedVersion;
    if (politeMsg.length < 15) {
      return { ok: false, error: 'Clarification message was too short or empty.' };
    }
    const base = {
      correctedVersion: correctedVersion || politeMsg,
      explanationsBurmese: politeMsg,
      coherenceComment,
      strengths,
      improvementPriorities,
      isIeltsTask: false,
      needsClearerSubmission: true,
    };
    return {
      ok: true,
      feedback: {
        ...base,
        feedbackText: buildFormattedFeedbackText(base),
        model,
        evaluatedAt: new Date(nowMs).toISOString(),
      },
    };
  }

  if (correctedVersion.length < 10) {
    return { ok: false, error: 'Feedback is missing a valid correctedVersion.' };
  }
  if (explanationsBurmese.length < 20) {
    return { ok: false, error: 'Feedback is missing detailed Burmese explanations.' };
  }
  if (strengths.length === 0 || improvementPriorities.length === 0) {
    return {
      ok: false,
      error: 'Feedback must include strengths and 2-3 practical improvement priorities.',
    };
  }
  if (isIeltsTask && (!ieltsNote || ieltsNote.length < 20)) {
    return {
      ok: false,
      error: 'IELTS task feedback must include criterion-based notes and an unofficial estimate disclaimer.',
    };
  }

  const normalized = {
    correctedVersion,
    explanationsBurmese,
    coherenceComment,
    strengths,
    improvementPriorities: improvementPriorities.slice(0, 3),
    isIeltsTask,
    ...(ieltsNote ? { ieltsNote } : {}),
    needsClearerSubmission: false,
  };
  const feedbackText = buildFormattedFeedbackText(normalized);
  if (feedbackText.length < 40) {
    return { ok: false, error: 'Formatted feedback is unexpectedly empty.' };
  }

  return {
    ok: true,
    feedback: {
      ...normalized,
      feedbackText,
      model,
      evaluatedAt: new Date(nowMs).toISOString(),
    },
  };
}

function buildEvaluationPrompt(input: {
  lessonTitle?: string;
  promptTitle?: string;
  writingType?: string;
  content: string;
}): string {
  const safeContent = (input.content || '').trim().slice(0, MAX_WRITING_AI_INPUT_CHARS);
  return [
    WRITING_TEACHER_SYSTEM_INSTRUCTIONS,
    '',
    'Assignment metadata:',
    `- Lesson: ${(input.lessonTitle || 'Writing Assignment').trim().slice(0, 200)}`,
    `- Writing Type: ${(input.writingType || 'essay').trim().slice(0, 80)}`,
    `- Prompt: ${(input.promptTitle || 'Writing Assignment').trim().slice(0, 240)}`,
    '',
    'Output strictly valid JSON matching this schema (no markdown code fences):',
    '{',
    '  "needsClearerSubmission": boolean,',
    '  "correctedVersion": "string (full corrected version preserving student meaning; put polite clarification if needsClearerSubmission is true)",',
    '  "explanationsBurmese": "string (clear Burmese explanations of important grammar, vocabulary, spelling, punctuation, and sentence-structure errors with short English examples; polite Burmese+English clarification if needsClearerSubmission is true)",',
    '  "coherenceComment": "string (comment on coherence, cohesion, and organization when relevant; empty string if not applicable)",',
    '  "strengths": ["string", "..."],',
    '  "improvementPriorities": ["string (2-3 practical improvement priorities)"],',
    '  "isIeltsTask": boolean,',
    '  "ieltsNote": "string (ONLY populate when isIeltsTask is true; give cautious criterion-based feedback and clearly explain that an AI estimate is not an official score)"',
    '}',
    '',
    'Student submission:',
    '<<<START_STUDENT_WRITING>>>',
    safeContent,
    '<<<END_STUDENT_WRITING>>>',
  ].join('\n');
}

function classifyGeminiHttpError(
  status: number,
  bodyMessage: string,
  model: string,
  retryAfterHeader: string | null,
  secrets: string[],
  nowMs: number
): WritingAiEvaluationResult {
  const safeBody = sanitizeWritingAiError(bodyMessage, secrets);
  const retryAfterMs = parseRetryAfterMs(retryAfterHeader, nowMs);

  if (status === 429) {
    return {
      ok: false,
      errorCode: 'GEMINI_RATE_LIMIT',
      errorCategory: 'rate_limit',
      errorMessage: 'AI service is temporarily busy (rate limit reached). Automatic retry is scheduled.',
      httpStatus: 429,
      retryable: true,
      retryAfterMs,
    };
  }
  if (status === 404 || (status === 400 && /model.*(not found|not supported|unavailable|invalid)/i.test(safeBody))) {
    return {
      ok: false,
      errorCode: 'MODEL_UNAVAILABLE',
      errorCategory: 'model_unavailable',
      errorMessage: `Required AI model "${model}" is unavailable or rejected by Google API. Submission preserved for admin action.`,
      httpStatus: status,
      retryable: false,
      retryAfterMs: null,
    };
  }
  if (status === 401 || status === 403 || (status === 400 && /api key|permission|credentials/i.test(safeBody))) {
    return {
      ok: false,
      errorCode: 'GEMINI_AUTH_ERROR',
      errorCategory: 'auth_error',
      errorMessage: 'AI service authentication failed. Please verify the Gemini API key configuration.',
      httpStatus: status,
      retryable: false,
      retryAfterMs: null,
    };
  }
  if (status >= 500 && status <= 504) {
    return {
      ok: false,
      errorCode: `GEMINI_HTTP_${status}`,
      errorCategory: 'transient_server',
      errorMessage: `AI service returned a temporary error (HTTP ${status}). Automatic retry is scheduled.`,
      httpStatus: status,
      retryable: true,
      retryAfterMs,
    };
  }
  return {
    ok: false,
    errorCode: `GEMINI_HTTP_${status}`,
    errorCategory: 'invalid_request',
    errorMessage: safeBody || `AI request failed with HTTP ${status}.`,
    httpStatus: status,
    retryable: false,
    retryAfterMs: null,
  };
}

let keyRotationCursor = 0;

/**
 * Evaluates a student writing submission using ONLY `gemini-3.5-flash-lite`.
 * Never silently falls back to another model.
 */
export async function evaluateWritingWithGemini(
  env: WorkerEnv,
  input: {
    lessonTitle: string;
    promptTitle: string;
    writingType: string;
    content: string;
  },
  options: {
    fetchFn?: typeof fetch;
    timeoutMs?: number;
    nowMs?: number;
  } = {}
): Promise<WritingAiEvaluationResult> {
  const nowMs = options.nowMs ?? Date.now();
  const modelCheck = resolveWritingGeminiModel(env);
  if (!modelCheck.ok) {
    return {
      ok: false,
      errorCode: modelCheck.errorCode,
      errorCategory: 'model_unavailable',
      errorMessage: modelCheck.errorMessage,
      httpStatus: null,
      retryable: false,
      retryAfterMs: null,
    };
  }
  const model = modelCheck.model;

  const keys = resolveWritingGeminiApiKeys(env);
  if (keys.length === 0) {
    return {
      ok: false,
      errorCode: 'GEMINI_KEY_MISSING',
      errorCategory: 'config_error',
      errorMessage: 'GEMINI_API_KEY is not configured on the API Worker. Submission preserved for retry.',
      httpStatus: null,
      retryable: false,
      retryAfterMs: null,
    };
  }

  const trimmedContent = (input.content || '').trim();
  if (!trimmedContent) {
    return {
      ok: false,
      errorCode: 'EMPTY_WRITING',
      errorCategory: 'invalid_request',
      errorMessage: 'Writing submission content is empty.',
      httpStatus: null,
      retryable: false,
      retryAfterMs: null,
    };
  }
  if (trimmedContent.length > MAX_WRITING_AI_INPUT_CHARS) {
    return {
      ok: false,
      errorCode: 'INPUT_TOO_LONG',
      errorCategory: 'invalid_request',
      errorMessage: `Writing submission exceeds the ${MAX_WRITING_AI_INPUT_CHARS.toLocaleString()} character limit.`,
      httpStatus: null,
      retryable: false,
      retryAfterMs: null,
    };
  }

  const startIdx = keyRotationCursor % keys.length;
  keyRotationCursor = (keyRotationCursor + 1) % keys.length;
  const fetchFn = options.fetchFn || globalThis.fetch;
  const timeoutMs = Math.max(2_000, Math.min(60_000, options.timeoutMs ?? WRITING_GEMINI_TIMEOUT_MS));
  const prompt = buildEvaluationPrompt({
    lessonTitle: input.lessonTitle,
    promptTitle: input.promptTitle,
    writingType: input.writingType,
    content: trimmedContent,
  });

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const requestBody = JSON.stringify({
    contents: [{ parts: [{ text: prompt }] }],
    generationConfig: {
      responseMimeType: 'application/json',
      temperature: 0.3,
    },
  });

  let lastFailure: WritingAiEvaluationResult | null = null;
  for (let i = 0; i < keys.length; i += 1) {
    const apiKey = keys[(startIdx + i) % keys.length];
    try {
      const res = await fetchFn(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        body: requestBody,
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (!res.ok) {
        let providerMsg = '';
        try {
          const errJson = (await res.json()) as { error?: { message?: string; status?: string } };
          providerMsg = errJson?.error?.message || errJson?.error?.status || '';
        } catch {
          providerMsg = '';
        }
        const classified = classifyGeminiHttpError(
          res.status,
          providerMsg,
          model,
          res.headers.get('retry-after'),
          keys,
          nowMs
        );
        lastFailure = classified;
        // Only try a secondary configured key on rate-limit/auth errors; NEVER switch model.
        if ((res.status === 429 || res.status === 401 || res.status === 403) && i + 1 < keys.length) {
          continue;
        }
        return classified;
      }

      const payload = (await res.json().catch(() => null)) as {
        candidates?: Array<{
          content?: { parts?: Array<{ text?: string }> };
        }>;
      } | null;
      const rawText = payload?.candidates?.[0]?.content?.parts
        ?.map((p) => (typeof p?.text === 'string' ? p.text : ''))
        .join('')
        .trim() || '';

      const validated = parseAndValidateWritingAiResponse(rawText, model, nowMs);
      if (!validated.ok) {
        return {
          ok: false,
          errorCode: 'GEMINI_MALFORMED_OUTPUT',
          errorCategory: 'malformed_output',
          errorMessage: sanitizeWritingAiError(validated.error, keys),
          httpStatus: res.status,
          retryable: true,
          retryAfterMs: null,
        };
      }
      return { ok: true, feedback: validated.feedback };
    } catch (err) {
      const safeMsg = sanitizeWritingAiError(err, keys);
      const isTimeout = /timeout|abort/i.test(safeMsg);
      lastFailure = {
        ok: false,
        errorCode: isTimeout ? 'GEMINI_TIMEOUT' : 'GEMINI_NETWORK_ERROR',
        errorCategory: 'network_timeout',
        errorMessage: isTimeout
          ? 'AI request timed out. Automatic retry is scheduled.'
          : 'Temporary network error contacting AI service. Automatic retry is scheduled.',
        httpStatus: null,
        retryable: true,
        retryAfterMs: null,
      };
      if (i + 1 < keys.length) continue;
    }
  }

  return (
    lastFailure || {
      ok: false,
      errorCode: 'GEMINI_UNKNOWN_ERROR',
      errorCategory: 'network_timeout',
      errorMessage: 'Unable to reach AI evaluation service. Automatic retry is scheduled.',
      httpStatus: null,
      retryable: true,
      retryAfterMs: null,
    }
  );
}
