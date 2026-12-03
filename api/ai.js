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

  // Najpierw szukamy w wybranym mieście, a jeśli nie ma tam rekordów z datą — w całej bazie NFZ dla tego świadczenia
  const attempts = [];
  for (const b of benefitVariants) {
    if (cleanLocality.length >= 3) {
      attempts.push({ case: cType, benefit: b, locality: cleanLocality });
    }
  }
  for (const b of benefitVariants) {
    attempts.push({ case: cType, benefit: b });
  }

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

  let fallbackWithoutDates = [];

  try {
    for (const queryObj of attempts) {
      const [resPage1, resPage2] = await Promise.all([
        fetch(`https://api.nfz.gov.pl/app-itl-api/queues?${new URLSearchParams({ ...queryObj, page: '1', limit: '25', format: 'json' })}`, {
          headers: { Accept: 'application/json', 'User-Agent': 'Mozilla/5.0' }
        }),
        fetch(`https://api.nfz.gov.pl/app-itl-api/queues?${new URLSearchParams({ ...queryObj, page: '2', limit: '25', format: 'json' })}`, {
          headers: { Accept: 'application/json', 'User-Agent': 'Mozilla/5.0' }
        }).catch(() => null)
      ]);

      if (resPage1.ok) {
        const json1 = await resPage1.json();
        const json2 = resPage2 && resPage2.ok ? await resPage2.json() : { data: [] };
        let items = [...mapNfzItems(json1), ...mapNfzItems(json2)];

        // Deduplikacja po znormalizowanej nazwie przychodni (żeby ta sama placówka nie wyświetlała się kilka razy)
        const seenProviders = new Set();
        items = items.filter((item) => {
          const normName = item.provider.toUpperCase().replace(/[^A-ZĄĆĘŁŃÓŚŹŻ0-9]/g, '');
          if (seenProviders.has(normName)) return false;
          seenProviders.add(normName);
          return true;
        });

        const withDates = items
          .filter((i) => Boolean(i.date))
          .sort((a, b) => a.date.localeCompare(b.date));

        // Zwracamy od razu, jeśli znaleźliśmy placówki z konkretną datą
        if (withDates.length > 0) {
          return res.status(200).json({
            items: withDates.slice(0, 20),
            fetchedAt: new Date().toISOString()
          });
        }

        if (fallbackWithoutDates.length === 0 && items.length > 0) {
          fallbackWithoutDates = items.map((i) => ({ ...i, date: 'Brak daty w NFZ' }));
        }
      }
    }

    return res.status(200).json({
      items: fallbackWithoutDates.slice(0, 20),
      fetchedAt: new Date().toISOString()
    });
  } catch (err) {
    return res.status(500).json({ error: 'Błąd połączenia z NFZ: ' + err.message });
  }
};
