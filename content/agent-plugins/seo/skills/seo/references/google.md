# Where to look: Google data sources

Use this when the user asks about trends, performance, rankings or "why did X
happen". Read only. Never change a setting, submit a sitemap, request indexing,
edit a property or create a goal unless the user asks for that exact change.

**Check OM tools first** (`search_tools`). If an OM tool covers the source, use it.
Otherwise read the page in the user's signed-in Chrome with Claude in Chrome. If
that is missing, use OM's own browser (`om_browser_*`); the user signs in once there
(`om-playbook` explains this). Sign-in, 2-step codes and CAPTCHAs are the user's:
hand off, never ask for passwords. Say which source and date range every number came
from. If you cannot reach a source, say so; never guess its numbers.

## Which source for which question

| Question | Look at, in this order |
|---|---|
| Why did traffic drop? | Search Console Performance (compare periods), Search Status Dashboard (update dates), GA4 organic landing pages |
| What do people search to find us? | Search Console Performance, Queries |
| Which pages earn clicks, and which are slipping? | Search Console Performance, Pages (compare) |
| Is this page indexed, and if not, why? | Search Console URL Inspection, then Pages report |
| Is the site fast for real visitors? | PageSpeed Insights field data, Search Console Core Web Vitals |
| Is this topic growing or seasonal? | Google Trends |
| How big is the demand for a keyword? | Keyword Planner (Trends only shows relative interest) |
| Did organic visitors do something valuable? | GA4 Traffic acquisition and Landing page |
| Is our local listing working? | OM `read_performance` (Business Profile) |
| Will this markup qualify for rich results? | Rich Results Test, then Schema validator |

## Google Search Console
Free, needs the user's Google login and a verified site. Open
`https://search.google.com/search-console`, pick the property top left. Domain
properties (`sc-domain:`) cover all subdomains and http/https; URL-prefix ones do not.
No OM tool yet: read in Chrome.
- **Performance** (left menu, Performance > Search results). Set Date > Compare >
  "Last 28 days" vs "Previous period" (or same period last year for seasonal
  businesses). Turn on all four tiles: Clicks, Impressions, CTR, Position. Then open
  tabs Queries, Pages, Countries, Devices. Filter by page or query with "+ New".
  Read: impressions down = lost visibility; impressions flat but clicks down = worse
  snippet or a new SERP feature; position down on few queries = those queries moved.
- **Pitfalls**: data lags 2 to 3 days; the newest days are partial. Position is an
  average and mixes countries and devices, so filter before judging. Anonymised
  queries are missing from the table but are in the totals. Brand queries (the
  company name) hide non-brand trends: filter them out with Query > "Does not contain".
- **Indexing > Pages** (Google calls it the Page indexing report): counts of indexed vs not indexed and the reasons. Click a
  reason to see example URLs (a sample, up to 1,000). For one URL's status use URL Inspection. "Excluded by noindex" or "Alternate page with proper
  canonical" is often intended; check before calling it a problem.
- **Experience > Core Web Vitals / Page experience**: groups of URLs rated Good /
  Needs improvement / Poor for mobile and desktop, from real visitors. Small sites
  may show "not enough data": report that, not a pass or fail.
- **Links** (bottom left): Top linked pages, top linking sites, top anchor text.
  Use to see who links in; it is a sample, not a full backlink list.
- **URL Inspection** (search bar at the top): paste one URL. Read "Indexed or not",
  last crawl date, the canonical Google chose, mobile usability and detected
  structured data. Do not click "Request indexing" without being asked.
- **Sitemaps** (Indexing > Sitemaps): read submitted sitemap, last read date,
  discovered URL count and status. Do not submit or remove sitemaps unasked.

## Google Trends
`https://trends.google.com/trends/explore`. No login. No OM tool: read in Chrome.
- Search a term, set Region, Time range (past 12 months, or 5 years for seasonality)
  and Category. Add terms to compare (up to 5 groups). The Explore page is being
  redesigned with a Gemini side panel, so labels may differ; the same controls exist.
- Read the line shape (rising, flat, yearly peaks), "Interest by subregion", and
  "Related queries" with Top and Rising. "Breakout" means growth above 5000%.
- **Pitfalls**: numbers are relative, 0 to 100 against the peak in that view, not
  search volumes. Different term sets give different scales. Region and time range
  change the answer, so state them. Very low interest shows as zero or no data.
  Trends is sampled; repeat a view a few times if it looks odd.

## PageSpeed Insights
`https://pagespeed.web.dev/`. Paste one URL, press Analyze, switch Mobile / Desktop.
No login. Read in Chrome (or use any OM tool that returns the same data).
- **Discover what real people experience** is field data (CrUX, last 28 days).
  Real-user data for the last 28 days (75th percentile). This is what counts for Core Web Vitals: LCP, INP, CLS. If the page has too little data, PSI falls back to the
  whole-site (origin) view; say which one you read.
- **Diagnose performance issues** is lab data from one simulated test. Use it to
  find causes (large images, slow scripts), not to judge pass or fail.
- **Pitfalls**: no field data for low-traffic pages; say so. Lab scores swing
  between runs, so run it twice. Test the important pages, not just the homepage.

## Google Analytics 4 (GA4)
`https://analytics.google.com/`. Needs login and access to the right property
(check the property name top left). No OM tool yet: read in Chrome.
- **Reports > Acquisition > Traffic acquisition**: set the date range with compare.
  Row "Organic Search" in Session default channel group is Google and other search
  engines together. Read Sessions, Engaged sessions, Key events (conversions).
- **Reports > Engagement > Landing page** (or Pages and screens): add a filter (or the secondary dimension "Session source / medium")
  for Organic Search; the report is session-based to see which
  landing pages organic visitors enter on.
- **Search Console linked reports**: under Reports > Search Console, if linked,
  shows queries and Google organic pages inside GA4. If it is missing, tell the user
  it is not linked and what that costs; do not link it yourself.
- **Pitfalls**: GA4 and Search Console disagree (clicks vs sessions, consent banners
  hide visitors, bots, time zones). Compare trends, not exact totals. Recent days
  can still change. Key events only exist if someone set them up.

## Google Business Profile
Use OM's `read_performance` first (see the `google-business-profile` skill):
calls, website clicks, direction requests, impressions, by calendar dates. Compare
equal periods. Only if the tool is unavailable, read Performance at
`https://business.google.com` in Chrome. Call clicks are not completed calls.

## Google Keyword Planner
Part of Google Ads; needs a Google Ads account with account setup and billing
 details completed (Google requires it even for basic keyword ideas). In Ads: click the Tools icon > Planning > Keyword Planner > "Discover new keywords", enter seed words or a website, set
location and language. Read Avg. monthly searches, Competition, three-month and
year-over-year change, and the bid range. OM's `google-ads` tools do not return
planner volumes; read it in Chrome. Pitfalls: volumes are ranges unless the account
has spend; "competition" means advertiser competition, not SEO difficulty. Never
create a campaign from the planner unasked.

## Rich Results Test and Schema validator
- `https://search.google.com/test/rich-results`: enter a URL or paste code. Read the
  detected items, errors (block eligibility) and warnings (optional fields). It
  shows Google rich-result types only. It tests the live or pasted code, not what
  is indexed (Search Console shows that).
- `https://validator.schema.org/`: checks any schema.org syntax, including types
  Google does not use. A pass here does not mean Google shows a rich result.

## Google Search Status Dashboard
`https://status.search.google.com/`. Lists ranking and spam updates, and crawling,
indexing or serving incidents, with start and end dates (history kept 5 years; the
"Summary" and "History" views are linked on the page). Open it when performance
changed: compare the dates to the drop. An overlap is a clue to mention, not proof;
check which pages and queries moved. Updates can roll out over several weeks.
