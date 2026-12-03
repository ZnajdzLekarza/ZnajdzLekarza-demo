module.exports = async function handler(req, res) {
  const { benefit = '', locality = '', caseType = '1' } = req.query;

  const cleanLocality = locality.split(',')[0].trim();
  const cleanBenefit = benefit.trim().toUpperCase();
  const cType = caseType === '2' ? '2' : '1';

  const benefitVariants = [];
  if (cleanBenefit.length >= 3) {
    benefitVariants.push(cleanBenefit);
    if (cleanBenefit.length > 6) benefitVariants.push(cleanBenefit.slice(0, -1));
    if (cleanBenefit.length > 8) benefitVariants.push(cleanBenefit.slice(0, 6));
  } else {
    benefitVariants.push('PORADNIA');
  }

  // Szukamy WYŁĄCZNIE w wybranym mieście (jeśli zostało podane)
  const attempts = benefitVariants.map((b) => {
    const q = { case: cType, benefit: b };
    if (cleanLocality.length >= 3) q.locality = cleanLocality;
    return q;
  });

  function mapNfzItems(json) {
    return (json.data || []).map((entry) => {
      const a = entry.attributes || {};
      return {
        id: entry.id,
        benefit: a.benefit || 'Świadczenie NFZ',
        provider: (a.provider || 'Placówka medyczna').replace(/^"|"$/g, '').trim(),
        place: a.place || '',
        address: a.address || '',
        locality: a.locality || '',
        phone: a.phone || null,
        date: a.dates?.date || null,
        dateUpdated: a.dates?.['date-situation-as-at'] || null,
        latitude: typeof a.latitude === 'number' ? a.latitude : null,
        longitude: typeof a.longitude === 'number' ? a.longitude : null,
        elevator: a.elevator === 'Y',
        ramp: a.ramp === 'Y',
        toilet: a.toilet === 'Y'
      };
    });
  }

  try {
    for (const queryObj of attempts) {
      // Pobieramy strony 1, 2 i 3 (do 75 placówek w wybranym mieście), żeby wyłapać wszystkie z podaną datą
      const responses = await Promise.all([
        fetch(`https://api.nfz.gov.pl/app-itl-api/queues?${new URLSearchParams({ ...queryObj, page: '1', limit: '25', format: 'json' })}`, {
          headers: { Accept: 'application/json', 'User-Agent': 'Mozilla/5.0' }
        }),
        fetch(`https://api.nfz.gov.pl/app-itl-api/queues?${new URLSearchParams({ ...queryObj, page: '2', limit: '25', format: 'json' })}`, {
          headers: { Accept: 'application/json', 'User-Agent': 'Mozilla/5.0' }
        }).catch(() => null),
        fetch(`https://api.nfz.gov.pl/app-itl-api/queues?${new URLSearchParams({ ...queryObj, page: '3', limit: '25', format: 'json' })}`, {
          headers: { Accept: 'application/json', 'User-Agent': 'Mozilla/5.0' }
        }).catch(() => null)
      ]);

      if (responses[0].ok) {
        let items = [];
        for (const r of responses) {
          if (r && r.ok) {
            const j = await r.json();
            items.push(...mapNfzItems(j));
          }
        }

        if (items.length > 0) {
          // 1. Deduplikacja po nazwie przychodni + adresie (każdy punkt raz)
          const seen = new Set();
          items = items.filter((item) => {
            const key = `${item.provider.toUpperCase().replace(/[^A-ZĄĆĘŁŃÓŚŹŻ0-9]/g, '')}|${item.address.toUpperCase().trim()}`;
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
          });

          // 2. Sortowanie: najpierw placówki z prawdziwą datą (od najwcześniejszej), potem te bez daty w bazie NFZ
          items.sort((a, b) => {
            if (a.date && b.date) return a.date.localeCompare(b.date);
            if (a.date) return -1;
            if (b.date) return 1;
            return 0;
          });

          const formatted = items.map((i) => ({
            ...i,
            date: i.date || 'Brak danych w NFZ — zadzwoń'
          }));

          return res.status(200).json({
            items: formatted.slice(0, 20),
            fetchedAt: new Date().toISOString()
          });
        }
      }
    }

    return res.status(200).json({
      items: [],
      fetchedAt: new Date().toISOString()
    });
  } catch (err) {
    return res.status(500).json({ error: 'Błąd połączenia z NFZ: ' + err.message });
  }
};
