import { env } from '../../config/env';

const EN_TO_BN_DIGITS: Record<string, string> = {
  '0': '০',
  '1': '১',
  '2': '২',
  '3': '৩',
  '4': '৪',
  '5': '৫',
  '6': '৬',
  '7': '৭',
  '8': '৮',
  '9': '৯',
};

const BN_TO_EN_DIGITS: Record<string, string> = {
  '০': '0',
  '১': '1',
  '২': '2',
  '৩': '3',
  '৪': '4',
  '৫': '5',
  '৬': '6',
  '৭': '7',
  '৮': '8',
  '৯': '9',
};

function toBnDigitsStr(input: string): string {
  return input.replace(/[0-9]/g, (d) => EN_TO_BN_DIGITS[d] ?? d);
}

function toEnDigitsStr(input: string): string {
  return input.replace(/[০-৯]/g, (d) => BN_TO_EN_DIGITS[d] ?? d);
}

/**
 * Converts formatted accounting strings (e.g., "৳ ১,৪৩০.০০", "-৳ ৩,৩০৫.০০", markdown)
 * into clean conversational phrasing so neural and device TTS pronounce every amount naturally.
 */
export function formatTextForHumanSpeech(
  rawText: string,
  locale: 'bn' | 'en'
): string {
  let out = rawText
    .replace(/[*_`#]/g, '')
    .replace(/[“”"']/g, '')
    .replace(/\s*—\s*/g, ', ')
    .replace(/\s*;\s*/g, ', ');

  // Normalize currency amounts like "-৳ ১,৪৩০.৫০" or "৳ 5,310.00"
  out = out
    .replace(
      /(^|[\s(,.:;—-])(-?)\s*৳\s*([০-৯0-9,]+(?:\.[০-৯0-9]+)?)/g,
      (_m, lead: string, neg: string, numRaw: string) => {
        const enNum = toEnDigitsStr(numRaw).replace(/,/g, '');
        const [intStr = '0', decStr = ''] = enNum.split('.');
        const poisha = decStr ? Number(decStr.padEnd(2, '0').slice(0, 2)) : 0;
        const isNeg = Boolean(neg);

        if (locale === 'bn') {
          const prefix = isNeg ? 'ঘাটতি ' : '';
          const intBn = toBnDigitsStr(intStr);
          if (poisha > 0) {
            return `${lead}${prefix}${intBn} টাকা ${toBnDigitsStr(String(poisha))} পয়সা`;
          }
          return `${lead}${prefix}${intBn} টাকা`;
        }

        const prefix = isNeg ? 'minus ' : '';
        if (poisha > 0) {
          return `${lead}${prefix}${intStr} taka and ${poisha} poisha`;
        }
        return `${lead}${prefix}${intStr} taka`;
      }
    )
    .replace(/ঘাটতি\s+ঘাটতি/g, 'ঘাটতি');

  // Convert percentage symbol, trailing zero decimals before টাকা/taka, and grouped thousands commas
  out = out.replace(/([০-৯0-9]+(?:\.[০-৯0-9]+)?)%/g, (_m, n: string) =>
    locale === 'bn' ? `${n} শতাংশ` : `${n} percent`
  );
  out = out.replace(
    /([০-৯0-9]),([০-৯0-9])/g,
    (_m, a: string, b: string) => `${a}${b}`
  );
  out = out.replace(
    /([০-৯0-9]+)\.(?:০০|00)(?=\s*(?:টাকা(?:[\s।,!?;.]|$)|taka\b))/gi,
    '$1'
  );

  return out.replace(/\s+/g, ' ').trim();
}

function wrapPcm16AsWav(pcmBase64: string, mimeType: string): string {
  const rateMatch = mimeType.match(/rate=(\d+)/i);
  const sampleRate = rateMatch?.[1] ? Number(rateMatch[1]) : 24_000;
  const pcmBuf = Buffer.from(pcmBase64, 'base64');
  const numChannels = 1;
  const bitsPerSample = 16;
  const byteRate = (sampleRate * numChannels * bitsPerSample) / 8;
  const blockAlign = (numChannels * bitsPerSample) / 8;

  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcmBuf.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16); // PCM subchunk size
  header.writeUInt16LE(1, 20); // PCM format
  header.writeUInt16LE(numChannels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcmBuf.length, 40);

  return Buffer.concat([header, pcmBuf]).toString('base64');
}

interface TtsCacheEntry {
  readonly audioBase64: string;
  readonly mimeType: string;
  readonly model: string;
  readonly expiresAt: number;
}

const ttsCache = new Map<string, TtsCacheEntry>();
const modelCooldownUntil = new Map<string, number>();
const MAX_TTS_CACHE = 100;
const TTS_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const MODEL_429_COOLDOWN_MS = 10 * 60 * 1000;

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function storeTtsCache(
  cacheKey: string,
  entry: Omit<TtsCacheEntry, 'expiresAt'>
): void {
  if (ttsCache.size >= MAX_TTS_CACHE) {
    const oldestKey = ttsCache.keys().next().value;
    if (oldestKey) ttsCache.delete(oldestKey);
  }
  ttsCache.set(cacheKey, {
    ...entry,
    expiresAt: Date.now() + TTS_CACHE_TTL_MS,
  });
}

async function synthesizeWithAzureSpeech(
  spokenText: string,
  locale: 'bn' | 'en'
): Promise<{ readonly audioBase64: string; readonly model: string } | null> {
  if (!env.AZURE_SPEECH_KEY) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 9_000);
  try {
    const voiceName =
      locale === 'en' ? 'en-US-JennyNeural' : 'bn-BD-NabanitaNeural';
    const langTag = locale === 'en' ? 'en-US' : 'bn-BD';
    const ssml = `<speak version='1.0' xml:lang='${langTag}'><voice name='${voiceName}'>${escapeXml(spokenText)}</voice></speak>`;
    const endpoint = `https://${encodeURIComponent(env.AZURE_SPEECH_REGION)}.tts.speech.microsoft.com/cognitiveservices/v1`;
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Ocp-Apim-Subscription-Key': env.AZURE_SPEECH_KEY,
        'Content-Type': 'application/ssml+xml',
        'X-Microsoft-OutputFormat': 'riff-24khz-16bit-mono-pcm',
      },
      signal: controller.signal,
      body: ssml,
    });
    if (!res.ok) return null;
    const arrayBuf = await res.arrayBuffer();
    if (arrayBuf.byteLength === 0) return null;
    return {
      audioBase64: Buffer.from(arrayBuf).toString('base64'),
      model: voiceName,
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function synthesizeWithGoogleCloudTts(
  spokenText: string,
  locale: 'bn' | 'en'
): Promise<{ readonly audioBase64: string; readonly model: string } | null> {
  if (!env.GOOGLE_TTS_API_KEY) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 9_000);
  try {
    const voiceName = locale === 'en' ? 'en-US-Wavenet-F' : 'bn-IN-Wavenet-A';
    const languageCode = locale === 'en' ? 'en-US' : 'bn-IN';
    const endpoint = `https://texttospeech.googleapis.com/v1/text:synthesize?key=${encodeURIComponent(env.GOOGLE_TTS_API_KEY)}`;
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        input: { text: spokenText },
        voice: { languageCode, name: voiceName, ssmlGender: 'FEMALE' },
        audioConfig: { audioEncoding: 'LINEAR16', sampleRateHertz: 24_000 },
      }),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as { audioContent?: string };
    if (!json.audioContent) return null;
    return {
      audioBase64: json.audioContent,
      model: voiceName,
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function synthesizeSpeechWithGemini(
  rawText: string,
  locale: 'bn' | 'en'
): Promise<{
  readonly audioBase64: string | null;
  readonly mimeType: string | null;
  readonly spokenText: string;
  readonly model: string | null;
  readonly quotaExhausted?: boolean;
}> {
  const spokenText = formatTextForHumanSpeech(rawText, locale);
  if (!spokenText) {
    return {
      audioBase64: null,
      mimeType: null,
      spokenText,
      model: null,
      quotaExhausted: false,
    };
  }

  const cacheKey = `${locale}:${spokenText}`;
  const cached = ttsCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return {
      audioBase64: cached.audioBase64,
      mimeType: cached.mimeType,
      spokenText,
      model: cached.model,
      quotaExhausted: false,
    };
  }

  let sawRateLimit = false;
  if (env.GEMINI_API_KEY) {
    const modelCandidates = [
      'gemini-3.8-flash-lite-tts',
      'gemini-3.1-flash-tts-preview',
      'gemini-3.8-flash-tts',
      'gemini-2.5-flash-preview-tts',
    ];

    const now = Date.now();
    for (const model of modelCandidates) {
      const blockedUntil = modelCooldownUntil.get(model);
      if (blockedUntil && blockedUntil > now) {
        sawRateLimit = true;
        continue;
      }

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 8_500);
      try {
        const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
        const response = await fetch(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': env.GEMINI_API_KEY,
          },
          signal: controller.signal,
          body: JSON.stringify({
            contents: [
              {
                role: 'user',
                parts: [{ text: spokenText }],
              },
            ],
            generationConfig: {
              responseModalities: ['AUDIO'],
              speechConfig: {
                voiceConfig: {
                  prebuiltVoiceConfig: {
                    voiceName: 'Aoede',
                  },
                },
              },
            },
          }),
        });

        if (!response.ok) {
          if (response.status === 429) {
            sawRateLimit = true;
            modelCooldownUntil.set(model, Date.now() + MODEL_429_COOLDOWN_MS);
            continue;
          }
          if (response.status === 404 || response.status === 503) {
            continue;
          }
          break;
        }

        const json = (await response.json()) as {
          candidates?: Array<{
            content?: {
              parts?: Array<{
                inlineData?: { data?: string; mimeType?: string };
              }>;
            };
          }>;
        };
        const inline = json.candidates?.[0]?.content?.parts?.[0]?.inlineData;
        if (!inline?.data) {
          continue;
        }

        const rawMime = (inline.mimeType ?? 'audio/wav').toLowerCase();
        const wavBase64 =
          rawMime.includes('l16') || rawMime.includes('pcm')
            ? wrapPcm16AsWav(inline.data, rawMime)
            : inline.data;

        storeTtsCache(cacheKey, {
          audioBase64: wavBase64,
          mimeType: 'audio/wav',
          model,
        });

        return {
          audioBase64: wavBase64,
          mimeType: 'audio/wav',
          spokenText,
          model,
          quotaExhausted: false,
        };
      } catch {
        continue;
      } finally {
        clearTimeout(timer);
      }
    }
  }

  // Optional high-quota backup providers (when configured in .env)
  const azureRes = await synthesizeWithAzureSpeech(spokenText, locale);
  if (azureRes) {
    storeTtsCache(cacheKey, {
      audioBase64: azureRes.audioBase64,
      mimeType: 'audio/wav',
      model: azureRes.model,
    });
    return {
      audioBase64: azureRes.audioBase64,
      mimeType: 'audio/wav',
      spokenText,
      model: azureRes.model,
      quotaExhausted: false,
    };
  }

  const googleRes = await synthesizeWithGoogleCloudTts(spokenText, locale);
  if (googleRes) {
    storeTtsCache(cacheKey, {
      audioBase64: googleRes.audioBase64,
      mimeType: 'audio/wav',
      model: googleRes.model,
    });
    return {
      audioBase64: googleRes.audioBase64,
      mimeType: 'audio/wav',
      spokenText,
      model: googleRes.model,
      quotaExhausted: false,
    };
  }

  return {
    audioBase64: null,
    mimeType: null,
    spokenText,
    model: null,
    quotaExhausted: sawRateLimit,
  };
}
