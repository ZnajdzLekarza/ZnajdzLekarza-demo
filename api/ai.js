module.exports = async function handler(req, res) {
  const { benefit = '', locality = '', caseType = '1' } = req.query;

  const cleanLocality = locality.split(',')[0].trim();
  const cleanBenefit = benefit.trim();
  const cType = caseType === '2' ? '2' : '1';

  // Kaskada prób zapytań do API NFZ (od najdokładniejszego do najbardziej odpornego na HTTP 400)
  const attempts = [];

  if (cleanBenefit && cleanLocality) {
    attempts.push({ case: cType, benefit: cleanBenefit, locality: cleanLocality });
  }
  if (cleanBenefit) {
    attempts.push({ case: cType, benefit: cleanBenefit });
  }
  if (cleanLocality) {
    attempts.push({ case: cType, locality: cleanLocality });
  }
  attempts.push({ case: cType });

  let lastStatus = 500;
  let lastDetails = '';

  try {
    for (const queryObj of attempts) {
      const params = new URLSearchParams({
        ...queryObj,
        limit: '25',
        format: 'json'
      });

      const url = `https://api.nfz.gov.pl/app-itl-api/queues?${params.toString()}`;
      const nfzResponse = await fetch(url, {
        headers: {
          Accept: 'application/json'
        }
      });

      if (nfzResponse.ok) {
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
      }

      lastStatus = nfzResponse.status;
      lastDetails = await nfzResponse.text().catch(() => '');
    }

    return res.status(502).json({
      error: `API NFZ zwróciło błąd HTTP ${lastStatus}`,
      details: lastDetails.slice(0, 200)
    });
  } catch (err) {
    return res.status(500).json({ error: 'Nie udało się połączyć z API NFZ: ' + err.message });
  }
};
