module.exports = async function handler(req, res) {
  const { benefit = '', locality = '', caseType = '1' } = req.query;

  if (!benefit && !locality) {
    return res.status(400).json({ error: 'Podaj nazwę świadczenia lub miasto.' });
  }

  // Oczyszczenie nazwy miasta (np. "Gdańsk, Polska" -> "Gdańsk")
  const cleanLocality = locality.split(',')[0].trim();
  const cleanBenefit = benefit.trim();

  async function queryNfz(useLocality) {
    const params = new URLSearchParams({
      case: caseType === '2' ? '2' : '1',
      limit: '25',
      format: 'json',
      'api-version': '1.5'
    });

    if (cleanBenefit) params.append('benefit', cleanBenefit);
    if (useLocality && cleanLocality) params.append('locality', cleanLocality);

    return fetch(`https://api.nfz.gov.pl/app-itl-api/queues?${params.toString()}`, {
      headers: {
        Accept: 'application/json',
        'User-Agent': 'ZnajdzLekarzaApp/1.0'
      }
    });
  }

  try {
    let nfzResponse = await queryNfz(true);

    // Jeśli API NFZ zwróci 400 przy konkretnej nazwie miejscowości, spróbuj bez filtra locality
    if (nfzResponse.status === 400 && cleanLocality) {
      nfzResponse = await queryNfz(false);
    }

    if (!nfzResponse.ok) {
      const errBody = await nfzResponse.text().catch(() => '');
      return res.status(502).json({
        error: `API NFZ zwróciło błąd HTTP ${nfzResponse.status}`,
        details: errBody.slice(0, 200)
      });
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
