module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Dozwolona tylko metoda POST' });
  }

  const apiKey = process.env.GEMINI_API_KEY;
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
Zwróć WYŁĄCZNIE poprawny JSON:
{
  "isEmergency": boolean,
  "specialistName": "Pełna nazwa poradni, np. Poradnia Otorynolaryngologiczna",
  "nfzKeyword": "Jedno słowo kluczowe do wyszukiwarki NFZ wielkimi literami, np. OTORYNOLARYNGOLOG, ORTOPEDA, KARDIOLOG, OKULISTA, DERMATOLOG, NEUROLOG, PODSTAWOWA OPIEKA ZDROWOTNA",
  "summary": "Krótkie wyjaśnienie i zalecenie po polsku (2 zdania)"
}
Zasady:
- Ustaw "isEmergency": true TYLKO przy zagrożeniu życia (ból/ucisk w klatce piersiowej, zawał, duszność, udar, paraliż, utrata przytomności, silny krwotok).`;
    } else if (action === 'drugs') {
      prompt = `Podaj rzetelne informacje o leku dostępnym w Polsce: "${query.trim()}".
Zwróć WYŁĄCZNIE poprawny JSON:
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

    const geminiRes = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${apiKey}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { responseMimeType: 'application/json' }
        })
      }
    );

    if (!geminiRes.ok) {
      const errText = await geminiRes.text();
      return res.status(502).json({ error: 'Błąd odpowiedzi Gemini API', details: errText });
    }

    const data = await geminiRes.json();
    const rawText = data.candidates?.[0]?.content?.parts?.[0]?.text || '{}';
    return res.status(200).json(JSON.parse(rawText));
  } catch (err) {
    return res.status(500).json({ error: 'Błąd serwera AI: ' + err.message });
  }
};
