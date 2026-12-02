// «Нейро образ»: анализ селфи через OpenAI Vision и подбор стрижек из каталога /pricheski/.
import { HAIRCUTS, FACES, FACE_ORDER, type Face, type Len } from './haircuts';

const KEY = process.env.OPENAI_API_KEY;
// Прокси-релей для регионов, где api.openai.com недоступен (например https://relay.example.com — без /v1)
const BASE = (process.env.OPENAI_BASE_URL || 'https://api.openai.com').replace(/\/+$/, '');
const VISION_MODEL = process.env.OPENAI_VISION_MODEL || 'gpt-4.1-mini';
const IMAGE_MODEL = process.env.OPENAI_IMAGE_MODEL || 'gpt-image-2';

export const neuroOn = () => Boolean(KEY);

export type HairType = 'straight' | 'wavy' | 'curly';
export interface FaceScan {
  face: Face;
  hairType: HairType;
  hairLen: Len;
  note: string;
}

const FACE_DESC = FACE_ORDER.map((f) => `${f} — ${FACES[f].name} (${FACES[f].short})`).join('; ');

export async function analyzeFace(dataUrl: string): Promise<FaceScan> {
  const prompt = `Ты — опытный барбер-стилист. По селфи мужчины определи форму лица и волосы. Верни строго JSON без пояснений:
{"face": "<одна из: ${FACE_ORDER.join(', ')}>", "hair_type": "<straight|wavy|curly>", "hair_length": "<short|medium|long>", "note": "<1-2 предложения по-русски: что видишь и общий совет>"}
Формы лица для ориентира: ${FACE_DESC}. Оценивай по контуру лба, скул и челюсти, а не по волосам.`;
  const r = await fetch(`${BASE}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${KEY}` },
    body: JSON.stringify({
      model: VISION_MODEL,
      temperature: 0.2,
      max_tokens: 300,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: 'Отвечай только валидным JSON.' },
        { role: 'user', content: [{ type: 'text', text: prompt }, { type: 'image_url', image_url: { url: dataUrl, detail: 'low' } }] },
      ],
    }),
    signal: AbortSignal.timeout(60000),
  });
  if (!r.ok) throw new Error(`OpenAI vision: ${r.status}`);
  const j = await r.json();
  const parsed = JSON.parse(j.choices?.[0]?.message?.content || '{}');
  const face = (FACE_ORDER as string[]).includes(parsed.face) ? (parsed.face as Face) : 'oval';
  const hairType: HairType = ['straight', 'wavy', 'curly'].includes(parsed.hair_type) ? parsed.hair_type : 'straight';
  const hairLen: Len = ['short', 'medium', 'long'].includes(parsed.hair_length) ? parsed.hair_length : 'short';
  return { face, hairType, hairLen, note: String(parsed.note || '').slice(0, 400) };
}

export interface NeuroParams {
  len?: string; // short | medium | long | ''
  hair?: string; // straight | wavy | curly | ''
  style?: string; // classic | trendy | bold | ''
}

const HAIR_WORDS: Record<string, RegExp> = {
  straight: /прям/i,
  wavy: /волн/i,
  curly: /кудряв|кучеряв/i,
};
// Классика / мода / смелость — по характеру стрижки (ручная карта по слагам)
const STYLE_SETS: Record<string, RegExp> = {
  classic: /boks|poluboks|tsezar|krop|kanadka|britanka|muzhskaja-strizhka|chetka|undercut-klassik|klassik/i,
  trendy: /fade|krop|tsep|flou|shtorki|buz|mullet|tekstur/i,
  bold: /mullet|mogican|irokez|dready|top-knot|dlinn|grunge|vymlet|asymmetr/i,
};

export interface CutPick {
  slug: string;
  name: string;
  why: string;
  url: string;
}

export function matchHaircuts(scan: FaceScan, p: NeuroParams, n = 4): CutPick[] {
  const wantLen = (['short', 'medium', 'long'].includes(p.len || '') ? p.len : '') as Len | '';
  const wantHair = p.hair || '';
  const style = p.style || '';
  const scored = Object.entries(HAIRCUTS).map(([slug, c]) => {
    let s = 0;
    if (c.fits.includes(scan.face)) s += 3;
    if (c.avoid.includes(scan.face)) s -= 100;
    if (wantLen) s += c.len === wantLen ? 2 : -1;
    const hairRe = HAIR_WORDS[wantHair || scan.hairType];
    if (hairRe && hairRe.test(c.hair)) s += 1;
    if (style && STYLE_SETS[style] && STYLE_SETS[style].test(slug)) s += 2;
    return { slug, c, s };
  });
  scored.sort((a, b) => b.s - a.s);
  return scored.slice(0, n).map(({ slug, c }) => ({
    slug,
    name: c.name,
    why: `Рекомендуется для ${FACES[scan.face].gen} лица. ${c.summary}`,
    url: `/pricheski/${slug}/`,
  }));
}

export async function tryOnImage(imageBytes: Buffer, mime: string, cutName: string, cutHint: string): Promise<string> {
  const fd = new FormData();
  fd.append('model', IMAGE_MODEL);
  fd.append('image', new Blob([new Uint8Array(imageBytes)], { type: mime }), 'photo.jpg');
  fd.append(
    'prompt',
    `Фотореалистично измени причёску мужчины на фото: стрижка «${cutName}» (${cutHint}). Сохрани лицо, черты, кожу, фон, одежду и освещение без изменений. Меняются только волосы.`,
  );
  fd.append('size', '1024x1024');
  fd.append('quality', 'low');
  const r = await fetch(`${BASE}/v1/images/edits`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${KEY}` },
    body: fd,
    signal: AbortSignal.timeout(180000),
  });
  if (!r.ok) throw new Error(`OpenAI image: ${r.status} ${await r.text().then((t) => t.slice(0, 200))}`);
  const j = await r.json();
  const b64 = j.data?.[0]?.b64_json;
  if (!b64) throw new Error('OpenAI image: пустой ответ');
  return `data:image/png;base64,${b64}`;
}
