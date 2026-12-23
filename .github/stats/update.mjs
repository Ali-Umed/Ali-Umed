// Draws stats.svg for the profile README.
//
//   node .github/stats/update.mjs          public numbers only (what the daily Action runs)
//   node .github/stats/update.mjs --full   on your own computer, signed in with `gh`:
//                                          also counts private commits, pull requests and issues
//
// Only totals are saved. No repository names, links or commit details.
import fs from 'node:fs';
import { execSync } from 'node:child_process';

const USER = 'Ali-Umed';
const FULL = process.argv.includes('--full');
const token = FULL ? execSync('gh auth token').toString().trim() : process.env.GITHUB_TOKEN;
const dataFile = new URL('./data.json', import.meta.url);
const svgFile = new URL('../../stats.svg', import.meta.url);
const saved = fs.existsSync(dataFile) ? JSON.parse(fs.readFileSync(dataFile, 'utf8')) : {};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

let nextSearch = 0;

async function api(path, body) {
  for (let i = 0; i < 6; i++) {
    // Search allows 30 requests a minute, so keep a steady pace
    if (path.startsWith('search/')) {
      const at = Math.max(Date.now(), nextSearch);
      nextSearch = at + 2100;
      await wait(at - Date.now());
    }
    const res = await fetch(`https://api.github.com/${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'user-agent': USER },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(20000),
    }).catch(() => null);
    if (!res) continue; // no answer: try again
    if (res.ok) {
      const json = await res.json();
      if (json.errors) throw new Error(json.errors[0].message);
      return json;
    }
    if (res.status !== 403 && res.status !== 429) throw new Error(`GitHub answered ${res.status} for ${path.split('?')[0]}`);
    // Over the limit: wait for the next window
    const reset = Number(res.headers.get('x-ratelimit-reset')) * 1000 - Date.now();
    await wait(Math.min(65000, Math.max(3000, reset + 1000)));
  }
  throw new Error('GitHub kept refusing: rate limit');
}

// Public for everyone, always current
const { user } = (await api('graphql', {
  query: `{ user(login: "${USER}") {
    createdAt
    pullRequests { totalCount }
    merged: pullRequests(states: MERGED) { totalCount }
    issues { totalCount }
    contributionsCollection { contributionCalendar { totalContributions } }
    repositories(first: 100, ownerAffiliations: OWNER, isFork: false) { nodes { stargazerCount } }
  } }`,
})).data;

// Commits per month, counting a commit once even if it is in two repositories.
// Finished months never change, so later runs only look at the last two.
const months = { ...saved.commitsByMonth };
if (FULL) {
  const now = new Date();
  const list = [];
  for (let d = new Date(Date.UTC(2023, 0, 1)); d <= now; d.setUTCMonth(d.getUTCMonth() + 1)) list.push(d.toISOString().slice(0, 7));
  const todo = list.filter((x, i) => !(x in months) || i >= list.length - 2);
  const count = async (m) => {
    const last = new Date(Date.UTC(+m.slice(0, 4), +m.slice(5), 0)).getUTCDate();
    const seen = new Set();
    // One search returns at most 1000 commits, so only very busy months are split
    const collect = async (a, b) => {
      const range = `${m}-${String(a).padStart(2, '0')}..${m}-${String(b).padStart(2, '0')}`;
      for (let page = 1; page <= 10; page++) {
        const r = await api(`search/commits?q=author:${USER}+author-date:${range}&per_page=100&page=${page}`);
        if (r.total_count > 1000 && b > a) {
          const mid = (a + b) >> 1;
          await collect(a, mid);
          return collect(mid + 1, b);
        }
        r.items.forEach((c) => seen.add(c.sha));
        if (r.items.length < 100) return;
      }
    };
    await collect(1, last);
    months[m] = Math.max(seen.size, saved.commitsByMonth?.[m] ?? 0);
    console.log(m, months[m]);
    fs.writeFileSync(dataFile, JSON.stringify({ ...saved, commitsByMonth: months }, null, 2) + '\n'); // keep progress
  };
  // Four months at a time; search answers slowly
  await Promise.all([0, 1, 2, 3].map(async () => {
    while (todo.length) await count(todo.shift());
  }));
}

// These totals only ever grow. Without private access GitHub reports fewer, so keep the higher one.
const grow = (key, value) => Math.max(value, saved[key] ?? 0);
const data = {
  contributionsLastYear: user.contributionsCollection.contributionCalendar.totalContributions,
  commits: Object.values(months).reduce((a, b) => a + b, 0),
  pullRequests: grow('pullRequests', user.pullRequests.totalCount),
  merged: grow('merged', user.merged.totalCount),
  issues: grow('issues', user.issues.totalCount),
  stars: user.repositories.nodes.reduce((a, r) => a + r.stargazerCount, 0),
  privateCheckedOn: FULL ? new Date().toISOString().slice(0, 10) : saved.privateCheckedOn,
  commitsByMonth: Object.fromEntries(Object.entries(months).sort()),
};
fs.writeFileSync(dataFile, JSON.stringify(data, null, 2) + '\n');

// ---------------------------------------------------------------- the card
const n = (v) => v.toLocaleString('en-US');
const C = { card: '#86092c', pill: '#5f0620', box: '#f5e1c0', ink: '#2a1512', soft: '#574038' }; // same maroon and cream as the other cards
const tiles = [
  [n(data.commits), 'Commits', 'all time'],
  [n(data.pullRequests), 'Pull requests', `${n(data.merged)} merged`],
  [n(data.issues), 'Issues', 'opened'],
  [n(data.stars), 'Stars', 'earned'],
];
const W = 846, pad = 32, gap = 14, tw = (W - pad * 2 - gap * 3) / 4;
const label = `${n(data.contributionsLastYear)} contributions in the last year. ${tiles.map(([v, l, s]) => `${v} ${l.toLowerCase()} ${s}`).join(', ')}.`;
fs.writeFileSync(svgFile, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} 372" role="img" aria-label="${label}">
  <title>${label}</title>
  <style>text{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;font-weight:800}</style>
  <rect width="${W}" height="372" rx="26" fill="${C.card}"/>
  <text x="${pad - 5}" y="122" font-size="112" fill="#fff" letter-spacing="-3">${n(data.contributionsLastYear)}</text>
  <text x="${pad}" y="168" font-size="28" fill="#fff">Contributions in the last year</text>
  <rect x="${W - pad - 288}" y="32" width="288" height="46" rx="23" fill="${C.pill}"/>
  <text x="${W - pad - 144}" y="62.5" font-size="21" text-anchor="middle" fill="#fff">Public and private work</text>
${tiles.map(([v, l, s], i) => {
  const x = pad + i * (tw + gap);
  return `  <rect x="${x}" y="200" width="${tw}" height="140" rx="16" fill="${C.box}"/>
  <text x="${x + 18}" y="256" font-size="46" fill="${C.ink}" letter-spacing="-1">${v}</text>
  <text x="${x + 18}" y="292" font-size="23" fill="${C.ink}">${l}</text>
  <text x="${x + 18}" y="320" font-size="21" font-weight="600" style="font-weight:600" fill="${C.soft}">${s}</text>`;
}).join('\n')}
</svg>
`);
console.log({ ...data, commitsByMonth: `${Object.keys(months).length} months` });
