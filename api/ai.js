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
Zwróć WYŁĄCZNIE poprawny obiekt JSON:
{
  "isEmergency": false,
  "specialistName": "Pełna nazwa poradni, np. Poradnia Kardiologiczna",
  "nfzKeyword": "Rdzeń nazwy świadczenia wielkimi literami (bez końcówek fleksyjnych), np. KARDIOLOG, OKULIST, DERMATOLOG, NEUROLOG, LARYNGOLOG, ORTOPED, GINEKOLOG, CHIRURG, UROLOG, STOMATOLOG, PSYCHIATR",
  "referralRequired": true,
  "summary": "Krótkie wyjaśnienie i zalecenie po polsku (2 zdania)",
  "preparationTip": "Jedna krótka, praktyczna wskazówka co zabrać lub jak się przygotować na wizytę"
}
Zasady:
- Ustaw "isEmergency": true TYLKO przy bezpośrednim zagrożeniu życia (ból/ucisk w klatce piersiowej, zawał, ciężka duszność, objawy udaru, paraliż, utrata przytomności, silny krwotok, uraz głowy z krwawieniem).
- Ustaw "referralRequired": false TYLKO dla poradni bez skierowania w Polsce (ginekolog-położnik, onkolog, psychiatra, wenerolog, stomatolog). Dla pozostałych (w tym okulista, dermatolog, ortopeda, kardiolog, neurolog, laryngolog) ustaw true.`;
    } else if (action === 'drugs') {
      prompt = `Jesteś polskim farmaceutą. Podaj rzetelne informacje o leku lub substancji: "${query.trim()}".
Zwróć WYŁĄCZNIE poprawny obiekt JSON:
{
  "name": "Pełna nazwa handlowa leku w Polsce",
  "activeSubstance": "Substancja czynna (INN)",
  "prescription": "Na receptę (Rp) lub Bez recepty (OTC)",
  "usage": "Krótki opis działania i wskazań do stosowania po polsku (2 zdania)",
  "reimbursement": "Poziom refundacji w Polsce (np. Ryczałt, 30%, 50%, 100% płatny, bezpłatny 65+/18-)",
  "warnings": "Najważniejsze przeciwwskazania lub interakcja (np. z alkoholem/prowadzeniem pojazdów) — 1 krótkie zdanie",
  "substitutes": ["Zamiennik 1", "Zamiennik 2", "Zamiennik 3", "Zamiennik 4"]
}`;
    } else if (action === 'interactions') {
      prompt = `Jesteś polskim farmaceutą klinicznym. Sprawdź możliwe interakcje między podanymi lekami lub substancjami: "${query.trim()}".
Zwróć WYŁĄCZNIE poprawny obiekt JSON:
{
  "drugsParsed": ["Lek 1", "Lek 2"],
  "severity": "brak | niskie | umiarkowane | wysokie",
  "title": "Krótkie podsumowanie (np. Umiarkowane ryzyko interakcji lub Brak istotnych interakcji)",
  "summary": "Wyjaśnienie mechanizmu interakcji prostym językiem po polsku (2 zdania)",
  "recommendation": "Konkretne zalecenie dla pacjenta (1-2 zdania, np. zachowaj odstęp 2 godzin lub skonsultuj z lekarzem przed łącznym stosowaniem)"
}`;
    } else {
      return res.status(400).json({ error: 'Nieznana akcja API.' });
    }

    const models = ['gemini-2.5-flash', 'gemini-3-flash-preview'];
    let lastError = 'Brak odpowiedzi serwera.';

    for (const model of models) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 7500);

      try {
        const geminiRes = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`,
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
        clearTimeout(timeout);

        if (geminiRes.ok) {
          const data = await geminiRes.json();
          const rawText = data.candidates?.[0]?.content?.parts?.[0]?.text || '{}';
          const cleaned = rawText.replace(/```json/gi, '').replace(/```/g, '').trim();
          let parsed = JSON.parse(cleaned);
          if (Array.isArray(parsed)) parsed = parsed[0] || {};

          if (action === 'triage') {
            parsed.isEmergency = Boolean(parsed.isEmergency);
            parsed.specialistName = parsed.specialistName || 'Poradnia specjalistyczna';
            parsed.nfzKeyword = (parsed.nfzKeyword || parsed.keyword || 'KARDIOLOG').toString().trim().toUpperCase();
            parsed.referralRequired = parsed.referralRequired !== false;
            parsed.summary = parsed.summary || 'Zalecana konsultacja lekarska w poradni specjalistycznej.';
            parsed.preparationTip = parsed.preparationTip || 'Zabierz ze sobą dotychczasową dokumentację medyczną oraz listę przyjmowanych leków.';
          } else if (action === 'drugs') {
            parsed.name = parsed.name || query.trim();
            parsed.activeSubstance = parsed.activeSubstance || 'Brak danych o substancji czynnej';
            parsed.prescription = parsed.prescription || 'Sprawdź w aptece';
            parsed.usage = parsed.usage || 'Brak opisu działania dla podanej nazwy.';
            parsed.reimbursement = parsed.reimbursement || '100% płatny lub wg wskazań refundacyjnych';
            parsed.warnings = parsed.warnings || 'Przed zastosowaniem zapoznaj się z ulotką lub skonsultuj z farmaceutą.';
            parsed.substitutes = Array.isArray(parsed.substitutes) ? parsed.substitutes : [];
          } else if (action === 'interactions') {
            parsed.drugsParsed = Array.isArray(parsed.drugsParsed) ? parsed.drugsParsed : [query.trim()];
            parsed.severity = (parsed.severity || 'umiarkowane').toString().toLowerCase().trim();
            parsed.title = parsed.title || 'Wynik analizy interakcji';
            parsed.summary = parsed.summary || 'Brak szczegółowych danych dla tej kombinacji.';
            parsed.recommendation = parsed.recommendation || 'W razie wątpliwości skonsultuj łączne stosowanie z lekarzem lub farmaceutą.';
          }

          return res.status(200).json(parsed);
        }

        const errJson = await geminiRes.json().catch(() => ({}));
        lastError = `${model}: ${errJson?.error?.message || `HTTP ${geminiRes.status}`}`;
      } catch (e) {
        clearTimeout(timeout);
        lastError = `${model}: ${e.name === 'AbortError' ? 'Przekroczono czas oczekiwania' : e.message}`;
      }
    }

    return res.status(502).json({ error: `Błąd usługi (${lastError})` });
  } catch (err) {
    return res.status(500).json({ error: 'Błąd serwera: ' + err.message });
  }
};
