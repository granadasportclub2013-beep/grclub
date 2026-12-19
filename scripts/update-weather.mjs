import { writeFile } from 'node:fs/promises';

const LOCATION = { latitude: 37.095, longitude: -3.399 };
const ELEVATIONS = [2500, 2700];
const OPERATING_HOURS = { start: 8, end: 16 };
const MODELS = [
  ['ECMWF IFS', 'ecmwf_ifs025'],
  ['ECMWF AIFS', 'ecmwf_aifs025_single'],
  ['NOAA GFS', 'gfs_seamless'],
  ['DWD ICON', 'icon_seamless'],
  ['Météo-France', 'meteofrance_seamless'],
  ['UK Met Office', 'ukmo_seamless'],
  ['Environment Canada GEM', 'gem_seamless'],
  ['JMA', 'jma_seamless'],
  ['CMA GRAPES', 'cma_grapes_global'],
  ['MET Norway', 'metno_seamless'],
  ['DMI', 'dmi_seamless'],
  ['KNMI', 'knmi_seamless'],
  ['MeteoSwiss', 'meteoswiss_icon_seamless'],
  ['ItaliaMeteo ICON-2I', 'italia_meteo_arpae_icon_2i'],
  ['Open-Meteo Best Match', 'best_match']
];

const MODEL_URLS = {
  'ECMWF IFS': 'https://www.ecmwf.int/en/forecasts',
  'ECMWF AIFS': 'https://www.ecmwf.int/en/forecasts/dataset/aifs-machine-learning-data',
  'NOAA GFS': 'https://www.ncei.noaa.gov/products/weather-climate-models/global-forecast',
  'DWD ICON': 'https://www.dwd.de/EN/ourservices/nwp_forecast_data/nwp_forecast_data.html',
  'Météo-France': 'https://meteofrance.com/',
  'UK Met Office': 'https://www.metoffice.gov.uk/weather/specialist-forecasts/model-output',
  'Environment Canada GEM': 'https://weather.gc.ca/model_forecast/index_e.html',
  'JMA': 'https://www.jma.go.jp/jma/en/Activities/nwp.html',
  'CMA GRAPES': 'https://www.cma.gov.cn/en/',
  'MET Norway': 'https://www.met.no/en',
  'DMI': 'https://www.dmi.dk/',
  'KNMI': 'https://www.knmi.nl/home',
  'MeteoSwiss': 'https://www.meteoswiss.admin.ch/',
  'ItaliaMeteo ICON-2I': 'https://www.agenziaitaliameteo.it/',
  'Open-Meteo Best Match': 'https://open-meteo.com/en/docs'
};
const MODEL_ROLE = {
  'ECMWF IFS': 'primary', 'DWD ICON': 'primary',
  'NOAA GFS': 'contrast', 'Environment Canada GEM': 'contrast'
};

const finite = values => values.filter(Number.isFinite).sort((a, b) => a - b);
const percentile = (values, p) => {
  const a = finite(values);
  if (!a.length) return null;
  const index = (a.length - 1) * p;
  const lower = Math.floor(index), upper = Math.ceil(index);
  return lower === upper ? a[lower] : a[lower] + (a[upper] - a[lower]) * (index - lower);
};
const median = values => percentile(values, .5);
const average = values => {
  const a = finite(values);
  return a.length ? a.reduce((x, y) => x + y, 0) / a.length : null;
};
const max = values => { const a = finite(values); return a.length ? a.at(-1) : null; };
const min = values => { const a = finite(values); return a.length ? a[0] : null; };
const round = (n, d = 0) => n == null ? null : Number(n.toFixed(d));

function madridParts(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Madrid', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23', weekday: 'short'
  }).formatToParts(date);
  return Object.fromEntries(parts.map(part => [part.type, part.value]));
}

function nextSundayISO() {
  const now = new Date();
  const weekday = new Intl.DateTimeFormat('en-US', { timeZone: 'Europe/Madrid', weekday: 'short' }).format(now);
  const offset = ({ Sun: 0, Mon: 6, Tue: 5, Wed: 4, Thu: 3, Fri: 2, Sat: 1 })[weekday];
  const target = new Date(now.getTime() + offset * 86400000);
  const p = madridParts(target);
  return `${p.year}-${p.month}-${p.day}`;
}

async function fetchModelElevation(model, date, elevation) {
  const qs = new URLSearchParams({
    latitude: String(LOCATION.latitude), longitude: String(LOCATION.longitude),
    elevation: String(elevation), timezone: 'Europe/Madrid',
    start_date: date, end_date: date, models: model, wind_speed_unit: 'kmh',
    hourly: 'temperature_2m,snowfall,precipitation_probability,wind_speed_10m,wind_gusts_10m,visibility,weather_code'
  });
  const response = await fetch(`https://api.open-meteo.com/v1/forecast?${qs}`, {
    headers: { 'User-Agent': 'GRClub-weather/2.0' }, signal: AbortSignal.timeout(25000)
  });
  if (!response.ok) throw new Error(`${response.status}`);
  const json = await response.json();
  if (!json.hourly?.time?.length) throw new Error('sin datos');
  const rows = json.hourly.time.map((time, index) => ({
    hour: Number(time.slice(11, 13)),
    temperature: json.hourly.temperature_2m?.[index],
    snowfall: json.hourly.snowfall?.[index],
    precipitationProbability: json.hourly.precipitation_probability?.[index],
    wind: json.hourly.wind_speed_10m?.[index],
    gust: json.hourly.wind_gusts_10m?.[index],
    visibility: json.hourly.visibility?.[index],
    weatherCode: json.hourly.weather_code?.[index]
  })).filter(row => row.hour >= OPERATING_HOURS.start && row.hour < OPERATING_HOURS.end);
  if (!rows.length) throw new Error('sin horas de jornada');
  return rows;
}

async function fetchModel([name, model], date) {
  const bands = await Promise.all(ELEVATIONS.map(elevation => fetchModelElevation(model, date, elevation)));
  const rows = bands[0].map((row, index) => {
    const levels = bands.map(band => band[index]).filter(Boolean);
    return {
      hour: row.hour,
      temperature: average(levels.map(level => level.temperature)),
      snowfall: average(levels.map(level => level.snowfall)),
      precipitationProbability: max(levels.map(level => level.precipitationProbability)),
      wind: average(levels.map(level => level.wind)),
      gust: average(levels.map(level => level.gust)),
      visibility: min(levels.map(level => level.visibility)),
      weatherCode: median(levels.map(level => level.weatherCode))
    };
  });
  return { name, model, rows, elevations: ELEVATIONS };
}

const cleanXml = value => String(value || '').replace(/<!\[CDATA\[|\]\]>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
async function fetchAemet(date) {
  const compact = date.replaceAll('-', '');
  const url = `https://www.aemet.es/xml/montana/${compact}_predmmon_nev1.xml`;
  const response = await fetch(url, { headers: { 'User-Agent': 'GRClub-weather/2.1' }, signal: AbortSignal.timeout(20000) });
  if (!response.ok) throw new Error(`AEMET ${response.status}`);
  const xml = new TextDecoder('iso-8859-1').decode(await response.arrayBuffer());
  const section = name => cleanXml(xml.match(new RegExp(`<apartado nombre="${name}">[\\s\\S]*?<texto>([\\s\\S]*?)<\\/texto>`, 'i'))?.[1]);
  const wind = section('viento');
  const cloud = section('nubosidad');
  const precipitation = section('pcp');
  const temperature = section('temperatura');
  const combined = `${wind} ${cloud}`.toLowerCase();
  const assessment = /huracan|muy fuertes/.test(combined) ? 'Desfavorable' : /fuerte|reducida/.test(combined) ? 'Difícil' : 'Aceptable';
  return {
    name: 'AEMET · Predicción de montaña', type: 'official', assessment,
    summary: [wind, cloud, precipitation].filter(Boolean).join(' '),
    wind, cloud, precipitation, temperature,
    url: `https://www.aemet.es/es/eltiempo/prediccion/montana?p=nev1&w=3`
  };
}

const modelSignature = model => model.rows.map(row => [row.gust, row.wind, row.temperature, row.snowfall].map(value => Number.isFinite(value) ? Number(value).toFixed(2) : 'x').join('/')).join('|');
function uniqueIndependentModels(allModels) {
  const seen = new Set();
  return allModels.filter(model => {
    if (model.model === 'best_match') return false;
    const signature = modelSignature(model);
    if (seen.has(signature)) return false;
    seen.add(signature);
    return true;
  });
}

// Valoración operativa para una estación de esquí. Se usan km/h, no las
// etiquetas cualitativas de cada proveedor. A partir de 50 km/h existe riesgo
// real de cierre de remontes expuestos; las rachas muy fuertes dominan la nota.
function severity({ gust, wind, visibility, snowfall, precipitation }) {
  let score = 10;
  if (gust >= 80) score -= 7;
  else if (gust >= 65) score -= 5.5;
  else if (gust >= 50) score -= 4;
  else if (gust >= 40) score -= 2.5;
  else if (gust >= 30) score -= 1;

  if (wind >= 50) score -= 3;
  else if (wind >= 40) score -= 2;
  else if (wind >= 30) score -= 1;

  if (visibility != null && visibility < 250) score -= 3;
  else if (visibility != null && visibility < 750) score -= 2.25;
  else if (visibility != null && visibility < 1500) score -= 1.5;
  else if (visibility != null && visibility < 3000) score -= 1;

  if (snowfall >= 1.5) score -= 1.5;
  else if (snowfall >= .5) score -= .75;
  if (precipitation >= 80) score -= .5;
  else if (precipitation >= 55) score -= .25;

  // Topes de seguridad: otras variables no pueden compensar un viento de cierre.
  if (gust >= 80 || wind >= 50) score = Math.min(score, 1.5);
  else if (gust >= 65 || wind >= 40) score = Math.min(score, 2.5);
  else if (gust >= 50) score = Math.min(score, 4);
  if (visibility != null && visibility < 250) score = Math.min(score, 3.5);
  return Math.max(0, Math.min(10, score));
}

function labelFor(score) {
  if (score < 2.5) return 'Muy difícil';
  if (score < 4) return 'Difícil';
  if (score < 6) return 'Desfavorable';
  if (score < 7.5) return 'Aceptable';
  return 'Favorable';
}

function headline(score) {
  if (score < 2.5) return 'Jornada muy complicada';
  if (score < 4) return 'Jornada complicada';
  if (score < 6) return 'Condiciones desfavorables';
  if (score < 7.5) return 'Jornada aceptable';
  return 'Buenas condiciones';
}

const targetDate = nextSundayISO();
const [modelResults, aemetResult] = await Promise.all([
  Promise.allSettled(MODELS.map(model => fetchModel(model, targetDate))),
  fetchAemet(targetDate).catch(() => null)
]);
const settled = modelResults;
const rawModels = settled.filter(result => result.status === 'fulfilled').map(result => result.value);
const models = uniqueIndependentModels(rawModels);
const failures = settled.filter(result => result.status === 'rejected').length;
if (models.length < 6) throw new Error(`Solo respondieron ${models.length} modelos; se conserva el informe anterior.`);

const hours = Array.from({ length: OPERATING_HOURS.end - OPERATING_HOURS.start }, (_, index) => index + OPERATING_HOURS.start).map(hour => {
  const rows = models.map(model => model.rows.find(row => row.hour === hour)).filter(Boolean);
  return {
    hour,
    temperature: median(rows.map(row => row.temperature)),
    snowfall: median(rows.map(row => row.snowfall)),
    precipitationProbability: percentile(rows.map(row => row.precipitationProbability), .75),
    wind: percentile(rows.map(row => row.wind), .75),
    gust: median(rows.map(row => row.gust)),
    gustPrudent: percentile(rows.map(row => row.gust), .75),
    gustHigh: percentile(rows.map(row => row.gust), .9),
    visibility: percentile(rows.map(row => row.visibility), .25),
    weatherCode: median(rows.map(row => row.weatherCode))
  };
});

const slots = [[8, 10], [10, 13], [13, 16]].map(([from, to]) => {
  const rows = hours.filter(row => row.hour >= from && row.hour < to);
  const conditions = {
    gust: max(rows.map(row => row.gust)),
    wind: max(rows.map(row => row.wind)),
    snowfall: average(rows.map(row => row.snowfall)),
    visibility: min(rows.map(row => row.visibility)),
    precipitation: max(rows.map(row => row.precipitationProbability))
  };
  const score = severity(conditions);
  return {
    time: `${String(from).padStart(2, '0')}:00–${String(to).padStart(2, '0')}:00`,
    label: labelFor(score), score: round(score, 1),
    gust: round(conditions.gust), wind: round(conditions.wind)
  };
});

const modelPeakGusts = models.map(model => max(model.rows.map(row => row.gust))).filter(Number.isFinite);
const modelPeakWinds = models.map(model => max(model.rows.map(row => row.wind))).filter(Number.isFinite);
const ratioAtLeast = (values, threshold) => values.length ? values.filter(value => value >= threshold).length / values.length : 0;
const closureSupport = ratioAtLeast(modelPeakGusts, 50);
const severeSupport = ratioAtLeast(modelPeakGusts, 65);
const sustainedClosureSupport = ratioAtLeast(modelPeakWinds, 40);
const closureHours = hours.filter(row => {
  const observations = models.map(model => model.rows.find(item => item.hour === row.hour)?.gust).filter(Number.isFinite);
  return ratioAtLeast(observations, 50) >= .5;
}).length;

// La jornada se valora por su tramo más delicado y por la media, no por una
// media simple que pueda ocultar dos horas incompatibles con la apertura.
const slotAverage = average(slots.map(slot => slot.score));
const slotWorst = min(slots.map(slot => slot.score));
const overallScore = round(.6 * slotWorst + .4 * slotAverage, 1);
const gustMax = round(max(hours.map(row => row.gust)));
const gustPrudent = round(max(hours.map(row => row.gustPrudent)));
const gustHigh = round(max(hours.map(row => row.gustHigh)));
const windMax = round(max(hours.map(row => row.wind)));
const snowTotal = round(hours.reduce((sum, row) => sum + (Number.isFinite(row.snowfall) ? row.snowfall : 0), 0), 1);
const tempMin = round(min(hours.map(row => row.temperature)));
const tempMax = round(max(hours.map(row => row.temperature)));
const visibilityMin = round(min(hours.map(row => row.visibility)));
const precipitationMax = round(max(hours.map(row => row.precipitationProbability)));
const modelDetails = models.map(model => {
  const gust = round(max(model.rows.map(row => row.gust)));
  const wind = round(max(model.rows.map(row => row.wind)));
  const snow = round(model.rows.reduce((sum, row) => sum + (Number.isFinite(row.snowfall) ? row.snowfall : 0), 0), 1);
  const hasOperationalWind = Number.isFinite(gust);
  const modelScore = hasOperationalWind ? severity({
    gust, wind,
    snowfall: average(model.rows.map(row => row.snowfall)),
    visibility: min(model.rows.map(row => row.visibility)),
    precipitation: max(model.rows.map(row => row.precipitationProbability))
  }) : null;
  return { name: model.name, type: 'model', gust, wind, snow, score: round(modelScore, 1), assessment: hasOperationalWind ? labelFor(modelScore) : 'Datos parciales', url: MODEL_URLS[model.name] };
}).sort((a, b) => (a.gust ?? 999) - (b.gust ?? 999));
const closureRisk = (closureSupport >= .75 && closureHours >= 3) || severeSupport >= .6 || sustainedClosureSupport >= .6
  ? 'muy alto'
  : closureSupport >= .6 && closureHours >= 2
    ? 'alto'
    : closureSupport >= .45 && closureHours >= 1
      ? 'significativo'
      : closureSupport >= .25 || gustMax >= 50
        ? 'incierto'
        : gustMax >= 40 ? 'moderado' : 'bajo';
const closurePercent = round(closureSupport * 100);
const decision = closureRisk === 'muy alto'
  ? 'Probabilidad elevada de cierres: conviene preparar un plan alternativo y confirmar con Cetursa.'
  : closureRisk === 'alto'
    ? 'Riesgo alto, pero no equivale a cierre confirmado: esperar al parte oficial más próximo antes de anular.'
    : closureRisk === 'significativo'
      ? 'Hay riesgo operativo, pero el consenso aún no justifica cancelar; revisar la siguiente actualización.'
      : closureRisk === 'incierto'
        ? 'Los modelos discrepan: no hay base suficiente para cancelar ahora.'
        : 'El consenso no apunta actualmente a un cierre general por viento.';
const trend = slots.at(-1).score - slots[0].score;
const trendText = trend > 1 ? 'La previsión mejora durante la jornada.' : trend < -1 ? 'Las condiciones empeoran durante la jornada.' : 'La previsión se mantiene bastante estable.';
const warnings = [];
if (gustMax >= 50) warnings.push(`Riesgo ${closureRisk} de limitación o cierre de remontes expuestos: el ${closurePercent}% de los modelos independientes supera 50 km/h en algún momento, durante ${closureHours} h con consenso mayoritario. Racha más probable ${gustMax} km/h; racha alta posible ${gustPrudent} km/h.`);
else if (gustMax >= 40) warnings.push(`Viento relevante en cotas altas, con rachas de consenso de ${gustMax} km/h.`);
if (visibilityMin != null && visibilityMin < 1500) warnings.push(`Visibilidad muy reducida en el peor tramo: aproximadamente ${visibilityMin} m.`);
if (!warnings.length) warnings.push('Sin señales meteorológicas críticas en el consenso de 08:00 a 16:00.');
const summaryBits = [];
if (gustMax >= 40) summaryBits.push(`rachas operativas de ${gustMax} km/h`);
if (snowTotal >= .5) summaryBits.push(`${snowTotal} cm de nieve entre 08:00 y 16:00`);
if (precipitationMax >= 50) summaryBits.push(`probabilidad de precipitación de hasta el ${precipitationMax}%`);
const summary = `${headline(overallScore)} entre 08:00 y 16:00${summaryBits.length ? ` por ${summaryBits.join(', ')}` : ''}. ${trendText}`;
const nowParts = madridParts();
const offset = new Date().toLocaleString('en-US', { timeZone: 'Europe/Madrid', timeZoneName: 'longOffset' }).match(/GMT([+-]\d{2}:\d{2})/)?.[1] || '+01:00';
const updatedAt = `${nowParts.year}-${nowParts.month}-${nowParts.day}T${nowParts.hour}:${nowParts.minute}:00${offset}`;
const targetLabel = new Intl.DateTimeFormat('es-ES', { timeZone: 'Europe/Madrid', weekday: 'long', day: 'numeric', month: 'long' }).format(new Date(`${targetDate}T12:00:00${offset}`));

const report = {
  schemaVersion: 2,
  location: 'Sierra Nevada · franja operativa 2.500–2.700 m',
  elevationBand: { min: 2500, max: 2700, method: 'Promedio de 2.500 y 2.700 m por modelo; se conserva el peor valor de visibilidad y precipitación.' },
  period: '08:00–16:00',
  targetDate,
  targetLabel: targetLabel.charAt(0).toUpperCase() + targetLabel.slice(1),
  updatedAt,
  updatedLabel: `${nowParts.hour}:${nowParts.minute}`,
  score: overallScore,
  headline: headline(overallScore),
  slots,
  metrics: { gustMax, gustPrudent, gustHigh, windMax, closureRisk, closurePercent, closureHours, snowTotal, tempMin, tempMax, visibilityMin, precipitationMax },
  decision,
  warning: warnings.join(' '),
  summary,
  consensus: { used: models.length, received: rawModels.length, attempted: MODELS.length, failed: failures, duplicatesExcluded: rawModels.length - models.length, names: models.map(model => model.name), method: 'Mediana de modelos independientes para la nota; las salidas idénticas y Best Match no añaden votos. P75 se muestra como racha alta posible; P25 para visibilidad; la peor franja pesa un 60%.' },
  sources: {
    official: aemetResult ? [aemetResult] : [],
    priority: [{
      name: 'AEMET · HARMONIE-AROME', type: 'priority', assessment: 'Referencia prioritaria',
      summary: 'Modelo de alta resolución de AEMET para la Península (2,5 km y hasta 48 horas). Se consulta especialmente para viento, racha máxima, precipitación y efectos locales del relieve.',
      url: 'https://www.aemet.es/es/eltiempo/prediccion/modelosnumericos/harmonie_arome'
    }],
    models: modelDetails.map(item => ({ ...item, role: MODEL_ROLE[item.name] || 'support' })),
    hierarchy: ['AEMET montaña y HARMONIE-AROME', 'ECMWF e ICON', 'GFS y GEM como contraste', 'Resto de modelos como apoyo', 'Cetursa para el estado operativo'],
    note: 'AEMET se muestra como predicción oficial interpretada. HARMONIE-AROME es una referencia prioritaria, pero no se le atribuye una cifra puntual si AEMET no la publica. Las salidas idénticas se cuentan una sola vez.'
  },
  source: 'Consenso automatizado de modelos meteorológicos nacionales e internacionales mediante Open-Meteo',
  disclaimer: 'Análisis meteorológico de apoyo centrado en 08:00–16:00. La decisión final corresponde a Cetursa y al club.'
};

await writeFile('weather.json', `${JSON.stringify(report, null, 2)}\n`, 'utf8');
console.log(`Informe ${targetDate} 08:00–16:00: ${models.length}/${MODELS.length} modelos, valoración ${overallScore}/10, riesgo de cierre ${closureRisk}`);
