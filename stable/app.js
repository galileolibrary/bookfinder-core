// app.js — the shared page for every school's Book Finder.
// Renders the whole page into <div id="app"></div> from the school's settings
// (window.BOOKFINDER_CONFIG, defined in that school's config.js), then loads the
// catalog and wires up searching. Matching logic lives in search-engine.js.
(function(){
  const DEFAULT_CHIPS = [
    ["something scary with a teenage protagonist", "scary + teen lead"],
    ["a funny quick read", "funny & quick"],
    ["fantasy with an epic adventure", "fantasy adventure"],
    ["a sad emotional book that will make me cry", "emotional / sad"],
    ["a true story or memoir", "nonfiction / true story"],
    ["a mysterious thriller with plot twists", "mystery & twists"],
    ["a sweet romance", "romance"],
    ["a dystopian sci-fi world", "sci-fi / dystopian"],
    ["a graphic novel", "graphic novel"],
    ["a classic novel", "classic"],
    ["historical fiction set during a war", "historical / war"],
    ["a book with queer main characters", "LGBTQ+ characters"],
    ["a biography about someone inspiring", "biography"],
    ["a story about revenge and justice", "revenge / justice"],
    ["an award-winning book", "award-winning"]
  ];
  const CFG = Object.assign({
    title: 'Find a Book',
    eyebrow: "Library Catalog · Find Your Next Read",
    headingHtml: 'What are you<br>in the mood for?',
    sub: "Describe it however you'd say it out loud — genre, vibe, a character type, even \"something like Percy Jackson.\" We'll only recommend books that are on the shelf right now.",
    footer: "Recommendations are generated locally in your browser from the library's current catalog export — no data is sent anywhere.",
    logo: null, logoAlt: '',
    showUnavailableTab: true,
    catalogUrl: 'catalog.json',
    mediaUrl: 'media_overrides.json',
    availabilityUrl: null,
    chips: DEFAULT_CHIPS
  }, window.BOOKFINDER_CONFIG || {});

  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const chipsHtml = CFG.chips.map(c =>
    '        <button type="button" class="chip" data-fill="' + esc(c[0]) + '">' + esc(c[1]) + '</button>').join('\n');
  const logoHtml = CFG.logo
    ? '<img src="' + esc(CFG.logo) + '" alt="' + esc(CFG.logoAlt) + '" style="position:fixed;top:16px;left:16px;width:70px;height:auto;z-index:100;">'
    : '';

  document.getElementById('app').innerHTML = logoHtml + `
<div class="wrap">

  <header>
    <p class="eyebrow">${esc(CFG.eyebrow)}</p>
    <h1>${CFG.headingHtml}</h1>
    <p class="sub">${esc(CFG.sub)}</p>
  </header>

  <div class="search-card">
    <label class="field-label" for="query">Tell us what you're looking for</label>
    <textarea id="query" placeholder="e.g. something scary with a teenage protagonist, or a fantasy series with magic"></textarea>
    <div class="row">
      <div class="chips">
${chipsHtml}
      </div>
      <button id="go">Get recommendations</button>
    </div>
    <div style="height:16px;"></div>
    <div class="confidence-slider-row">
      <label for="mediaDropdown" class="field-label" style="margin-bottom:4px;font-weight:bold;">
        Or pick a TV show or movie you like
      </label>
      <select id="mediaDropdown" style="width:100%;padding:8px;">
        <option value="">— loading shows/movies... —</option>
      </select>
    </div>
    <div class="confidence-slider-row">
      <label for="confidenceSlider" class="field-label" style="margin-bottom:4px;font-weight:bold;">
        What's your reading confidence? Slide to match your level | <span id="confidenceLabel" style="font-weight:normal;">Optional — move the slider</span>
      </label>
      <div style="display:flex;align-items:center;gap:10px;">
        <input type="range" id="confidenceSlider" min="1" max="10" value="5" style="flex:1;" data-touched="false">
        <button type="button" id="confidenceReset" style="display:none;font-size:0.85em;padding:4px 10px;">Clear</button>
      </div>
    </div>
    <div class="datastatus">
      <span class="dot" id="statusDot"></span>
      <span id="statusText">Loading catalog…</span>
      <button id="reloadBtn" type="button">Load updated catalog file</button>
      <input type="file" id="fileInput" accept="application/json">
    </div>
  </div>

  <div id="results"></div>

  <footer>${esc(CFG.footer)}</footer>
</div>
`;

// Note: SYN, expandQuery, scoreBook, and the rest of the actual matching
  // logic now live in search-engine.js (loaded above as window.BookFinder),
  // shared with the automated test suite in search_tests.js. This file only
  // handles the page itself: loading data, rendering, and wiring up clicks.

  // ---------- Catalog loading ----------
  let CATALOG = null;
  let MEDIA_OVERRIDES = {};

  function setStatus(text, ok){
    document.getElementById('statusText').textContent = text;
    const dot = document.getElementById('statusDot');
    dot.classList.toggle('bad', !ok);
  }

  function loadMediaOverrides(){
    // Best-effort, non-blocking — if this fails to load (or the file
    // doesn't exist yet), the tool still works fine, just without
    // movie/TV-based recommendations.
    fetch(CFG.mediaUrl, {cache:'no-store'})
      .then(r=>{ if(!r.ok) throw new Error('not found'); return r.json(); })
      .then(data=>{ MEDIA_OVERRIDES = data || {}; populateMediaDropdown(); })
      .catch(()=>{ MEDIA_OVERRIDES = {}; });
  }

  function populateMediaDropdown(){
    const select = document.getElementById('mediaDropdown');
    if(!select) return;
    // Guaranteed match, no word-matching ambiguity: every option here
    // comes directly from the curated list, so it can never hit the
    // false-positive/missed-phrase issues real text search has had
    // (missed trigger phrases, common-word titles like "You"/"It"
    // needing a signal word, article mismatches, etc.) — picking from
    // this list sidesteps all of that entirely for this specific path.
    const displayNames = new Set();
    for(const key in MEDIA_OVERRIDES){
      if(key === '_comment') continue;
      const display = MEDIA_OVERRIDES[key].display;
      if(display) displayNames.add(display);
    }
    const sorted = [...displayNames].sort((a,b)=>a.localeCompare(b));
    select.innerHTML = '<option value="">— pick a show or movie you like —</option>' +
      sorted.map(name => `<option value="${escapeHTML(name)}">${escapeHTML(name)}</option>`).join('');
  }

  function summarize(data, availNote){
    const n = CATALOG.length;
    const avail = CATALOG.filter(b=>b.available).length;
    const when = availNote || (data && data.generated_at ? " · updated " + data.generated_at : "");
    setStatus(n + " books loaded · " + avail + " currently available" + when, true);
  }

  // The shelf list can live in its own small file (availability.json) so it
  // can be refreshed without rebuilding the whole catalog. If the file is
  // missing, unreadable, or fails the engine's safety checks, the page quietly
  // keeps the availability that is already inside catalog.json.
  function loadAvailability(data){
    if(!CFG.availabilityUrl || !CATALOG.some(b=>Array.isArray(b.barcodes))) return Promise.resolve(null);
    return fetch(CFG.availabilityUrl, {cache:'no-store'})
      .then(r=>{ if(!r.ok) throw new Error('not found'); return r.json(); })
      .then(av=>{
        const res = BookFinder.applyAvailability(CATALOG, av);
        return res.applied ? " · shelf list updated " + (av.generated_at || "") : null;
      })
      .catch(()=>null);
  }

  function loadFromFetch(){
    fetch(CFG.catalogUrl, {cache:'no-store'})
      .then(r=>{ if(!r.ok) throw new Error('not found'); return r.json(); })
      .then(data=>{
        CATALOG = data.books || data;
        return loadAvailability(data).then(note=>summarize(data, note));
      })
      .catch(()=>{
        setStatus("Couldn't auto-load the catalog (this happens when the file is opened directly instead of hosted). Use 'Load updated catalog file' below.", false);
      });
  }

  document.getElementById('reloadBtn').addEventListener('click', ()=>{
    document.getElementById('fileInput').click();
  });
  document.getElementById('fileInput').addEventListener('change', (e)=>{
    const file = e.target.files[0];
    if(!file) return;
    const reader = new FileReader();
    reader.onload = (ev)=>{
      try{
        const data = JSON.parse(ev.target.result);
        CATALOG = data.books || data;
        summarize(data, null);
      }catch(err){
        setStatus("That file didn't look like a valid catalog.json export.", false);
      }
    };
    reader.readAsText(file);
  });

  loadFromFetch();
  loadMediaOverrides();

  // ---------- Chips ----------
  document.querySelectorAll('.chip').forEach(btn=>{
    btn.addEventListener('click', ()=>{
      document.getElementById('query').value = btn.dataset.fill;
      runSearch();
    });
  });

  document.getElementById('query').addEventListener('keydown', (e)=>{
    if(e.key === 'Enter' && !e.shiftKey){ e.preventDefault(); runSearch(); }
  });
  document.getElementById('go').addEventListener('click', runSearch);

  // ---------- Reading confidence slider ----------
  // Deliberately friendly, non-clinical framing (no raw Lexile numbers
  // shown to the student) — same principle as the original text-based
  // confidence phrase, just as a more discoverable UI control.
  const confidenceSlider = document.getElementById('confidenceSlider');
  const confidenceLabel = document.getElementById('confidenceLabel');
  const confidenceReset = document.getElementById('confidenceReset');

  function updateConfidenceFill(){
    // Chrome/Safari have no native "filled" progress portion the way
    // Firefox does — this fakes it with a computed gradient so the
    // brass fill is visible and noticeable in every browser, not just
    // Firefox.
    const min = Number(confidenceSlider.min), max = Number(confidenceSlider.max);
    const pct = ((confidenceSlider.value - min) / (max - min)) * 100;
    confidenceSlider.style.background =
      `linear-gradient(90deg, var(--brass) 0%, var(--brass-bright) ${pct}%, var(--lamp-green) ${pct}%)`;
  }
  updateConfidenceFill();

  confidenceSlider.addEventListener('input', ()=>{
    confidenceSlider.dataset.touched = 'true';
    confidenceLabel.textContent = `Reading confidence: ${confidenceSlider.value}/10`;
    confidenceReset.style.display = 'inline-block';
    updateConfidenceFill();
  });
  confidenceReset.addEventListener('click', ()=>{
    confidenceSlider.dataset.touched = 'false';
    confidenceSlider.value = 5;
    confidenceLabel.textContent = 'Optional — move the slider';
    confidenceReset.style.display = 'none';
    updateConfidenceFill();
  });

  // ---------- Media (TV/movie) dropdown ----------
  document.getElementById('mediaDropdown').addEventListener('change', (e)=>{
    const chosen = e.target.value;
    if(!chosen) return;
    // "the show" is included deliberately, not just for readability —
    // a few titles (You, It, Wednesday) require a real signal word
    // like "show"/"series"/"movie" to match at all, since they're also
    // ordinary English words. Including it here guarantees every title
    // in the list works reliably, not just the unambiguous ones.
    document.getElementById('query').value = `something like the show ${chosen}`;
    runSearch();
  });

  function cardHTML(book, found){
    const out = !book.available || (book.copies_available||0) <= 0;
    const stampLabel = out ? "Unavailable" : "On the shelf";
    const callnum = (book.isbn ? "ISBN " + book.isbn : "") + (book.page_count ? " · " + book.page_count + " pages" : "") + (book.ar_level ? " · AR " + book.ar_level : "");
    const awardLine = (book.awards && book.awards.length) ? `<div class="award">🏆 ${escapeHTML(book.awards[0])}</div>` : '';
    const findIt = [book.section, book.call_number].filter(Boolean).join(' · ');
    const seriesNote = book.series_name ? `<div class="findit">📚 Book ${book.series_number} of "${escapeHTML(book.series_name)}"</div>` : '';
    return `
      <div class="card">
        <span class="stamp ${out?'out':''}">${stampLabel}</span>
        <span class="callnum">${callnum}</span>
        <h3>${escapeHTML(book.title)}</h3>
        <div class="author">${escapeHTML(book.author||'')}</div>
        <p class="why">${escapeHTML(BookFinder.whyLine(book, found))}</p>
        ${awardLine}
        ${seriesNote}
        ${(findIt && !out) ? `<div class="findit">📍 Find it: ${escapeHTML(findIt)}</div>` : ''}
        <div class="tags">
          ${(book.genres||[]).slice(0,2).map(t=>`<span class="tag">${escapeHTML(t)}</span>`).join('')}
          ${(book.moods||[]).slice(0,2).map(t=>`<span class="tag">${escapeHTML(t)}</span>`).join('')}
        </div>
      </div>
    `;
  }

  function escapeHTML(s){
    return String(s||'').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  }

  // Per-school switch: set to false to hide the "Unavailable right now" tab
  // (some libraries prefer students only see books they can borrow today).
  const SHOW_UNAVAILABLE_TAB = CFG.showUnavailableTab !== false;

  const PAGE_SIZE = 15;
  let lastScored = [];
  let lastUnavailable = [];
  let activeTab = 'shelf';
  let lastFound = null;
  let lastRefBook = null;
  let lastRefMedia = null;
  let lastPageFilter = null;
  let lastConfidenceFilter = null;
  let lastOutOfStockMatches = 0;
  let shownCount = PAGE_SIZE;

  // "Something like X" searches rank almost every book, so a raw count would be
  // misleadingly huge; cap what we display.
  function fmtCount(n){ return n > 99 ? '99+' : String(n); }

  function renderResults(){
    const resultsEl = document.getElementById('results');
    const tabsOn = SHOW_UNAVAILABLE_TAB && lastUnavailable.length > 0;
    if(!tabsOn) activeTab = 'shelf';
    const list = activeTab === 'unavailable' ? lastUnavailable : lastScored;
    const visible = list.slice(0, shownCount);

    let html = '<p class="results-heading">Recommended for you</p>';
    if(lastRefBook){
      html = `<p class="results-heading">Similar to "${escapeHTML(lastRefBook.title)}"</p>`;
    }
    if(lastRefMedia){
      html = `<p class="results-heading">Because you like "${escapeHTML(lastRefMedia.display)}"</p>`;
    }
    if(lastPageFilter){
      html += `<p class="checked-out-note" style="margin-top:-8px;margin-bottom:16px;">Filtering to books between ${lastPageFilter.min}\u2013${lastPageFilter.max === Infinity ? '∞' : lastPageFilter.max} pages — books missing page-count data are left out rather than guessed at.</p>`;
    }
    if(lastConfidenceFilter){
      html += `<p class="checked-out-note" style="margin-top:-8px;margin-bottom:16px;">Finding books that match how you're feeling as a reader right now 📚</p>`;
    }
    if(tabsOn){
      html += '<div class="result-tabs" role="tablist">' +
        `<button type="button" role="tab" class="result-tab" data-tab="shelf" aria-selected="${activeTab==='shelf'}">On the shelf (${fmtCount(lastScored.length)})</button>` +
        `<button type="button" role="tab" class="result-tab" data-tab="unavailable" aria-selected="${activeTab==='unavailable'}">Unavailable right now (${fmtCount(lastUnavailable.length)})</button>` +
        '</div>';
      if(activeTab === 'unavailable'){
        html += '<p class="unavailable-note">These match your search too, but no copy is on the shelf right now.</p>';
      }
    }
    if(visible.length === 0){
      html += (tabsOn && activeTab === 'shelf')
        ? '<p class="noresults">Nothing matching is on the shelf right now — check the “Unavailable right now” tab above, or try fewer or broader words.</p>'
        : '<p class="noresults">No available books matched that closely. Try fewer or broader words — e.g. just "scary" or "funny."</p>';
    } else {
      html += '<div class="cards">' + visible.map(x=>cardHTML(x.book, lastFound)).join('') + '</div>';
    }
    if(shownCount < list.length){
      const remaining = list.length - shownCount;
      html += `<div style="text-align:center;margin-top:20px;"><button type="button" id="showMoreBtn" class="chip" style="padding:10px 22px;cursor:pointer;">Show ${Math.min(PAGE_SIZE, remaining)} more (${remaining} left)</button></div>`;
    }
    if(!tabsOn && lastOutOfStockMatches > 0){
      html += `<p class="checked-out-note">${lastOutOfStockMatches} more close match${lastOutOfStockMatches>1?'es are':' is'} currently checked out, so we left ${lastOutOfStockMatches>1?'them':'it'} off this list.</p>`;
    }

    resultsEl.innerHTML = html;

    resultsEl.querySelectorAll('.result-tab').forEach(btn => {
      btn.addEventListener('click', () => {
        activeTab = btn.dataset.tab;
        shownCount = PAGE_SIZE;
        renderResults();
      });
    });

    const moreBtn = document.getElementById('showMoreBtn');
    if(moreBtn){
      moreBtn.addEventListener('click', () => {
        shownCount += PAGE_SIZE;
        renderResults();
      });
    }
  }

  function runSearch(){
    const rawQuery = document.getElementById('query').value.trim();
    const resultsEl = document.getElementById('results');
    if(!CATALOG){
      resultsEl.innerHTML = '<p class="empty">Catalog isn\'t loaded yet — use "Load updated catalog file" above.</p>';
      return;
    }
    const slider = document.getElementById('confidenceSlider');
    const sliderTouched = slider && slider.dataset.touched === 'true';
    // Reuses the exact same, already-tested "my reading confidence is
    // N/10" text recognition already built into search-engine.js —
    // the slider just constructs that phrase automatically instead of
    // requiring the student to type it themselves.
    const confidencePhrase = sliderTouched ? ` my reading confidence is ${slider.value}/10` : '';
    const effectiveQuery = (rawQuery + confidencePhrase).trim();

    if(!effectiveQuery){
      resultsEl.innerHTML = '<p class="empty">Type what you\'re in the mood for, or tap a suggestion above.</p>';
      return;
    }

    const result = BookFinder.search(effectiveQuery, CATALOG, MEDIA_OVERRIDES);

    lastScored = result.scored;
    lastUnavailable = result.unavailableScored || [];
    activeTab = 'shelf';
    lastFound = result.found;
    lastRefBook = result.refBook;
    lastRefMedia = result.refMedia;
    lastPageFilter = result.pageFilter;
    lastConfidenceFilter = result.confidenceFilter;
    lastOutOfStockMatches = result.outOfStockMatches;
    shownCount = PAGE_SIZE;

    renderResults();
  }

})();
