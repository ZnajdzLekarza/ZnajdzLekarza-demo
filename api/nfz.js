module.exports = async function handler(req, res) {
  const { benefit = '', locality = '', caseType = '1' } = req.query;

  const cleanLocality = locality.split(',')[0].trim();
  let cleanBenefit = benefit.trim().toUpperCase();
  const primaryCase = caseType === '2' ? '2' : '1';
  const secondaryCase = primaryCase === '1' ? '2' : '1';

  // Jeśli AI zwróci ogólne hasło typu SOR / PORADNIA / 112, zamień na realne świadczenie z kolejki NFZ
  if (!cleanBenefit || cleanBenefit === 'PORADNIA' || cleanBenefit === 'SOR' || cleanBenefit === '112') {
    cleanBenefit = 'CHIRURG';
  }

  const benefitVariants = [cleanBenefit];
  if (cleanBenefit.length > 6) benefitVariants.push(cleanBenefit.slice(0, -1));
  if (cleanBenefit.length > 8) benefitVariants.push(cleanBenefit.slice(0, 6));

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

  async function fetchForCase(bVariant, cType) {
    const baseQuery = { case: cType, benefit: bVariant };
    if (cleanLocality.length >= 3) {
      baseQuery.locality = cleanLocality;
    }

    const pages = await Promise.all([
      fetch(`https://api.nfz.gov.pl/app-itl-api/queues?${new URLSearchParams({ ...baseQuery, page: '1', limit: '25', format: 'json' })}`, {
        headers: { Accept: 'application/json', 'User-Agent': 'Mozilla/5.0' }
      }),
      fetch(`https://api.nfz.gov.pl/app-itl-api/queues?${new URLSearchParams({ ...baseQuery, page: '2', limit: '25', format: 'json' })}`, {
        headers: { Accept: 'application/json', 'User-Agent': 'Mozilla/5.0' }
      }).catch(() => null),
      fetch(`https://api.nfz.gov.pl/app-itl-api/queues?${new URLSearchParams({ ...baseQuery, page: '3', limit: '25', format: 'json' })}`, {
        headers: { Accept: 'application/json', 'User-Agent': 'Mozilla/5.0' }
      }).catch(() => null)
    ]);

    let collected = [];
    for (const p of pages) {
      if (p && p.ok) {
        const j = await p.json();
        collected.push(...mapNfzItems(j));
      }
    }
    return collected;
  }

  try {
    let bestItemsWithoutDates = [];

    for (const bVariant of benefitVariants) {
      // 1. Pobierz dla wybranego trybu (stabilny/pilny)
      let items = await fetchForCase(bVariant, primaryCase);

      // 2. Jeśli brak placówek z datą, sprawdź też drugi tryb (pilny/stabilny) dla tego samego miasta
      const hasAnyDate = items.some((i) => Boolean(i.date));
      if (!hasAnyDate) {
        const extraItems = await fetchForCase(bVariant, secondaryCase);
        items = [...items, ...extraItems];
      }

      if (items.length > 0) {
        // Deduplikacja (zachowaj wpis z datą, jeśli ten sam punkt występuje dwa razy)
        items.sort((a, b) => {
          if (a.date && b.date) return a.date.localeCompare(b.date);
          if (a.date) return -1;
          if (b.date) return 1;
          return 0;
        });

        const seen = new Set();
        const uniqueItems = items.filter((item) => {
          const key = `${item.provider.toUpperCase().replace(/[^A-ZĄĆĘŁŃÓŚŹŻ0-9]/g, '')}|${item.address.toUpperCase().trim()}`;
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        });

        const withDates = uniqueItems.filter((i) => Boolean(i.date));
        if (withDates.length > 0) {
          return res.status(200).json({
            items: withDates.slice(0, 20),
            fetchedAt: new Date().toISOString()
          });
        }

        if (bestItemsWithoutDates.length === 0) {
          bestItemsWithoutDates = uniqueItems;
        }
      }
    }

    const fallbackFormatted = bestItemsWithoutDates.slice(0, 20).map((i) => ({
      ...i,
      date: i.date || 'Brak danych w NFZ — zadzwoń'
    }));

    return res.status(200).json({
      items: fallbackFormatted,
      fetchedAt: new Date().toISOString()
    });
  } catch (err) {
    return res.status(500).json({ error: 'Błąd połączenia z NFZ: ' + err.message });
  }
};
