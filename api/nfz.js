module.exports = async function handler(req, res) {
  const { benefit = '', locality = '', caseType = '1' } = req.query;

  if (!benefit && !locality) {
    return res.status(400).json({ error: 'Podaj nazwę świadczenia lub miasto.' });
  }

  try {
    const params = new URLSearchParams({
      case: caseType === '2' ? '2' : '1',
      limit: '25',
      format: 'json',
      'api-version': '1.5'
    });

    if (benefit.trim()) params.append('benefit', benefit.trim());
    if (locality.trim()) params.append('locality', locality.trim());

    const nfzResponse = await fetch(
      `https://api.nfz.gov.pl/app-itl-api/queues?${params.toString()}`,
      { headers: { Accept: 'application/json' } }
    );

    if (!nfzResponse.ok) {
      return res.status(502).json({ error: `API NFZ zwróciło błąd HTTP ${nfzResponse.status}` });
    }

    const json = await nfzResponse.json();
    const items = (json.data || []).map((entry) => {
      const a = entry.attributes || {};
      return {
        id: entry.id,
        benefit: a.benefit || 'Świadczenie NFZ',
        provider: a.provider || 'Placówka medyczna',
        place: a.place || '',
        address: a.address || '',
        locality: a.locality || '',
        phone: a.phone || null,
        date: a.dates?.date || 'Brak daty',
        dateUpdated: a.dates?.['date-situation-as-at'] || null,
        latitude: typeof a.latitude === 'number' ? a.latitude : null,
        longitude: typeof a.longitude === 'number' ? a.longitude : null,
        elevator: a.elevator === 'Y',
        ramp: a.ramp === 'Y',
        toilet: a.toilet === 'Y'
      };
    });

    return res.status(200).json({
      items,
      fetchedAt: new Date().toISOString()
    });
  } catch (err) {
    return res.status(500).json({ error: 'Nie udało się połączyć z API NFZ: ' + err.message });
  }
};
