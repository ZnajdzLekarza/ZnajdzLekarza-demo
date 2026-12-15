const ALLOWED_HOSTS = [
  'znajdźlekarza.pl',
  'www.znajdźlekarza.pl',
  'xn--znajdzlekarza-9wc.pl',
  'www.xn--znajdzlekarza-9wc.pl',
  'localhost:3000',
  '127.0.0.1:3000'
];

// Prosty limiter w pamięci instancji (chroni darmowy limit 1000 RPD przed nadużyciami)
const ipUsageMap = new Map();
const DAILY_FREE_LIMIT = 5;
const MINUTE_BURST_LIMIT = 3;

function checkIpRateLimit(ip) {
  const now = Date.now();
  const dayWindow = 24 * 60 * 60 * 1000;
  const minWindow = 60 * 1000;

  // Okresowe czyszczenie starych wpisów
  if (ipUsageMap.size > 2000) {
    for (const [key, val] of ipUsageMap.entries()) {
      if (now - val.dayStart > dayWindow) ipUsageMap.delete(key);
    }
  }

  let record = ipUsageMap.get(ip);
  if (!record || now - record.dayStart > dayWindow) {
    record = { dayStart: now, dayCount: 0, minStart: now, minCount: 0 };
  }
  if (now - record.minStart > minWindow) {
    record.minStart = now;
    record.minCount = 0;
  }

  if (record.dayCount >= DAILY_FREE_LIMIT) {
    ipUsageMap.set(ip, record);
    return { allowed: false, reason: 'daily', remaining: 0 };
  }
  if (record.minCount >= MINUTE_BURST_LIMIT) {
    ipUsageMap.set(ip, record);
    return { allowed: false, reason: 'burst', remaining: Math.max(0, DAILY_FREE_LIMIT - record.dayCount) };
  }

  record.dayCount += 1;
  record.minCount += 1;
  ipUsageMap.set(ip, record);
  return { allowed: true, remaining: Math.max(0, DAILY_FREE_LIMIT - record.dayCount) };
}

function isOriginAllowed(req) {
  const origin = req.headers.origin || req.headers.referer || '';
  if (!origin) return false;
  try {
    const url = new URL(origin);
    const host = url.host.toLowerCase();
    if (ALLOWED_HOSTS.includes(host)) return true;
    if (host.endsWith('.vercel.app')) return true;
    return false;
  } catch (_) {
    return false;
  }
}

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

function sendAsSse(res, obj) {
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  if (typeof res.flushHeaders === 'function') res.flushHeaders();
  res.write(`data: ${JSON.stringify({ chunk: JSON.stringify(obj) })}\n\n`);
  res.write(`data: ${JSON.stringify({ done: true })}\n\n`);
  return res.end();
}

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Dozwolona tylko metoda POST' });
  }

  // 1. Ochrona przed zapytaniami z zewnątrz (spoza Twojej aplikacji)
  if (!isOriginAllowed(req)) {
    return res.status(403).json({ error: 'Nieautoryzowane źródło żądania.' });
  }

  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) {
    return res.status(500).json({ error: 'Brak konfiguracji klucza po stronie serwera.' });
  }

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
    const { action, query, proUnlocked } = body || {};

    if (!query || query.trim().length < 2) {
      return res.status(400).json({ error: 'Wpisz treść zapytania.' });
    }
    if (query.trim().length > 400) {
      return res.status(400).json({ error: 'Zapytanie jest zbyt długie (maks. 400 znaków).' });
    }

    // 2. Limit darmowych zapytań na IP (jeśli użytkownik nie ma aktywnego trybu Pro)
    const forwarded = req.headers['x-forwarded-for'] || '';
    const clientIp = (typeof forwarded === 'string' ? forwarded.split(',')[0] : '').trim() || req.socket?.remoteAddress || 'unknown';

    if (!proUnlocked) {
      const rate = checkIpRateLimit(clientIp);
      if (!rate.allowed) {
        if (rate.reason === 'burst') {
          return res.status(429).json({
            code: 'RATE_BURST',
            error: 'Zbyt wiele zapytań w krótkim czasie. Odczekaj chwilę i spróbuj ponownie.'
          });
        }
        return res.status(429).json({
          code: 'LIMIT_REACHED',
          limit: DAILY_FREE_LIMIT,
          error: `Wykorzystano darmowy dzienny limit (${DAILY_FREE_LIMIT} zapytań). Odblokuj wersję Pro, aby korzystać bez limitu.`
        });
      }
      res.setHeader('X-Remaining-Free', String(rate.remaining));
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
      return sendAsSse(res, buildLocalFallbackTriage(query.trim()));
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
