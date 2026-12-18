import { writeFile } from 'node:fs/promises';

const LOCATION = { latitude: 37.095, longitude: -3.399, elevation: 2500 };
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

const median = values => {
  const a = values.filter(Number.isFinite).sort((x, y) => x - y);
  if (!a.length) return null;
  const m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
};
const average = values => {
  const a = values.filter(Number.isFinite);
  return a.length ? a.reduce((x, y) => x + y, 0) / a.length : null;
};
const max = values => {
  const a = values.filter(Number.isFinite);
  return a.length ? Math.max(...a) : null;
};
const min = values => {
  const a = values.filter(Number.isFinite);
  return a.length ? Math.min(...a) : null;
};
const round = (n, d = 0) => n == null ? null : Number(n.toFixed(d));

function madridParts(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Madrid', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23', weekday: 'short'
  }).formatToParts(date);
  return Object.fromEntries(parts.map(p => [p.type, p.value]));
}

function nextSundayISO() {
  const now = new Date();
  const weekday = new Intl.DateTimeFormat('en-US', { timeZone: 'Europe/Madrid', weekday: 'short' }).format(now);
  const offset = ({ Sun: 0, Mon: 6, Tue: 5, Wed: 4, Thu: 3, Fri: 2, Sat: 1 })[weekday];
  const target = new Date(now.getTime() + offset * 86400000);
  const p = madridParts(target);
  return `${p.year}-${p.month}-${p.day}`;
}

async function fetchModel([name, model], date) {
  const qs = new URLSearchParams({
    latitude: String(LOCATION.latitude), longitude: String(LOCATION.longitude),
    elevation: String(LOCATION.elevation), timezone: 'Europe/Madrid',
    start_date: date, end_date: date, models: model,
    hourly: 'temperature_2m,snowfall,precipitation_probability,wind_gusts_10m,visibility,weather_code'
  });
  const response = await fetch(`https://api.open-meteo.com/v1/forecast?${qs}`, {
    headers: { 'User-Agent': 'GRClub-weather/1.0' }, signal: AbortSignal.timeout(20000)
  });
  if (!response.ok) throw new Error(`${response.status}`);
  const json = await response.json();
  if (!json.hourly?.time?.length) throw new Error('sin datos');
  const rows = json.hourly.time.map((time, i) => ({
    hour: Number(time.slice(11, 13)),
    temperature: json.hourly.temperature_2m?.[i],
    snowfall: json.hourly.snowfall?.[i],
    precipitationProbability: json.hourly.precipitation_probability?.[i],
    gust: json.hourly.wind_gusts_10m?.[i],
    visibility: json.hourly.visibility?.[i],
    weatherCode: json.hourly.weather_code?.[i]
  })).filter(r => r.hour >= 8 && r.hour < 16);
  if (!rows.length) throw new Error('sin horas de jornada');
  return { name, model, rows };
}

function severity(gust, snow, visibility, precipitation) {
  let score = 10;
  if (gust >= 90) score -= 5; else if (gust >= 70) score -= 4; else if (gust >= 50) score -= 2.5; else if (gust >= 35) score -= 1;
  if (visibility != null && visibility < 1000) score -= 2.5; else if (visibility != null && visibility < 3000) score -= 1.5;
  if (snow >= 1.5) score -= 1.5; else if (snow >= .5) score -= .75;
  if (precipitation >= 80) score -= 1; else if (precipitation >= 55) score -= .5;
  return Math.max(0, Math.min(10, score));
}

function labelFor(score) {
  if (score < 3) return 'Muy difícil';
  if (score < 4.5) return 'Difícil';
  if (score < 6) return 'Desfavorable';
  if (score < 7.5) return 'Aceptable';
  return 'Favorable';
}

function headline(score) {
  if (score < 3) return 'Jornada muy complicada';
  if (score < 4.5) return 'Jornada complicada';
  if (score < 6) return 'Condiciones desfavorables';
  if (score < 7.5) return 'Jornada aceptable';
  return 'Buenas condiciones';
}

const targetDate = nextSundayISO();
const settled = await Promise.allSettled(MODELS.map(m => fetchModel(m, targetDate)));
const models = settled.filter(x => x.status === 'fulfilled').map(x => x.value);
const failures = settled.filter(x => x.status === 'rejected').length;
if (models.length < 4) throw new Error(`Solo respondieron ${models.length} modelos; se conserva el informe anterior.`);

const hours = Array.from({ length: 8 }, (_, i) => i + 8).map(hour => {
  const rows = models.map(m => m.rows.find(r => r.hour === hour)).filter(Boolean);
  return {
    hour,
    temperature: median(rows.map(r => r.temperature)),
    snowfall: median(rows.map(r => r.snowfall)),
    precipitationProbability: median(rows.map(r => r.precipitationProbability)),
    gust: median(rows.map(r => r.gust)),
    visibility: median(rows.map(r => r.visibility)),
    weatherCode: median(rows.map(r => r.weatherCode))
  };
});

const slots = [[8, 10], [10, 13], [13, 16]].map(([from, to]) => {
  const rows = hours.filter(r => r.hour >= from && r.hour < to);
  const gust = max(rows.map(r => r.gust));
  const snow = average(rows.map(r => r.snowfall));
  const visibility = min(rows.map(r => r.visibility));
  const precipitation = max(rows.map(r => r.precipitationProbability));
  const score = severity(gust, snow, visibility, precipitation);
  return { time: `${String(from).padStart(2, '0')}:00–${String(to).padStart(2, '0')}:00`, label: labelFor(score), score: round(score, 1) };
});

const overallScore = round(average(slots.map(s => s.score)), 1);
const gustMax = round(max(hours.map(r => r.gust)));
const snowTotal = round(hours.reduce((sum, r) => sum + (Number.isFinite(r.snowfall) ? r.snowfall : 0), 0), 1);
const tempMin = round(min(hours.map(r => r.temperature)));
const tempMax = round(max(hours.map(r => r.temperature)));
const visibilityMin = round(min(hours.map(r => r.visibility)));
const precipitationMax = round(max(hours.map(r => r.precipitationProbability)));
const trend = slots[2].score - slots[0].score;
const trendText = trend > 1 ? 'La previsión mejora durante la jornada.' : trend < -1 ? 'Las condiciones empeoran durante la jornada.' : 'La previsión se mantiene bastante estable.';
const warnings = [];
if (gustMax >= 70) warnings.push('El viento puede limitar la apertura de remontes.');
else if (gustMax >= 50) warnings.push('Atención a las rachas fuertes en cotas altas.');
if (visibilityMin != null && visibilityMin < 1500) warnings.push('Posibles problemas de visibilidad.');
if (!warnings.length) warnings.push('Sin señales meteorológicas críticas en el consenso actual.');
const summaryBits = [];
if (gustMax >= 50) summaryBits.push(`rachas de hasta ${gustMax} km/h`);
if (snowTotal >= .5) summaryBits.push(`${snowTotal} cm de nieve prevista durante la jornada`);
if (precipitationMax >= 50) summaryBits.push(`precipitación con probabilidad máxima del ${precipitationMax}%`);
const summary = `${headline(overallScore)}${summaryBits.length ? ` por ${summaryBits.join(', ')}` : ''}. ${trendText}`;
const nowParts = madridParts();
const updatedAt = `${nowParts.year}-${nowParts.month}-${nowParts.day}T${nowParts.hour}:${nowParts.minute}:00+01:00`;
const targetLabel = new Intl.DateTimeFormat('es-ES', { timeZone: 'Europe/Madrid', weekday: 'long', day: 'numeric', month: 'long' }).format(new Date(`${targetDate}T12:00:00+01:00`));

const report = {
  schemaVersion: 1,
  location: 'Sierra Nevada · 2.500 m',
  targetDate,
  targetLabel: targetLabel.charAt(0).toUpperCase() + targetLabel.slice(1),
  updatedAt,
  updatedLabel: `${nowParts.hour}:${nowParts.minute}`,
  score: overallScore,
  headline: headline(overallScore),
  slots,
  metrics: { gustMax, snowTotal, tempMin, tempMax, visibilityMin, precipitationMax },
  warning: warnings.join(' '),
  summary,
  consensus: { used: models.length, attempted: MODELS.length, failed: failures, names: models.map(m => m.name) },
  source: 'Consenso automatizado de modelos meteorológicos mediante Open-Meteo',
  disclaimer: 'Análisis meteorológico de apoyo. No sustituye el parte oficial de Cetursa ni la decisión del club.'
};

await writeFile('weather.json', `${JSON.stringify(report, null, 2)}\n`, 'utf8');
console.log(`Informe ${targetDate}: ${models.length}/${MODELS.length} modelos, valoración ${overallScore}/10`);
