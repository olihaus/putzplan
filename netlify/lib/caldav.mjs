// Termine direkt per CalDAV lesen (iCloud mit app-spezifischem Passwort, funktioniert auch mit anderen CalDAV-Servern).
// ENV:
//   CALDAV_USER       Apple-ID (E-Mail)
//   CALDAV_PASSWORD   app-spezifisches Passwort (account.apple.com → App-spezifische Passwörter)
//   CALDAV_CALENDARS  optional: Kalendernamen, kommagetrennt (leer = alle Terminkalender)
//   CALDAV_URL        optional, Standard https://caldav.icloud.com/

const DEFAULT_URL = 'https://caldav.icloud.com/';
let cache = null; // Kalenderliste zwischenspeichern, solange die Function warm ist

export const caldavConfigured = () => Boolean(process.env.CALDAV_USER && process.env.CALDAV_PASSWORD);

// ---------- Minimaler XML-Leser für DAV-Multistatus ----------
const decode = (s) => s
  .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
  .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n))
  .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16)))
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
const tag = (name) => new RegExp(`<(?:[\\w-]+:)?${name}\\b[^>]*?(?:/>|>([\\s\\S]*?)</(?:[\\w-]+:)?${name}>)`, 'i');
const inner = (xml, name) => { const m = xml.match(tag(name)); return m ? (m[1] ?? '') : null; };
const responses = (xml) => [...xml.matchAll(/<(?:[\w-]+:)?response\b[^>]*>([\s\S]*?)<\/(?:[\w-]+:)?response>/gi)].map((m) => m[1]);
const okProps = (resp) => [...resp.matchAll(/<(?:[\w-]+:)?propstat\b[^>]*>([\s\S]*?)<\/(?:[\w-]+:)?propstat>/gi)]
  .map((m) => m[1]).filter((p) => /\s200\s/.test(inner(p, 'status') || '')).join('');

// ---------- HTTP ----------
async function dav(url, method, body, { depth = '0', fetchFn = fetch, trace } = {}) {
  const auth = 'Basic ' + Buffer.from(`${process.env.CALDAV_USER}:${process.env.CALDAV_PASSWORD}`).toString('base64');
  let target = url;
  for (let hop = 0; hop < 5; hop++) {
    const res = await fetchFn(target, {
      method, body, redirect: 'manual', signal: AbortSignal.timeout(10000),
      headers: { Authorization: auth, Depth: depth, 'Content-Type': 'application/xml; charset=utf-8' },
    });
    if ([301, 302, 307, 308].includes(res.status) && res.headers.get('location')) { target = new URL(res.headers.get('location'), target).href; continue; }
    if (res.status === 401) throw new Error('CalDAV: Anmeldung abgelehnt – Apple-ID oder app-spezifisches Passwort prüfen');
    if (res.status !== 207 && !res.ok) throw new Error(`CalDAV HTTP ${res.status}`);
    const xml = await res.text();
    trace?.push({ method, depth, url: target, status: res.status, xml: xml.slice(0, 4000) });
    return { xml, url: target };
  }
  throw new Error('CalDAV: zu viele Weiterleitungen');
}

const PROP = (p) => `<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop>${p}</d:prop></d:propfind>`;

/** Alle Terminkalender des Kontos: [{ name, url }] */
export async function listCalendars(fetchFn = fetch, trace) {
  const key = `${process.env.CALDAV_URL}|${process.env.CALDAV_USER}`;
  if (!trace && cache?.key === key && Date.now() - cache.at < 6 * 3600e3) return cache.list;

  const base = process.env.CALDAV_URL || DEFAULT_URL;
  const a = await dav(base, 'PROPFIND', PROP('<d:current-user-principal/>'), { fetchFn, trace });
  const principalHref = inner(inner(a.xml, 'current-user-principal') || '', 'href');
  if (!principalHref) throw new Error('CalDAV: kein Benutzerkonto gefunden');
  const principal = new URL(decode(principalHref).trim(), a.url).href;

  const b = await dav(principal, 'PROPFIND', PROP('<c:calendar-home-set/>'), { fetchFn, trace });
  const homeHref = inner(inner(b.xml, 'calendar-home-set') || '', 'href');
  if (!homeHref) throw new Error('CalDAV: keine Kalender gefunden');
  const home = new URL(decode(homeHref).trim(), b.url).href;

  const c = await dav(home, 'PROPFIND', PROP('<d:displayname/><d:resourcetype/><c:supported-calendar-component-set/>'), { depth: '1', fetchFn, trace });
  const list = [];
  for (const r of responses(c.xml)) {
    const props = okProps(r);
    const type = inner(props, 'resourcetype') || '';
    if (!/<(?:[\w-]+:)?calendar\b/i.test(type)) continue;
    const comps = inner(props, 'supported-calendar-component-set');
    if (comps !== null && comps !== '' && !/name\s*=\s*["']?VEVENT/i.test(comps)) continue; // Erinnerungslisten (VTODO) auslassen
    const href = decode(inner(r, 'href') || '').trim();
    list.push({ name: decode(inner(props, 'displayname') || '').trim() || href, url: new URL(href, c.url).href });
  }
  if (list.length) cache = { key, at: Date.now(), list };
  return list;
}

const utc = (d) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');

/**
 * Lädt die ICS-Daten aller gewählten Kalender im Zeitraum.
 * @returns {Promise<{ texts: string[], errors: string[] }>}
 */
export async function caldavTexts(from, to, fetchFn = fetch) {
  const wanted = (process.env.CALDAV_CALENDARS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  const all = await listCalendars(fetchFn);
  const chosen = wanted.length ? all.filter((c) => wanted.includes(c.name.toLowerCase())) : all;
  const errors = [];
  const missing = wanted.filter((w) => !all.some((c) => c.name.toLowerCase() === w));
  if (missing.length) errors.push(`Kalender nicht gefunden: ${missing.join(', ')} (vorhanden: ${all.map((c) => c.name).join(', ')})`);

  const body = `<?xml version="1.0" encoding="utf-8"?>
<c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
  <d:prop><c:calendar-data/></d:prop>
  <c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT">
    <c:time-range start="${utc(from)}" end="${utc(to)}"/>
  </c:comp-filter></c:comp-filter></c:filter>
</c:calendar-query>`;

  const texts = [];
  await Promise.all(chosen.map(async (cal) => {
    try {
      const { xml } = await dav(cal.url, 'REPORT', body, { depth: '1', fetchFn });
      for (const r of responses(xml)) {
        const data = inner(okProps(r), 'calendar-data');
        if (data) texts.push(decode(data));
      }
    } catch (e) {
      errors.push(`${cal.name}: ${e.message}`);
    }
  }));
  return { texts, errors };
}
