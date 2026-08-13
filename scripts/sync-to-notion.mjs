#!/usr/bin/env node
// Syncs this school website's metadata to the "High School Website Project" Notion database.
// Intended to run from the repository root after the index.html and storage defaults are customised.

import fs from 'node:fs';
import path from 'node:path';

const NOTION_DATABASE_ID = process.env.NOTION_DATABASE_ID || '32700777-bebd-80d3-9fbd-d7516a265e10';
const NOTION_TOKEN = process.env.NOTION_TOKEN;
const GITHUB_REPOSITORY = process.env.GITHUB_REPOSITORY;

const PROVINCES = [
  'Eastern Cape',
  'Free State',
  'Gauteng',
  'KwaZulu-Natal',
  'Limpopo',
  'Mpumalanga',
  'Northern Cape',
  'North West',
  'Western Cape',
];

function log(...args) {
  // eslint-disable-next-line no-console
  console.log('[sync-to-notion]', ...args);
}

function fatal(...args) {
  // eslint-disable-next-line no-console
  console.error('[sync-to-notion]', ...args);
  process.exit(1);
}

async function notion(method, endpoint, body) {
  const res = await fetch(`https://api.notion.com/v1${endpoint}`, {
    method,
    headers: {
      Authorization: `Bearer ${NOTION_TOKEN}`,
      'Notion-Version': '2022-06-28',
      'Content-Type': 'application/json',
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(`Notion ${method} ${endpoint} failed (${res.status}): ${JSON.stringify(data)}`);
  }
  return data;
}

function readText(...segments) {
  const file = path.resolve(...segments);
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return '';
  }
}

function extractObjectLiteral(source, varName) {
  // Match the first `=` after the variable declaration and expect `{` immediately after it.
  const regex = new RegExp(`const\\s+${varName}\\b[^=]*=\\s*\\{`);
  const match = source.match(regex);
  if (!match) return null;
  let start = match.index + match[0].length - 1;
  let depth = 1;
  let i = start + 1;
  while (i < source.length && depth > 0) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}') depth--;
    i++;
  }
  const literal = source.slice(start, i);
  try {
    return new Function('return ' + literal)();
  } catch (err) {
    log(`warning: could not parse ${varName}:`, err.message);
    return null;
  }
}

function extractArrayLiteral(source, varName) {
  const regex = new RegExp(`const\\s+${varName}\\b[^=]*=\\s*\\[`);
  const match = source.match(regex);
  if (!match) return null;
  let start = match.index + match[0].length - 1;
  let bracketDepth = 1;
  let braceDepth = 0;
  let inString = null;
  let escape = false;
  let i = start + 1;
  while (i < source.length && (bracketDepth > 0 || braceDepth > 0)) {
    const ch = source[i];
    if (escape) {
      escape = false;
    } else if (ch === '\\') {
      escape = true;
    } else if (ch === '"' || ch === "'" || ch === '`') {
      if (inString === ch) inString = null;
      else if (!inString) inString = ch;
    } else if (!inString) {
      if (ch === '[') bracketDepth++;
      else if (ch === ']') bracketDepth--;
      else if (ch === '{') braceDepth++;
      else if (ch === '}') braceDepth--;
    }
    i++;
  }
  const literal = source.slice(start, i);
  try {
    return new Function('return ' + literal)();
  } catch (err) {
    log(`warning: could not parse ${varName}:`, err.message);
    return null;
  }
}

function getMeta(html, name) {
  const m = html.match(new RegExp(`<meta[^>]+name=["']${name}["'][^>]+content=["']([^"']+)["']`, 'i'));
  return m ? m[1].trim() : null;
}

function getOg(html, prop) {
  const m = html.match(new RegExp(`<meta[^>]+property=["']${prop}["'][^>]+content=["']([^"']+)["']`, 'i'));
  return m ? m[1].trim() : null;
}

function getLink(html, rel) {
  const m = html.match(new RegExp(`<link[^>]+rel=["']${rel}["'][^>]+href=["']([^"']+)["']`, 'i'));
  return m ? m[1].trim() : null;
}

function getTitle(html) {
  const m = html.match(/<title>([^<]+)<\/title>/i);
  return m ? m[1].trim() : null;
}

function getJsonLd(html) {
  const out = [];
  const re = /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    try {
      out.push(JSON.parse(m[1]));
    } catch {
      // ignore malformed JSON-LD
    }
  }
  return out;
}

function findSchoolSchema(jsonLd) {
  return jsonLd.find((x) => x['@type'] === 'School' || (Array.isArray(x['@type']) && x['@type'].includes('School')));
}

function extractSchoolName(title, schema, repoSlug) {
  if (schema?.name) return schema.name;
  if (title) {
    // "School Name | Location" -> "School Name"
    return title.split('|')[0].trim();
  }
  if (repoSlug) {
    return repoSlug
      .split('/')
      .pop()
      .replace(/[-_]+/g, ' ')
      .replace(/\b\w/g, (c) => c.toUpperCase());
  }
  return '';
}

function extractProvince(value) {
  if (!value) return null;
  const text = String(value);
  return PROVINCES.find((p) => text.includes(p)) || null;
}

function findMostRecentDistinctions(results) {
  if (!results || typeof results !== 'object') return null;
  const years = Object.keys(results).sort((a, b) => Number(b) - Number(a));
  for (const year of years) {
    const distinctions = Number(results[year]?.distinctions);
    if (Number.isFinite(distinctions) && distinctions > 0) return distinctions;
  }
  return null;
}

function findTemplateUrl(readme) {
  const m = readme.match(/https:\/\/ai\.studio\/apps\/[^\s)]+/);
  return m ? m[0] : null;
}

function buildProperties(extracted, isCreate) {
  const props = {};

  if (extracted.schoolName) {
    props['School Name'] = { title: [{ text: { content: extracted.schoolName } }] };
  }

  if (extracted.province) {
    props['Province'] = { select: { name: extracted.province } };
  }

  if (extracted.city && extracted.lat != null && extracted.lon != null) {
    props['City/Town'] = { place: { name: extracted.city, lat: extracted.lat, lon: extracted.lon } };
  } else if (extracted.city) {
    // Notion place type requires lat/lon; fall back to rich_text on a different field is not possible,
    // so we only set place if coordinates are available.
    log('warning: city found but no coordinates; skipping City/Town place property');
  }

  if (extracted.district) {
    props['District/Ownership '] = { rich_text: [{ text: { content: extracted.district } }] };
  }

  if (extracted.email) {
    props['Contact Email'] = { email: extracted.email };
  }

  if (extracted.phone) {
    props['Contact Phone'] = { phone_number: extracted.phone };
  }

  if (extracted.contactPerson) {
    props['Contact Person'] = { rich_text: [{ text: { content: extracted.contactPerson } }] };
  }

  if (extracted.vision) {
    props['Vision'] = { rich_text: [{ text: { content: extracted.vision } }] };
  }

  if (extracted.newsAndNotices) {
    props['News & Notices'] = { rich_text: [{ text: { content: extracted.newsAndNotices } }] };
  }

  if (extracted.distinctions != null) {
    props['Subject Distinctions'] = { number: extracted.distinctions };
  }

  if (extracted.websiteUrl) {
    props['Website URL'] = { url: extracted.websiteUrl };
  }

  if (extracted.repoUrl) {
    props['Vercel Project / Repo'] = { url: extracted.repoUrl };
  }

  if (extracted.templateUrl) {
    props['Template Reference URL'] = { url: extracted.templateUrl };
  }

  if (isCreate) {
    const today = new Date().toISOString().split('T')[0];
    props['Action Date'] = { date: { start: today } };
    // Default workflow state for a brand-new website entry.
    props['Project Stage'] = { status: { name: 'Research & Identification' } };
    props['Design Fee'] = { status: { name: 'Not started' } };
  }

  return props;
}

async function findExistingPage(schoolName) {
  const data = await notion('POST', `/databases/${NOTION_DATABASE_ID}/query`, {
    filter: {
      property: 'School Name',
      title: { contains: schoolName },
    },
  });
  return data.results?.[0] || null;
}

async function main() {
  if (!NOTION_TOKEN) {
    fatal('NOTION_TOKEN environment variable is required.');
  }

  const cwd = process.cwd();
  const html = readText(cwd, 'index.html');
  const storageSrc = readText(cwd, 'src', 'admin', 'utils', 'storage.ts');
  const readme = readText(cwd, 'README.md');

  const title = getTitle(html);
  const description = getMeta(html, 'description');
  const canonical = getLink(html, 'canonical');
  const ogUrl = getOg(html, 'og:url');
  const jsonLd = getJsonLd(html);
  const schema = findSchoolSchema(jsonLd);

  const contact = extractObjectLiteral(storageSrc, 'defaultContact') || {};
  const about = extractObjectLiteral(storageSrc, 'defaultAbout') || {};
  const results = extractObjectLiteral(storageSrc, 'defaultResults') || {};
  const newsArr = extractArrayLiteral(storageSrc, 'defaultNews') || [];
  const news = newsArr.map((n) => `${n.title}: ${n.content}`).join('\n');

  const repoSlug = GITHUB_REPOSITORY || '';
  const schoolName = extractSchoolName(title, schema, repoSlug);

  if (!schoolName || schoolName.includes('[SCHOOL') || schoolName.includes('[')) {
    log('School name is still a placeholder or empty; aborting to avoid creating a dummy entry.');
    log('Detected name:', schoolName || '(none)');
    process.exit(0);
  }

  const address = schema?.address || {};
  const streetAddress = address.streetAddress || '';
  const city = address.addressLocality || '';
  const province = address.addressRegion || extractProvince(contact.address) || extractProvince(title) || extractProvince(description) || '';
  const geo = schema?.geo || {};
  const lat = geo.latitude ?? null;
  const lon = geo.longitude ?? null;
  const phone = schema?.telephone || contact.phone || '';
  const email = schema?.email || contact.email || '';
  const websiteUrl = schema?.url || canonical || ogUrl || '';
  const repoUrl = repoSlug ? `https://github.com/${repoSlug}` : '';
  const templateUrl = findTemplateUrl(readme) || 'https://github.com/slmazwi-coder/generic-hig-school-website';
  const contactPerson = about.principalName || '';
  const vision = about.historyParagraphs?.join('\n\n') || description || schema?.description || '';
  const newsAndNotices = news || '';
  const distinctions = findMostRecentDistinctions(results);

  // Use the first part of the street address as a district/ownership hint if it looks like a location.
  const district = streetAddress ? streetAddress.split(',')[0].trim() : '';

  const extracted = {
    schoolName,
    province,
    city,
    lat,
    lon,
    district,
    email,
    phone,
    contactPerson,
    vision,
    newsAndNotices,
    distinctions,
    websiteUrl,
    repoUrl,
    templateUrl,
  };

  log('Extracted data:', JSON.stringify(extracted, null, 2));

  const existing = await findExistingPage(schoolName);

  let page;
  if (existing) {
    log(`Found existing Notion page for "${schoolName}" (${existing.id}); updating.`);
    const props = buildProperties(extracted, false);
    page = await notion('PATCH', `/pages/${existing.id}`, { properties: props });
    log('Updated Notion page:', page.url);
  } else {
    log(`No existing Notion page for "${schoolName}"; creating.`);
    const props = buildProperties(extracted, true);
    page = await notion('POST', '/pages', {
      parent: { database_id: NOTION_DATABASE_ID },
      properties: props,
      icon: { type: 'emoji', emoji: '🏫' },
    });
    log('Created Notion page:', page.url);
  }
}

main().catch((err) => {
  fatal(err.message);
});
