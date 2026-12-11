const CITY_TO_PROVINCE = {
  'WROCŁAW': '01', 'WAŁBRZYCH': '01', 'LEGNICA': '01', 'JELENIA GÓRA': '01',
  'BYDGOSZCZ': '02', 'TORUŃ': '02', 'WŁOCŁAWEK': '02', 'GRUDZIĄDZ': '02',
  'LUBLIN': '03', 'CHEŁM': '03', 'ZAMOŚĆ': '03', 'BIAŁA PODLASKA': '03',
  'GORZÓW WIELKOPOLSKI': '04', 'ZIELONA GÓRA': '04',
  'ŁÓDŹ': '05', 'PIOTRKÓW TRYBUNALSKI': '05', 'SKIERNEWICE': '05',
  'KRAKÓW': '06', 'TARNÓW': '06', 'NOWY SĄCZ': '06',
  'WARSZAWA': '07', 'RADOM': '07', 'PŁOCK': '07', 'SIEDLCE': '07', 'OSTROŁĘKA': '07',
  'OPOLE': '08',
  'RZESZÓW': '09', 'PRZEMYŚL': '09', 'TARNOBRZEG': '09', 'KROSNO': '09',
  'BIAŁYSTOK': '10', 'SUWAŁKI': '10', 'ŁOMŻA': '10',
  'GDAŃSK': '11', 'GDYNIA': '11', 'SOPOT': '11', 'SŁUPSK': '11', 'TCZEW': '11', 'WEJHEROWO': '11', 'RUMIA': '11', 'PRUSZCZ GDAŃSKI': '11',
  'KATOWICE': '12', 'CZĘSTOCHOWA': '12', 'SOSNOWIEC': '12', 'GLIWICE': '12', 'ZABRZE': '12', 'BYTOM': '12', 'BIELSKO-BIAŁA': '12', 'RYBNIK': '12', 'TYCHY': '12',
  'KIELCE': '13',
  'OLSZTYN': '14', 'ELBLĄG': '14',
  'POZNAŃ': '15', 'KALISZ': '15', 'KONIN': '15', 'PIŁA': '15', 'LESZNO': '15',
  'SZCZECIN': '16', 'KOSZALIN': '16', 'STARGARD': '16'
};

module.exports = async function handler(req, res) {
  const { benefit = '', locality = '', caseType = '1', children = 'false' } = req.query;

  const cleanLocality = locality.split(',')[0].trim();
  const upperLocality = cleanLocality.toUpperCase();
  const provinceCode = CITY_TO_PROVINCE[upperLocality] || '';
  const onlyChildren = children === 'true';

  let cleanBenefit = benefit.trim().toUpperCase();
  const cType = caseType === '2' ? '2' : '1';

  if (!cleanBenefit || cleanBenefit === 'PORADNIA' || cleanBenefit === 'SOR' || cleanBenefit === '112') {
    cleanBenefit = 'CHIRURG';
  }
  if (cleanBenefit.length > 6) {
    cleanBenefit = cleanBenefit.slice(0, -1);
  }

  function mapNfzItems(json) {
    return (json.data || []).map((entry) => {
      const a = entry.attributes || {};
      const stats = a.statistics?.['provider-data'] || {};
      const avgDays = stats['average-period'];
      const awaiting = stats.awaiting;
      const removed = stats.removed;
      const rawDate = a.dates?.date || null;

      return {
        id: entry.id,
        benefit: a.benefit || 'Poradnia specjalistyczna',
        provider: (a.provider || 'Placówka medyczna').replace(/^"|"$/g, '').trim(),
        place: a.place || '',
        address: a.address || '',
        locality: a.locality || '',
        phone: a.phone || null,
        rawDate,
        avgDays: typeof avgDays === 'number' && avgDays > 0 ? Math.round(avgDays) : null,
        awaiting: typeof awaiting === 'number' && awaiting >= 0 ? awaiting : null,
        removed: typeof removed === 'number' && removed >= 0 ? removed : null,
        statsMonth: stats.update || null,
        dateUpdated: a.dates?.['date-situation-as-at'] || null,
        latitude: typeof a.latitude === 'number' ? a.latitude : null,
        longitude: typeof a.longitude === 'number' ? a.longitude : null,
        forChildren: a['benefits-for-children'] === 'Y',
        carPark: a['car-park'] === 'Y',
        elevator: a.elevator === 'Y',
        ramp: a.ramp === 'Y',
        toilet: a.toilet === 'Y'
      };
    });
  }

  async function singleFetch(paramsObj) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 4500);
    try {
      const fullParams = { ...paramsObj, page: '1', limit: '25', format: 'json' };
      if (onlyChildren) {
        fullParams['benefit-for-children'] = 'true';
      }
      const p = new URLSearchParams(fullParams);
      const r = await fetch(`https://api.nfz.gov.pl/app-itl-api/queues?${p.toString()}`, {
        headers: { Accept: 'application/json', 'User-Agent': 'Mozilla/5.0' },
        signal: controller.signal
      });
      clearTimeout(timeout);
      if (!r.ok) return [];
      const j = await r.json();
      return mapNfzItems(j);
    } catch (_) {
      clearTimeout(timeout);
      return [];
    }
  }

  try {
    const cityQuery = { case: cType, benefit: cleanBenefit };
    if (cleanLocality.length >= 3) cityQuery.locality = cleanLocality;
    if (provinceCode) cityQuery.province = provinceCode;

    let items = await singleFetch(cityQuery);

    if (!items.some((i) => i.rawDate) && provinceCode) {
      const provItems = await singleFetch({
        case: cType,
        benefit: cleanBenefit,
        province: provinceCode
      });
      items = [...items, ...provItems];
    }

    const seen = new Set();
    const unique = items.filter((item) => {
      const key = `${item.provider.toUpperCase().replace(/[^A-ZĄĆĘŁŃÓŚŹŻ0-9]/g, '')}|${item.address.toUpperCase().trim()}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });

    unique.sort((a, b) => {
      const aInCity = a.locality.toUpperCase() === upperLocality ? 1 : 0;
      const bInCity = b.locality.toUpperCase() === upperLocality ? 1 : 0;
      if (a.rawDate && b.rawDate) {
        if (aInCity !== bInCity) return bInCity - aInCity;
        return a.rawDate.localeCompare(b.rawDate);
      }
      if (a.rawDate) return -1;
      if (b.rawDate) return 1;
      if (a.avgDays && b.avgDays) return a.avgDays - b.avgDays;
      if (a.avgDays) return -1;
      if (b.avgDays) return 1;
      return bInCity - aInCity;
    });

    const withDates = unique.filter((i) => Boolean(i.rawDate));
    const baseList = withDates.length >= 5 ? withDates : unique;

    const finalList = baseList.slice(0, 20).map((i) => ({
      ...i,
      date: i.rawDate || (i.avgDays ? `Śr. czas: ~${i.avgDays} dni` : 'Zadzwoń po termin')
    }));

    return res.status(200).json({
      items: finalList,
      fetchedAt: new Date().toISOString()
    });
  } catch (err) {
    return res.status(500).json({ error: 'Błąd pobierania danych o terminach: ' + err.message });
  }
};
