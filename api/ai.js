const crypto = require('crypto');

const DAILY_FREE_LIMIT = 3;
const WINDOW_MS = 24 * 60 * 60 * 1000;

// Pamięć podręczna limitów na IP w ramach instancji serverless
const ipUsageStore = global.__ipUsageStore || (global.__ipUsageStore = new Map());

const ALLOWED_HOSTS = [
  'znajdźlekarza.pl',
  'www.znajdźlekarza.pl',
  'xn--znajdzlekarza-9wc.pl',
  'www.xn--znajdzlekarza-9wc.pl',
  'localhost',
  '127.0.0.1'
];

const FALLBACK_TRIAGE_RULES = [
  { re: /klatc|zawał|dusznoś|udar|paraliż|nieprzytomn|krwotok/i, emerg: true, spec: 'Szpitalny Oddział Ratunkowy (SOR)', kw: 'CHIRURG', ref: false, sum: 'Objawy mogą wymagać pilnej pomocy medycznej. Nie czekaj na wizytę w poradni — skontaktuj się z numerem alarmowym 112.' },
  { re: /brzuch|żołąd|jelit|zgag|refluks|wątr|trzust|gastro/i, emerg: false, spec: 'Poradnia Gastroenterologiczna', kw: 'GASTROENTEROLOG', ref: true, sum: 'Dolegliwości ze strony układu pokarmowego wymagają konsultacji gastrologicznej lub wcześniejszej oceny lekarza POZ.' },
  { re: /uch|gardł|krtan|zatok|nos|migdał|słuch|laryngolog/i, emerg: false, spec: 'Poradnia Otolaryngologiczna', kw: 'OTOLARYNGOLOG', ref: true, sum: 'Objawy dotyczące ucha, nosa, gardła lub zatok kwalifikują się do oceny w poradni laryngologicznej.' },
  { re: /kolan|kręgosłup|plec|staw|bark|kostk|złaman|skręc|ortoped/i, emerg: false, spec: 'Poradnia Ortopedyczna', kw: 'ORTOPED', ref: true, sum: 'Urazy oraz bóle narządu ruchu wymagają konsultacji w poradni ortopedycznej.' },
  { re: /serc|kołatan|ciśnien|nadciśnien|arytmi|kardiolog/i, emerg: false, spec: 'Poradnia Kardiologiczna', kw: 'KARDIOLOG', ref: true, sum: 'Objawy ze strony układu krążenia wymagają diagnostyki w poradni kardiologicznej.' },
  { re: /skór|wysypk|trądzik|znamion|pieprzyk|świąd|dermatolog/i, emerg: false, spec: 'Poradnia Dermatologiczna', kw: 'DERMATOLOG', ref: true, sum: 'Zmiany skórne warto skonsultować z lekarzem dermatologiem.' },
  { re: /ok|ocz|wzrok|widzen|okulist/i, emerg: false, spec: 'Poradnia Okulistyczna', kw: 'OKULIST', ref: true, sum: 'Pogorszenie widzenia lub dolegliwości oczu wymagają badania w poradni okulistycznej.' },
  { re: /głow|migren|zawrot|drętwien|neurolog/i, emerg: false, spec: 'Poradnia Neurologiczna', kw: 'NEUROLOG', ref: true, sum: 'Nawracające bóle głowy, zawroty lub zaburzenia czucia wymagają oceny neurologicznej.' },
  { re: /ginekolog|ciąż|miesiączk/i, emerg: false, spec: 'Poradnia Ginekologiczno-Położnicza', kw: 'GINEKOLOG', ref: false, sum: 'Konsultacja w poradni ginekologicznej nie wymaga skierowania.' },
  { re: /ząb|zęb|dziąs|stomatolog|dentyst/i, emerg: false, spec: 'Poradnia Stomatologiczna', kw: 'STOMATOLOG', ref: false, sum: 'Dolegliwości stomatologiczne wymagają wizyty u lekarza dentysty (bez skierowania).' },
  { re: /depresj|lęk|bezsennoś|psychiatr/i, emerg: false, spec: 'Poradnia Zdrowia Psychicznego', kw: 'PSYCHIATR', ref: false, sum: 'Konsultacja w poradni zdrowia psychicznego odbywa się bez skierowania.' },
  { re: /pęcherz|nerk|mocz|prostat|urolog/i, emerg: false, spec: 'Poradnia Urologiczna', kw: 'UROLOG', ref: true, sum: 'Objawy ze strony układu moczowego wymagają diagnostyki urologicznej.' },
  { re: /tarczyc|hormon|cukrzyc|endokrynolog/i, emerg: false, spec: 'Poradnia Endokrynologiczna', kw: 'ENDOKRYNOLOG', ref: true, sum: 'Zaburzenia hormonalne oraz choroby tarczycy wymagają opieki endokrynologa.' }
];

function isAllowedOrigin(req) {
  const rawSource = req.headers.origin || req.headers.referer || '';
  const hostHeader = (req.headers['x-forwarded-host'] || req.headers.host || '').toLowerCase();

  if (!rawSource) {
    return (
      ALLOWED_HOSTS.some((h) => hostHeader.includes(h)) ||
      hostHeader.includes('vercel.app') ||
      hostHeader.includes('znajd')
    );
  }

  try {
    const originHost = new URL(rawSource).hostname.toLowerCase();
    return (
      ALLOWED_HOSTS.includes(originHost) ||
      originHost.endsWith('.vercel.app') ||
      originHost.includes('znajd')
    );
  } catch (_) {
    return false;
  }
}

function getClientIp(req) {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.length > 0) {
    return forwarded.split(',')[0].trim();
  }
  return req.headers['x-real-ip'] || req.socket?.remoteAddress || 'unknown';
}

function isValidSignedCode(code) {
  const secret = (process.env.PREMIUM_SECRET || '').trim();
  if (!secret || !code) return false;

  const parts = code.trim().toUpperCase().split('-');
  if (parts.length !== 3 || parts[0] !== 'PRO') return false;

  const expStr = parts[1]; // format RRRRMMDD
  const givenSig = parts[2];
  if (!/^\d{8}$/.test(expStr)) return false;

  const expDate = new Date(
    Number(expStr.slice(0, 4)),
    Number(expStr.slice(4, 6)) - 1,
    Number(expStr.slice(6, 8)),
    23, 59, 59
  );
  if (Date.now() > expDate.getTime()) return false;

  const expectedSig = crypto
    .createHmac('sha256', secret)
    .update(`${parts[0]}-${expStr}`)
    .digest('hex')
    .slice(0, 8)
    .toUpperCase();

  return givenSig === expectedSig;
}

function isValidPremiumCode(code) {
  if (!code || typeof code !== 'string') return false;
  if (isValidSignedCode(code)) return true;

  const normalized = code.trim().toUpperCase();
  if (!normalized) return false;
  const configured = (process.env.PREMIUM_CODES || 'PRO2026')
    .split(',')
    .map((c) => c.trim().toUpperCase())
    .filter(Boolean);
  return configured.includes(normalized);
}

function checkAndIncrementIpLimit(ip) {
  const now = Date.now();
  if (ipUsageStore.size > 2000) {
    for (const [k, v] of ipUsageStore.entries()) {
      if (now > v.resetAt) ipUsageStore.delete(k);
    }
  }

  let entry = ipUsageStore.get(ip);
  if (!entry || now > entry.resetAt) {
    entry = { count: 0, resetAt: now + WINDOW_MS };
  }

  if (entry.count >= DAILY_FREE_LIMIT) {
    ipUsageStore.set(ip, entry);
    return { allowed: false, remaining: 0, resetAt: entry.resetAt };
  }

  entry.count += 1;
  ipUsageStore.set(ip, entry);
  return {
    allowed: true,
    remaining: Math.max(0, DAILY_FREE_LIMIT - entry.count),
    resetAt: entry.resetAt
  };
}

function buildLocalFallbackTriage(query) {
  for (const rule of FALLBACK_TRIAGE_RULES) {
    if (rule.re.test(query)) {
      return {
        isEmergency: rule.emerg,
        nfzKeyword: rule.kw,
        referralRequired: rule.ref,
        specialistName: rule.spec,
        summary: rule.sum,
        preparationTip: 'Zabierz ze sobą dokument tożsamości, dotychczasowe wyniki badań oraz listę przyjmowanych leków.'
      };
    }
  }
  return {
    isEmergency: false,
    nfzKeyword: 'CHIRURG',
    referralRequired: true,
    specialistName: 'Poradnia specjalistyczna (skonsultuj z lekarzem POZ)',
    summary: 'W przypadku niespecyficznych objawów pierwszym krokiem jest wizyta u lekarza rodzinnego (POZ), który wystawi odpowiednie skierowanie.',
    preparationTip: 'Spisz od kiedy występują objawy oraz jakie leki zostały już przyjęte.'
  };
}

function sendAsSse(res, obj, meta = {}) {
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  if (typeof res.flushHeaders === 'function') res.flushHeaders();
  if (meta && Object.keys(meta).length > 0) {
    res.write(`data: ${JSON.stringify({ meta })}\n\n`);
  }
  res.write(`data: ${JSON.stringify({ chunk: JSON.stringify(obj) })}\n\n`);
  res.write(`data: ${JSON.stringify({ done: true })}\n\n`);
  return res.end();
}

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Dozwolona tylko metoda POST' });
  }

  if (!isAllowedOrigin(req)) {
    return res.status(403).json({ error: 'Nieautoryzowane źródło żądania.' });
  }

  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) {
    return res.status(500).json({ error: 'Brak konfiguracji klucza po stronie serwera.' });
  }

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
    const { action, query, premiumCode } = body || {};

    if (action === 'verify_premium') {
      if (isValidPremiumCode(premiumCode)) {
        return res.status(200).json({ valid: true });
      }
      return res.status(401).json({ valid: false, error: 'Nieprawidłowy lub wygasły kod dostępu PRO.' });
    }

    if (!query || query.trim().length < 2) {
      return res.status(400).json({ error: 'Wpisz treść zapytania.' });
    }

    const isPremium = isValidPremiumCode(premiumCode);
    let quotaMeta = { isPremium, remaining: null, limit: DAILY_FREE_LIMIT };

    if (!isPremium) {
      const clientIp = getClientIp(req);
      const quota = checkAndIncrementIpLimit(clientIp);
      if (!quota.allowed) {
        return res.status(429).json({
          code: 'RATE_LIMIT_EXCEEDED',
          limit: DAILY_FREE_LIMIT,
          resetAt: quota.resetAt,
          error: `Wykorzystałeś dzienny limit ${DAILY_FREE_LIMIT} darmowych analiz AI. Użyj szybkiego wyboru specjalizacji lub aktywuj wersję PRO.`
        });
      }
      quotaMeta.remaining = quota.remaining;
    }

    let prompt = '';

    if (action === 'triage') {
      prompt = `Jesteś asystentem wstępnego wywiadu medycznego w Polsce.
Przeanalizuj wpis użytkownika: "${query.trim()}".
Zwróć WYŁĄCZNIE poprawny obiekt JSON zachowując DOKŁADNIE tę kolejność kluczy:
{
  "isEmergency": false,
  "nfzKeyword": "Rdzeń nazwy świadczenia wielkimi literami (bez końcówek fleksyjnych), np. KARDIOLOG, GASTROENTEROLOG, OKULIST, DERMATOLOG, NEUROLOG, OTOLARYNGOLOG, ORTOPED, GINEKOLOG, CHIRURG, UROLOG, STOMATOLOG, PSYCHIATR, ENDOKRYNOLOG",
  "referralRequired": true,
  "specialistName": "Pełna nazwa poradni, np. Poradnia Gastroenterologiczna",
  "summary": "Krótkie wyjaśnienie i zalecenie po polsku (2 zdania)",
  "preparationTip": "Jedna krótka, praktyczna wskazówka co zabrać lub jak się przygotować na wizytę"
}
Zasady:
- Ustaw "isEmergency": true TYLKO przy bezpośrednim zagrożeniu życia (ból/ucisk w klatce piersiowej, zawał, ciężka duszność, objawy udaru, paraliż, utrata przytomności, silny krwotok, uraz głowy z krwawieniem).
- Ustaw "referralRequired": false TYLKO dla poradni bez skierowania w Polsce (ginekolog-położnik, onkolog, psychiatra, wenerolog, stomatolog). Dla pozostałych ustaw true.`;
    } else if (action === 'drugs') {
      prompt = `Jesteś polskim farmaceutą. Podaj rzetelne informacje o leku lub substancji: "${query.trim()}".
Zwróć WYŁĄCZNIE poprawny obiekt JSON zachowując DOKŁADNIE tę kolejność kluczy:
{
  "name": "Pełna nazwa handlowa leku w Polsce",
  "activeSubstance": "Substancja czynna (INN)",
  "prescription": "Na receptę (Rp) lub Bez recepty (OTC)",
  "reimbursement": "Poziom refundacji w Polsce (np. Ryczałt, 30%, 50%, 100% płatny, bezpłatny 65+/18-)",
  "usage": "Krótki opis działania i wskazań do stosowania po polsku (2 zdania)",
  "warnings": "Najważniejsze przeciwwskazania lub interakcja (np. z alkoholem/prowadzeniem pojazdów) — 1 krótkie zdanie",
  "substitutes": ["Zamiennik 1", "Zamiennik 2", "Zamiennik 3", "Zamiennik 4"]
}`;
    } else if (action === 'interactions') {
      prompt = `Jesteś polskim farmaceutą klinicznym. Sprawdź możliwe interakcje między podanymi lekami lub substancjami: "${query.trim()}".
Zwróć WYŁĄCZNIE poprawny obiekt JSON zachowując DOKŁADNIE tę kolejność kluczy:
{
  "severity": "brak | niskie | umiarkowane | wysokie",
  "drugsParsed": ["Lek 1", "Lek 2"],
  "title": "Krótkie podsumowanie (np. Umiarkowane ryzyko interakcji lub Brak istotnych interakcji)",
  "summary": "Wyjaśnienie mechanizmu interakcji prostym językiem po polsku (2 zdania)",
  "recommendation": "Konkretne zalecenie dla pacjenta (1-2 zdania)"
}`;
    } else {
      return res.status(400).json({ error: 'Nieznana akcja.' });
    }

    const attempts = [
      { model: 'gemini-3.1-flash-lite', delay: 0 },
      { model: 'gemini-3.1-flash-lite-preview', delay: 0 },
      { model: 'gemini-3.5-flash-lite', delay: 0 },
      { model: 'gemini-3.5-flash-lite-preview', delay: 0 },
      { model: 'gemini-3.8-flash', delay: 0 },
      { model: 'gemini-3.6-flash', delay: 0 }
    ];

    let lastError = 'Brak odpowiedzi.';

    for (const attempt of attempts) {
      if (attempt.delay > 0) {
        await new Promise((r) => setTimeout(r, attempt.delay));
      }

      const controller = new AbortController();
      const connectTimeout = setTimeout(() => controller.abort(), 12000);

      try {
        const geminiRes = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${attempt.model}:streamGenerateContent?alt=sse&key=${encodeURIComponent(apiKey)}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: controller.signal,
            body: JSON.stringify({
              contents: [{ parts: [{ text: prompt }] }],
              generationConfig: { responseMimeType: 'application/json' }
            })
          }
        );
        clearTimeout(connectTimeout);

        if (!geminiRes.ok) {
          const errJson = await geminiRes.json().catch(() => ({}));
          lastError = `${attempt.model} (${geminiRes.status}): ${errJson?.error?.message || 'error'}`;
          continue;
        }

        res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache, no-transform');
        res.setHeader('Connection', 'keep-alive');
        res.setHeader('X-Accel-Buffering', 'no');
        if (typeof res.flushHeaders === 'function') res.flushHeaders();

        res.write(`data: ${JSON.stringify({ meta: quotaMeta })}\n\n`);

        const reader = geminiRes.body.getReader();
        const decoder = new TextDecoder('utf-8');
        let sseBuffer = '';

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;

          sseBuffer += decoder.decode(value, { stream: true });
          const lines = sseBuffer.split('\n');
          sseBuffer = lines.pop() || '';

          for (const rawLine of lines) {
            const line = rawLine.trim();
            if (!line.startsWith('data:')) continue;
            const payload = line.slice(5).trim();
            if (!payload || payload === '[DONE]') continue;

            try {
              const parsed = JSON.parse(payload);
              const textChunk = parsed.candidates?.[0]?.content?.parts?.[0]?.text;
              if (textChunk) {
                res.write(`data: ${JSON.stringify({ chunk: textChunk })}\n\n`);
              }
            } catch (_) {}
          }
        }

        const leftover = sseBuffer.trim();
        if (leftover.startsWith('data:')) {
          try {
            const parsed = JSON.parse(leftover.slice(5).trim());
            const textChunk = parsed.candidates?.[0]?.content?.parts?.[0]?.text;
            if (textChunk) {
              res.write(`data: ${JSON.stringify({ chunk: textChunk })}\n\n`);
            }
          } catch (_) {}
        }

        res.write(`data: ${JSON.stringify({ done: true })}\n\n`);
        return res.end();
      } catch (e) {
        clearTimeout(connectTimeout);
        if (res.headersSent) {
          res.write(`data: ${JSON.stringify({ error: 'Połączenie zostało przerwane. Spróbuj ponownie.' })}\n\n`);
          return res.end();
        }
        lastError = `${attempt.model}: ${e.name === 'AbortError' ? 'timeout' : e.message}`;
      }
    }

    console.error('All AI attempts failed:', lastError);

    if (action === 'triage') {
      return sendAsSse(res, buildLocalFallbackTriage(query.trim()), quotaMeta);
    }

    return res.status(502).json({ error: 'Usługa jest chwilowo przeciążona. Spróbuj ponownie za kilka sekund.' });
  } catch (err) {
    console.error('Server error:', err);
    if (res.headersSent) {
      res.write(`data: ${JSON.stringify({ error: 'Wystąpił błąd podczas przetwarzania.' })}\n\n`);
      return res.end();
    }
    return res.status(500).json({ error: 'Wystąpił chwilowy błąd serwera. Spróbuj ponownie.' });
  }
};
