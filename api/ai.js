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
Zwróć WYŁĄCZNIE poprawny obiekt JSON (bez znaczników markdown \`\`\`json):
{
  "isEmergency": false,
  "specialistName": "Pełna nazwa poradni, np. Poradnia Urazowo-Ortopedyczna",
  "nfzKeyword": "Rdzeń nazwy świadczenia NFZ wielkimi literami (bez końcówek fleksyjnych), np. ORTOPED, LARYNGOLOG, KARDIOLOG, OKULIST, DERMATOLOG, NEUROLOG, GINEKOLOG, CHIRURG, UROLOG, PODSTAWOWA OPIEKA ZDROWOTNA",
  "summary": "Krótkie wyjaśnienie i zalecenie po polsku (2 zdania)"
}
Zasady:
- Ustaw "isEmergency": true TYLKO przy zagrożeniu życia (ból/ucisk w klatce piersiowej, zawał, duszność, udar, paraliż, utrata przytomności, silny krwotok).`;
    } else if (action === 'drugs') {
      prompt = `Podaj rzetelne informacje o leku dostępnym w Polsce: "${query.trim()}".
Zwróć WYŁĄCZNIE poprawny obiekt JSON (bez znaczników markdown \`\`\`json):
{
  "name": "Poprawna nazwa leku",
  "activeSubstance": "Substancja czynna (INN)",
  "usage": "Krótki opis działania i zastosowania (1-2 zdania)",
  "reimbursement": "Typowy poziom refundacji w Polsce (np. Ryczałt, 30%, 50%, 100% płatny, bezpłatny dla seniorów 65+/dzieci 18-)",
  "substitutes": ["Zamiennik 1", "Zamiennik 2", "Zamiennik 3", "Zamiennik 4"]
}`;
    } else {
      return res.status(400).json({ error: 'Nieznana akcja API.' });
    }

    function normalizeAndSend(rawText) {
      const cleaned = rawText.replace(/```json/gi, '').replace(/```/g, '').trim();
      let parsed = JSON.parse(cleaned);
      if (Array.isArray(parsed)) parsed = parsed[0] || {};

      if (action === 'triage') {
        parsed.isEmergency = Boolean(parsed.isEmergency);
        parsed.specialistName = parsed.specialistName || 'Poradnia specjalistyczna';
        parsed.nfzKeyword = (parsed.nfzKeyword || parsed.keyword || 'PORADNIA').toString().trim().toUpperCase();
        parsed.summary = parsed.summary || 'Zalecana konsultacja lekarska w poradni specjalistycznej.';
      } else if (action === 'drugs') {
        parsed.name = parsed.name || query.trim();
        parsed.activeSubstance = parsed.activeSubstance || 'Brak danych o substancji czynnej';
        parsed.usage = parsed.usage || 'Brak szczegółowego opisu działania dla tej nazwy.';
        parsed.reimbursement = parsed.reimbursement || 'Sprawdź aktualną listę refundacyjną NFZ lub zapytaj w aptece.';
        parsed.substitutes = Array.isArray(parsed.substitutes) ? parsed.substitutes : [];
      }
      return res.status(200).json(parsed);
    }

    let lastError = 'Nieznany błąd API';

    // 1. Próba przez Interactions API (gemini-3.8-flash)
    try {
      const interRes = await fetch('https://generativelanguage.googleapis.com/v1beta/interactions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey
        },
        body: JSON.stringify({
          model: 'gemini-3.8-flash',
          input: prompt
        })
      });

      if (interRes.ok) {
        const interData = await interRes.json();
        const outputs = interData.outputs || [];
        const textOut = outputs.map(o => o.text || '').join('').trim();
        if (textOut) return normalizeAndSend(textOut);
      } else {
        const errJ = await interRes.json().catch(() => ({}));
        lastError = `Interactions: ${errJ?.error?.message || interRes.status}`;
      }
    } catch (e) {
      lastError = `Interactions err: ${e.message}`;
    }

    // 2. Zapasowo: automatyczne pobranie aktywnych modeli i wywołanie generateContent
    let candidateModels = ['gemini-3.8-flash', 'gemini-3-flash-preview', 'gemini-2.5-pro'];
    try {
      const listRes = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}`
      );
      if (listRes.ok) {
        const listData = await listRes.json();
        const available = (listData.models || [])
          .filter(m => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes('generateContent'))
          .map(m => m.name.replace('models/', ''))
          .filter(name => name.includes('gemini') && !name.includes('embedding') && !name.includes('vision'));

        if (available.length > 0) {
          available.sort((a, b) => {
            const score = (n) => (n.includes('flash') ? 10 : 0) + (n.includes('3.') ? 5 : 0);
            return score(b) - score(a);
          });
          candidateModels = available;
        }
      }
    } catch (_) {}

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
        return normalizeAndSend(rawText);
      }

      const errJson = await geminiRes.json().catch(() => ({}));
      lastError = `${model}: ${errJson?.error?.message || `HTTP ${geminiRes.status}`}`;
    }

    return res.status(502).json({ error: `Gemini API (${lastError})` });
  } catch (err) {
    return res.status(500).json({ error: 'Błąd serwera AI: ' + err.message });
  }
};
