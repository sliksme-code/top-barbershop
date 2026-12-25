#!/usr/bin/env node
// Импорт недостающих барбершопов с barber.su (77 городов на поддоменах).
//
// Пилот одного города:   node scripts/import-barbersu.mjs --city=kazan
// Все города:            node scripts/import-barbersu.mjs
// Только разведка:       node scripts/import-barbersu.mjs --city=kazan --dry
//
// Источник: sitemap-org.xml каждого поддомена → карточки /place/(barber|muzhskaya)*.
// Матчинг с базой: 1) телефон (10 последних цифр), 2) гео < 120 м + схожее имя.
// Новые места → barbershops со status='published', legacy_meta.source='barber.su'.
// Идемпотентен: уже импортированные (legacy_meta->>'source_url') пропускаются.

import postgres from 'postgres';

const DSN = process.env.DATABASE_URL || process.env.PG_DSN;
if (!DSN) { console.error('Нет DATABASE_URL/PG_DSN'); process.exit(1); }
const sql = postgres(DSN, { max: 2 });

const args = Object.fromEntries(process.argv.slice(2).map((a) => a.replace(/^--/, '').split('=')));
const ONLY_CITY = args.city || null;
const DRY = 'dry' in args;
const DELAY = 250; // мс между запросами — вежливый парсинг
const UA = { 'User-Agent': 'Mozilla/5.0 (compatible; TopBarbershopBot/1.0; +https://top-barbershop.com)' };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const normPhone = (p) => (p || '').replace(/\D/g, '').slice(-10);
const normName = (s) => (s || '').toLowerCase()
  .replace(/[«»"']/g, ' ').replace(/\b(barbershop|барбершоп|барбер|барберъ|shop)\b/g, ' ')
  .replace(/[^a-zа-яё0-9]+/gi, ' ').replace(/\s+/g, ' ').trim();
const haversine = (a, b, c, d) => {
  const R = 6371000, rad = (x) => (x * Math.PI) / 180;
  const h = Math.sin(rad(c - a) / 2) ** 2 + Math.cos(rad(a)) * Math.cos(rad(c)) * Math.sin(rad(d - b) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
};
const TR = { а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'c', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya' };
const slugify = (name) => name.toLowerCase().split('').map((ch) => TR[ch] ?? ch).join('')
  .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/g, '') || 'barbershop';

async function fetchText(url, tries = 3) {
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url, { headers: UA, signal: AbortSignal.timeout(15000) });
      if (r.ok) return await r.text();
      if (r.status === 404) return null;
    } catch {}
    await sleep(1000 * (i + 1));
  }
  return null;
}

// --- разбор карточки ---
function parsePlace(html, url) {
  const h1 = html.match(/<h1[^>]*>([^<]{2,80})<\/h1>/)?.[1]?.trim();
  const address = html.match(/itemprop="streetAddress"[^>]*>([^<]{5,200})</)?.[1]?.trim()
    || html.match(/itemprop="streetAddress"[^>]*content="([^"]{5,200})"/)?.[1]?.trim();
  const phone = html.match(/itemprop="telephone"[^>]*content="([^"]{5,20})"/)?.[1]?.trim();
  const lat = parseFloat(html.match(/itemprop="latitude"[^>]*content="([\d.]+)"/)?.[1] || 'NaN');
  const lng = parseFloat(html.match(/itemprop="longitude"[^>]*content="([\d.]+)"/)?.[1] || 'NaN');
  const hours = [...html.matchAll(/itemprop="openingHours"[^>]*content="([^"]+)"/g)].map((m) => m[1]);
  const site = html.match(/itemprop="url"[^>]*content="(https?:\/\/[^"]+)"/)?.[1]
    || html.match(/class="[^"]*site[^"]*"[^>]*href="(https?:\/\/[^"]+)"/)?.[1];
  if (!h1 || !address) return null;
  return { url, name: h1, address, phone: phone || null, lat: isNaN(lat) ? null : lat, lng: isNaN(lng) ? null : lng, hours, site: site || null };
}

// openingHours вида "Mo-Su 10:00-22:00" / "Mo-Fr 09:00-21:00" → наш jsonb
function parseHours(list) {
  const DAYS = { mo: 1, tu: 2, we: 3, th: 4, fr: 5, sa: 6, su: 7 };
  const out = new Map();
  for (const h of list) {
    const m = h.match(/^([A-Za-z]{2})(?:-([A-Za-z]{2}))?\s+(\d{1,2}:\d{2})-(\d{1,2}:\d{2})$/);
    if (!m) continue;
    const from = DAYS[m[1].toLowerCase()], to = DAYS[(m[2] || m[1]).toLowerCase()];
    if (!from || !to) continue;
    for (let d = from; ; d = (d % 7) + 1) { out.set(d, { day: d, from: m[3], to: m[4] }); if (d === to) break; }
  }
  return [...out.values()].sort((a, b) => a.day - b.day);
}

// город из адреса: «Московская область, Ногинск, …» → Ногинск; «Казань, …» → Казань
function cityFromAddress(addr) {
  const parts = addr.split(',').map((s) => s.trim());
  if (parts.length >= 2 && /область|край|республика|округ|АО\b/i.test(parts[0])) return parts[1].replace(/^город\s+/i, '');
  return parts[0].replace(/^город\s+/i, '');
}

try {
  // 1. список поддоменов — из футера любой карточки главного сайта
  const seed = await fetchText('https://barber.su/place/barbershop-saymon');
  if (!seed) throw new Error('Не удалось получить seed-страницу');
  let subs = [...new Set([...seed.matchAll(/https:\/\/([a-z-]+)\.barber\.su/g)].map((m) => m[1]))];
  subs.unshift(''); // основной домен — Москва и Подмосковье
  if (ONLY_CITY) subs = subs.filter((s) => s === ONLY_CITY);
  console.log(`Поддоменов к обработке: ${subs.length}`);

  // наши локации: имя → id (только города с parent_id не null)
  const locs = await sql`select id, name, path from locations where parent_id is not null`;
  const byName = new Map(locs.map((l) => [l.name.toLowerCase().replace(/ё/g, 'е'), l]));

  // уже импортированное с barber.su
  const imported = await sql`select legacy_meta->>'source_url' u from barbershops where legacy_meta->>'source' = 'barber.su'`;
  const seen = new Set(imported.map((r) => r.u));

  let totalNew = 0, totalDup = 0, totalSkip = 0;
  const noCity = new Map(); // города адресов, которых нет в нашем каталоге
  for (const sub of subs) {
    const host = sub ? `${sub}.barber.su` : 'barber.su';
    const sm = await fetchText(`https://${host}/sitemap-org.xml`);
    if (!sm) { console.log(`${sub}: sitemap недоступен`); continue; }
    const urls = [...sm.matchAll(/<loc>(https:\/\/[^<]+)<\/loc>/g)].map((m) => m[1])
      .filter((u) => /\/place\/(barber|muzhskaya)/i.test(u))
      .filter((u) => !seen.has(u));
    console.log(`\n${sub}: ${urls.length} карточек`);
    let added = 0, dup = 0, skip = 0;

    for (const url of urls) {
      await sleep(DELAY);
      const html = await fetchText(url);
      if (!html) { skip++; continue; }
      const p = parsePlace(html, url);
      if (!p) { skip++; continue; }

      const cityName = cityFromAddress(p.address);
      const loc = byName.get(cityName.toLowerCase().replace(/ё/g, 'е'));
      if (!loc) { skip++; noCity.set(cityName, (noCity.get(cityName) || 0) + 1); continue; } // города нет в нашем каталоге

      // дубликаты: телефон
      if (p.phone) {
        const ph = normPhone(p.phone);
        const [hit] = await sql`select id from barbershops where location_id = ${loc.id} and right(regexp_replace(coalesce(phone,''), '\D', '', 'g'), 10) = ${ph} limit 1`;
        if (hit) { dup++; seen.add(url); continue; }
      }
      // дубликаты: гео + имя
      if (p.lat && p.lng) {
        const near = await sql`select id, title, lat, lng from barbershops where location_id = ${loc.id} and lat is not null and abs(lat - ${p.lat}) < 0.01 and abs(lng - ${p.lng}) < 0.01`;
        const nn = normName(p.name);
        const match = near.find((b) => {
          const dist = haversine(p.lat, p.lng, b.lat, b.lng);
          if (dist > 120) return false;
          const bn = normName(b.title);
          if (!nn || !bn) return dist < 30;
          const tok = nn.split(' ').filter((t) => t.length > 2);
          const hits = tok.filter((t) => bn.includes(t)).length;
          return bn.includes(nn) || nn.includes(bn) || (tok.length && hits / tok.length >= 0.6);
        });
        if (match) { dup++; seen.add(url); continue; }
      }

      if (DRY) { added++; continue; }

      // вставка
      let slug = slugify(p.name.replace(/^барбершоп\s*/i, ''));
      {
        const [ex] = await sql`select id from barbershops where slug = ${slug}`;
        if (ex) {
          slug = `${slug}-${sub || 'msk'}`;
          let i = 2;
          while (true) {
            const [ex2] = await sql`select id from barbershops where slug = ${slug}`;
            if (!ex2) break;
            slug = `${slug.replace(/-\d+$/, '')}-${i++}`;
          }
        }
      }
      const hours = parseHours(p.hours);
      await sql`
        insert into barbershops (slug, title, status, address, map_address, lat, lng, phone, website,
          opening_hours, location_id, legacy_meta)
        values (${slug}, ${p.name.replace(/^барбершоп\s+/i, '').trim() || p.name}, 'published', ${p.address}, ${p.address},
          ${p.lat}, ${p.lng}, ${p.phone}, ${p.site},
          ${hours.length ? sql.json(hours) : null}, ${loc.id},
          ${sql.json({ source: 'barber.su', source_url: url, city: cityName })})`;
      seen.add(url);
      added++;
      if (added % 20 === 0) console.log(`  …${added} новых`);
    }
    console.log(`${sub}: +${added} новых, ${dup} дублей, ${skip} пропущено`);
    totalNew += added; totalDup += dup; totalSkip += skip;
  }
  console.log(`\nИТОГО: +${totalNew} новых, ${totalDup} дублей, ${totalSkip} пропущено`);
  if (noCity.size) {
    console.log('Нет в каталоге городов:');
    [...noCity.entries()].sort((a, b) => b[1] - a[1]).slice(0, 30).forEach(([c, n]) => console.log(`  ${c}: ${n}`));
  }
} finally {
  await sql.end();
}
