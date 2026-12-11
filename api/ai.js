module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Dozwolona tylko metoda POST' });
  }

  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) {
    return res.status(500).json({ error: 'Brak klucza API w ustawieniach serwera.' });
  }

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
    const { action, query } = body || {};

    if (!query || query.trim().length < 2) {
      return res.status(400).json({ error: 'Wpisz treść zapytania.' });
    }

    let prompt = '';

    if (action === 'triage') {
      prompt = `Jesteś asystentem wstępnego wywiadu medycznego w Polsce.
Przeanalizuj wpis użytkownika: "${query.trim()}".
Zwróć WYŁĄCZNIE poprawny obiekt JSON zachowując DOKŁADNIE tę kolejność kluczy:
{
  "isEmergency": false,
  "nfzKeyword": "Rdzeń nazwy świadczenia wielkimi literami (bez końcówek fleksyjnych), np. KARDIOLOG, OKULIST, DERMATOLOG, NEUROLOG, LARYNGOLOG, ORTOPED, GINEKOLOG, CHIRURG, UROLOG, STOMATOLOG, PSYCHIATR",
  "referralRequired": true,
  "specialistName": "Pełna nazwa poradni, np. Poradnia Kardiologiczna",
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
      return res.status(400).json({ error: 'Nieznana akcja API.' });
    }

    const models = ['gemini-2.5-flash', 'gemini-3-flash-preview'];
    let lastError = 'Brak odpowiedzi serwera.';

    for (const model of models) {
      const controller = new AbortController();
      const connectTimeout = setTimeout(() => controller.abort(), 8000);

      try {
        const geminiRes = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${model}:streamGenerateContent?alt=sse&key=${encodeURIComponent(apiKey)}`,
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
          lastError = `${model}: ${errJson?.error?.message || `HTTP ${geminiRes.status}`}`;
          continue;
        }

        // Nagłówki SSE dopiero po udanym połączeniu z modelem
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

        // Domknięcie ewentualnej końcówki bufora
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
          res.write(`data: ${JSON.stringify({ error: e.message })}\n\n`);
          return res.end();
        }
        lastError = `${model}: ${e.name === 'AbortError' ? 'Przekroczono czas oczekiwania' : e.message}`;
      }
    }

    return res.status(502).json({ error: `Błąd usługi (${lastError})` });
  } catch (err) {
    if (res.headersSent) {
      res.write(`data: ${JSON.stringify({ error: err.message })}\n\n`);
      return res.end();
    }
    return res.status(500).json({ error: 'Błąd serwera: ' + err.message });
  }
};
