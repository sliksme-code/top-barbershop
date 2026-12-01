import type { APIRoute } from 'astro';
import { isProdHost } from '../data/site';

const DISALLOW = ['/login/', '/logout/', '/register/', '/my/', '/my-favorites/', '/edit/', '/remove/', '/change-password/', '/lost-password/', '/reset-password/', '/billing/', '/claim/', '/search/', '/api/', '/*?'];

// ИИ-краулеры поисковых ответов: явно разрешаем обход (те же ограничения, что у всех)
const AI_BOTS = ['GPTBot', 'OAI-SearchBot', 'ChatGPT-User', 'ClaudeBot', 'anthropic-ai', 'PerplexityBot', 'Perplexity-User', 'Google-Extended', 'Applebot-Extended', 'Meta-ExternalAgent', 'Amazonbot'];

const group = (agent: string) => [`User-agent: ${agent}`, ...DISALLOW.map((d) => `Disallow: ${d}`)].join('\n');

export const GET: APIRoute = ({ request }) => {
  const body = isProdHost(request)
    ? [
        group('*'),
        'Clean-param: utm_source&utm_medium&utm_campaign&utm_content&utm_term&yclid&gclid&fbclid&ysclid&_openstat&from&etext',
        '',
        ...AI_BOTS.flatMap((b) => [group(b), '']),
        'Sitemap: https://top-barbershop.com/sitemap.xml',
      ].join('\n')
    : 'User-agent: *\nDisallow: /\n';
  return new Response(body + '\n', { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
};
