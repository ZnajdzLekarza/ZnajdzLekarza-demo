module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Dozwolona tylko metoda POST' });
  }

  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) {
    return res.status(500).json({ error: 'Brak zmiennej GEMINI_API_KEY w ustawieniach Vercel.' });
  }

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
    const { action, query } = body || {};

    if (!query || query.trim().length < 2) {
      return res.status(400).json({ error: 'Wpisz treść zapytania.' });
    }

    let prompt = '';

    if (action === 'triage') {
      prompt = `Jesteś asystentem wstępnego wywiadu medycznego (triage) w Polsce.
Przeanalizuj objawy pacjenta: "${query.trim()}".
Zwróć WYŁĄCZNIE poprawny obiekt JSON:
{
  "isEmergency": false,
  "specialistName": "Pełna nazwa poradni, np. Poradnia Kardiologiczna",
  "nfzKeyword": "Rdzeń nazwy świadczenia NFZ wielkimi literami (bez końcówek fleksyjnych), np. KARDIOLOG, OKULIST, DERMATOLOG, NEUROLOG, LARYNGOLOG, ORTOPED, GINEKOLOG, CHIRURG, UROLOG, STOMATOLOG",
  "summary": "Krótkie wyjaśnienie i zalecenie po polsku (2 zdania)"
}
Zasady:
- Ustaw "isEmergency": true TYLKO przy zagrożeniu życia (ból/ucisk w klatce piersiowej, zawał, duszność, udar, paraliż, utrata przytomności, silny krwotok).`;
    } else if (action === 'drugs') {
      prompt = `Jesteś polskim farmaceutą. Podaj informacje o leku lub substancji: "${query.trim()}".
Zwróć WYŁĄCZNIE poprawny obiekt JSON:
{
  "name": "Pełna nazwa handlowa leku w Polsce",
  "activeSubstance": "Substancja czynna (nazwa międzynarodowa INN)",
  "usage": "Krótki opis działania i wskazań do stosowania po polsku (2 zdania)",
  "reimbursement": "Poziom refundacji w Polsce (np. Ryczałt, 30%, 50%, 100% płatny, bezpłatny 65+/18-)",
  "substitutes": ["Zamiennik 1", "Zamiennik 2", "Zamiennik 3", "Zamiennik 4"]
}`;
    } else {
      return res.status(400).json({ error: 'Nieznana akcja API.' });
    }

    // Szybkie pobranie listy modeli obsługiwanych przez klucz (bez straty czasu na Interactions API)
    let candidateModels = ['gemini-3.8-flash', 'gemini-3-flash-preview', 'gemini-2.5-flash', 'gemini-2.5-pro'];
    try {
      const listRes = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}`
      );
      if (listRes.ok) {
        const listData = await listRes.json();
        const available = (listData.models || [])
          .filter(m => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes('generateContent'))
          .map(m => m.name.replace('models/', ''))
          .filter(name => name.includes('gemini') && !name.includes('embedding') && !name.includes('vision') && !name.includes('image'));

        if (available.length > 0) {
          available.sort((a, b) => {
            const score = (n) => (n.includes('flash') ? 20 : 0) + (n.includes('3.') ? 10 : 0) + (n.includes('2.5') ? 5 : 0);
            return score(b) - score(a);
          });
          candidateModels = available.slice(0, 4);
        }
      }
    } catch (_) {}

    let lastError = 'Brak dostępnych modeli.';

    for (const model of candidateModels) {
      const geminiRes = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: { responseMimeType: 'application/json' }
          })
        }
      );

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
          parsed.summary = parsed.summary || 'Zalecana konsultacja lekarska w poradni specjalistycznej.';
        } else if (action === 'drugs') {
          parsed.name = parsed.name || query.trim();
          parsed.activeSubstance = parsed.activeSubstance || 'Brak danych o substancji czynnej';
          parsed.usage = parsed.usage || 'Brak opisu działania dla podanej nazwy.';
          parsed.reimbursement = parsed.reimbursement || '100% płatny lub wg wskazań refundacyjnych NFZ';
          parsed.substitutes = Array.isArray(parsed.substitutes) ? parsed.substitutes : [];
        }

        return res.status(200).json(parsed);
      }

      const errJson = await geminiRes.json().catch(() => ({}));
      lastError = `${model}: ${errJson?.error?.message || `HTTP ${geminiRes.status}`}`;
    }

    return res.status(502).json({ error: `Gemini API (${lastError})` });
  } catch (err) {
    return res.status(500).json({ error: 'Błąd serwera AI: ' + err.message });
  }
};
