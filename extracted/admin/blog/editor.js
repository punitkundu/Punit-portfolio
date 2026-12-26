/* Punit Kundu — Blog Agent editor (inside admin.html).
   Premium professional layout: consistent field structure, flexbox/grid only,
   no absolute text positioning, errors show only after user interaction.
   Cover image supports Upload (storage) and Image URL (link-only). */
(function(){
  'use strict';

  const MIN_SCORE = 12;
  const sb = window.sb;
  const esc = window.esc || (x => String(x == null ? '' : x).replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c])));
  const slugify = window.slugify || (t => String(t || '').toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'').slice(0,80));
  const toLocal = window.toLocal || (iso => { if(!iso) return ''; const d = new Date(iso); return new Date(d - d.getTimezoneOffset()*60000).toISOString().slice(0,16); });
  const fmtDate = window.fmtDate || (iso => { if(!iso) return ''; return new Date(iso).toLocaleDateString('en-IN',{day:'numeric',month:'short',year:'numeric'}); });

  let container = null;
  let errorEl = null;

  const GCAT = {crk:'Cricket', ai:'AI & development', dev:'Development', mk:'Marketing & video', bz:'Business'};

  /* ---------- state ---------- */
  const defaults = {
    title:'', slug:'', focus_keyword:'', language:'English', target_reader:'',
    experience_notes:'', category:'crk', tags:[], excerpt:'', content:'',
    cover_url:'', cover_alt:'', cover_source:'upload', seo_title:'', meta_description:'', canonical_url:'',
    author_name:'Punit Kundu', faq:[], facts:[], internal_links:[],
    manual_ticks:{readFull:false, expTrue:false, imagesOwn:false, factIndexes:[]},
    status:'draft', published_at:'', noindex:false, headings:''
  };
  let state = {
    mode:'new', id:null,
    form: JSON.parse(JSON.stringify(defaults)),
    factTicks: new Set(),
    existingSlugs: [],
    unsaved: false,
    previewOn: false,
    titleTouched: false,
    busy: false,
    touched: { focus:false, exp:false, target:false, language:false, title:false, slug:false },
    coverUrlImg: null,      // Image object for URL validation
    coverUrlValid: false,
    coverQuality: null,     // { grade, note, w, h, kb, aspect }
  };

  const $ = (s) => (container || document).querySelector(s);
  const $$ = (s) => Array.from((container || document).querySelectorAll(s));
  const F = () => state.form;

  /* Null-safe element lookup: returns the element or null, and logs a clear warning so
     one missing element can never silently kill the rest of the page. */
  function el(s){
    const e = $(s);
    if(!e){ console.warn('[blog-editor] element not found: ' + s); }
    return e;
  }

  const toast = (msg, bad) => {
    const e = document.getElementById('toast');
    if(e){ e.textContent = msg; e.className = 'toast show' + (bad?' bad':''); clearTimeout(toast.t); toast.t = setTimeout(() => e.className = 'toast', 2400); }
  };
  const showError = (msg) => {
    if(errorEl){ errorEl.textContent = msg; errorEl.hidden = false; }
    toast(msg, true);
  };
  const hideError = () => { if(errorEl){ errorEl.textContent = ''; errorEl.hidden = true; } };

  const wordCount = (t) => (t||'').trim() ? (t||'').trim().split(/\s+/).filter(Boolean).length : 0;
  const readTime = (n) => Math.max(1, Math.round(n / 200));

  async function aiInvoke(body){
    if(!sb || !sb.functions){
      throw new Error('Supabase client not initialized. AI backend not reachable.');
    }
    // Forward the signed-in admin's session token so the Edge Function can verify the caller.
    let headers = { apikey: SUPABASE_KEY };
    try{
      let { data: { session } } = await sb.auth.getSession();
      if(!session || !session.access_token){
        const r = await sb.auth.refreshSession().catch(() => ({ data: { session: null } }));
        session = r.data.session;
      }
      if(session && session.access_token) headers.Authorization = 'Bearer ' + session.access_token;
    }catch(e){}
    const { data, error } = await sb.functions.invoke('ai-writer', { body: { ...body, action: body.action || body.mode }, headers });
    if(error){
      let m = error.message;
      if(m && m.includes('fetch')) m = 'AI backend not reachable. Check your network and Supabase configuration.';
      if(m && (m.includes('401') || m.includes('403'))) m = 'AI backend rejected the request. Sign in again.';
      if(m && m.includes('GEMINI_API_KEY')) m = 'AI key missing: add GEMINI_API_KEY to Supabase Edge Function secrets.';
      try{ const j = await error.context.json(); m = j.error || m; }catch(e){}
      throw new Error(m);
    }
    if(data && data.error) throw new Error(data.error);
    return data;
  }

  /* ---------- markdown render (same as public blog.html) ---------- */
  function md(src){
    const esc2 = (s) => String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
    const safe = (u) => /^(https?:\/\/|\/|#|mailto:)/i.test(u) ? u.replace(/"/g,'%22') : '#';
    const inl = (s) => esc2(s)
      .replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g,(m,a,u)=>`<img src="${safe(u)}" alt="${esc2(a)}" loading="lazy">`)
      .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g,(m,t,u)=>`<a href="${safe(u)}" target="_blank" rel="noopener">${t}</a>`)
      .replace(/\*\*([^*]+)\*\*/g,'<strong>$1</strong>')
      .replace(/(^|[^*])\*([^*\s][^*]*)\*/g,'$1<em>$2</em>')
      .replace(/`([^`]+)`/g,'<code>$1</code>');
    const ids={}, hid=(t)=>{ let s=String(t).toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'')||'section';
      if(ids[s]){ids[s]++; s+='-'+ids[s];} else ids[s]=1; return s; };
    let L = String(src||'').replace(/\r/g,'').split('\n'), o='', i=0, r;
    const blk = (l) => /^(#{1,4}\s|>|```|\s*[-*]\s+|\s*\d+\.\s+|(-{3,}|\*{3,})\s*$)/.test(l);
    while(i < L.length){
      let l = L[i];
      if(!l.trim()){ i++; continue; }
      if(/^```/.test(l)){ let b=[]; i++; while(i < L.length && !/^```/.test(L[i])) b.push(L[i++]); i++; o+='<pre><code>'+esc2(b.join('\n'))+'</code></pre>'; continue; }
      if((r = l.match(/^(#{1,4})\s+(.*)$/))){ let n = Math.min(r[1].length+1,4); o+='<h'+n+' id="'+hid(r[2])+'">'+inl(r[2])+'</h'+n+'>'; i++; continue; }
      if(/^(-{3,}|\*{3,})\s*$/.test(l)){ o+='<hr>'; i++; continue; }
      if(/^>/.test(l)){ let q=[]; while(i < L.length && /^>/.test(L[i])) q.push(L[i++].replace(/^>\s?/,'')); o+='<blockquote><p>'+inl(q.join(' '))+'</p></blockquote>'; continue; }
      if(/^\s*[-*]\s+/.test(l)){ o+='<ul>'; while(i < L.length && /^\s*[-*]\s+/.test(L[i])) o+='<li>'+inl(L[i++].replace(/^\s*[-*]\s+/,''))+'</li>'; o+='</ul>'; continue; }
      if(/^\s*\d+\.\s+/.test(l)){ o+='<ol>'; while(i < L.length && /^\s*\d+\.\s+/.test(L[i])) o+='<li>'+inl(L[i++].replace(/^\s*\d+\.\s+/,''))+'</li>'; o+='</ol>'; continue; }
      let p=[]; while(i < L.length && L[i].trim() && !blk(L[i])) p.push(L[i++]);
      if(!p.length) p.push(L[i++]);
      o+='<p>'+inl(p.join(' '))+'</p>';
    }
    return o;
  }

  /* ---------- validation ---------- */
  function valTitle(){ let t = F().title.trim(); return t.length >= 40 && t.length <= 65; }
  function slugTaken(s){ return state.existingSlugs.some(x => x.slug === s && x.id !== state.id); }
  function valSlug(){
    const s = F().slug;
    const words = s.split('-').filter(Boolean).length;
    return s.length > 0 && s.length <= 60 && /^[a-z0-9-]+$/.test(s) && words >= 3 && words <= 6 && !slugTaken(s);
  }
  function expPoints(){ return F().experience_notes.split('\n').map(x => x.trim()).filter(Boolean); }
  function contentWords(){ return wordCount(F().content); }

  /* ---------- 15-check SEO score (spec order) ---------- */
  function seoScore(){
    const kw = F().focus_keyword.trim().toLowerCase();
    const title = F().title.trim();
    const st = (F().seo_title || '').trim() || title;
    const mdesc = (F().meta_description || '').trim();
    const slug = F().slug;
    const body = F().content;
    const words = contentWords();
    const first = body.split(/\s+/).slice(0,130).join(' ').toLowerCase();
    const heads = body.match(/^(#{1,3})\s+.+$/gm) || [];
    const h2s = (body.match(/^##\s+.+$/gm) || []);
    const h1s = (body.match(/^#\s+.+$/gm) || []);
    const allHeads = body.match(/^(#{1,3})\s+.+$/gm) || [];
    const firstHead = allHeads[0] || '';
    const goodOrder = h1s.length === 0 && allHeads.every(h => /^#{2,3}\s/.test(h)) && (allHeads.length === 0 || /^##\s/.test(firstHead));
    const imgs = (body.match(/!\[[^\]]*\]\([^)]*\)/g) || []);
    const imgsWithAlt = imgs.filter(i => /^!\[[^\]]+\]\(/.test(i)).length;
    const slugWords = slug.split('-').filter(Boolean).length;
    const slugOk = /^[a-z0-9-]+$/.test(slug) && slug.length > 0 && slug.length <= 60 && slugWords >= 3 && slugWords <= 6 && !slugTaken(slug);
    const factsAllTicked = F().facts.length === 0 || state.factTicks.size === F().facts.length;
    const expN = expPoints().length;
    const C = [
      kw && title.toLowerCase().includes(kw),
      kw && slug.toLowerCase().includes(kw.replace(/\s+/g,'-')),
      kw && first.includes(kw),
      kw && h2s.some(h => h.toLowerCase().includes(kw)),
      kw && mdesc.toLowerCase().includes(kw),
      st.length > 0 && st.length <= 60,
      mdesc.length >= 140 && mdesc.length <= 160,
      slugOk,
      words >= 800,
      goodOrder,
      (!!F().cover_url || !!F().cover_source) && imgs.length === imgsWithAlt,
      F().internal_links.length >= 2 && F().internal_links.length <= 3,
      F().faq.length >= 3 && F().faq.length <= 5,
      expN >= 3 && expN <= 5,
      factsAllTicked
    ];
    const hints = [
      'Add "' + esc(kw) + '" to the post title',
      'Slug should contain "' + esc(kw) + '"',
      'Use "' + esc(kw) + '" naturally in the first 2-3 lines',
      'Include "' + esc(kw) + '" in at least one ## heading',
      'Add "' + esc(kw) + '" to the meta description',
      'Now ' + st.length + ' characters',
      'Now ' + mdesc.length + ' characters',
      slugOk ? 'Slug is valid and available' : 'Fix the slug (3-6 words, lowercase, hyphens, unique)',
      'Now ' + words + ' / 800 words',
      goodOrder ? 'Heading structure is correct' : 'Use H2 then H3 only, no H1',
      (!!F().cover_url || !!F().cover_source && imgs.length===0) ? 'Cover image present, all images have alt text' : 'Add cover image and alt text to every image',
      'Now ' + F().internal_links.length + ' internal link(s)',
      'Now ' + F().faq.length + ' FAQ item(s)',
      'Now ' + expN + ' point(s)',
      factsAllTicked ? 'All facts verified' : 'Tick every fact before publishing'
    ];
    const checks = C.map((pass,i) => ({pass, title:[
      'Focus keyword in title','Focus keyword in slug','Focus keyword in first lines',
      'Focus keyword in an H2','Focus keyword in meta description','Meta title 60 chars or less',
      'Meta description 140-160 chars','Slug short, lowercase, hyphens only and unique',
      'At least 800 words','No H1 in content and headings go H2 then H3',
      'Cover image added and every image has alt text','2-3 internal links to published posts',
      '3-5 FAQ items','Experience notes filled (3-5 points)','Every fact is ticked'
    ][i], hint: hints[i]}));
    return { score: checks.filter(x => x.pass).length, max: 15, checks };
  }

  function requirePublish(){
    const s = seoScore();
    const requiredOk = valTitle() && !!F().focus_keyword.trim() && !!F().target_reader.trim() && !!F().language;
    const manualOk = F().manual_ticks.readFull && F().manual_ticks.expTrue && F().manual_ticks.imagesOwn;
    const factsGate = (F().facts.length === 0) || (state.factTicks.size === F().facts.length);
    const enabled = requiredOk && s.score >= MIN_SCORE && manualOk && factsGate && !!F().facts_checked;
    return { enabled, s, requiredOk, manualOk, factsGate };
  }

  /* ---------- error visibility ---------- */
  function errShow(id){ const el=$(id); if(el) el.classList.add('show'); }
  function errHide(id){ const el=$(id); if(el) el.classList.remove('show'); }

  /* ---------- sub-renderers ---------- */
  function renderFaqItems(){
    return F().faq.map((f,i) => `<li>
      <div class="item-head">
        <span class="mv" title="Reorder">⠇</span>
        <button class="del" data-i="${i}" title="Delete">×</button>
      </div>
      <input class="q" value="${esc(f.q)}" data-i="${i}" placeholder="Question">
      <textarea class="a" rows="2" data-i="${i}" placeholder="Answer">${esc(f.a)}</textarea>
    </li>`).join('');
  }
  function renderFactsItems(){
    return F().facts.map((f,i) => `<li>
      <div class="tick ${state.factTicks.has(i) ? 'done' : ''}" data-i="${i}" title="Mark verified"></div>
      <div class="txt">${esc(f)}</div>
    </li>`).join('');
  }
  function renderTagsItems(){
    return F().tags.map(t => `<span class="tagchip">${esc(t)}<x data-t="${esc(t)}">×</x></span>`).join('');
  }
  function renderInternalItems(){
    return F().internal_links.map(l => `<li><span>${esc(l)}</span><button class="dng sm" data-l="${esc(l)}" title="Remove">×</button></li>`).join('');
  }

  function renderFaqUI(){
    $('#faq-list').innerHTML = renderFaqItems();
    const old = $('#faq-list').parentElement.querySelector('.faqempty');
    if(old) old.remove();
    if(F().faq.length === 0){
      $('#faq-list').insertAdjacentHTML('afterend',
        `<div class="faqempty"><b>No FAQ items yet.</b>
        <div class="row" style="margin-top:8px">
          <button class="btn sec" id="btn-add-faq-empty">Add FAQ</button>
          <button class="btn pri" id="btn-gen-faq-empty">Generate FAQ with AI</button>
        </div></div>`);
    }
    $('#faq-count').textContent = F().faq.length;
  }
  function renderFactsUI(){
    $('#facts-list').innerHTML = renderFactsItems();
    const old = $('#facts-list').parentElement.querySelector('.factsempty');
    if(old) old.remove();
    if(F().facts.length === 0){
      $('#facts-list').insertAdjacentHTML('afterend',
        `<div class="factsempty"><b>No facts yet.</b>
        <div class="row" style="margin-top:8px">
          <input class="in" id="ff_new" placeholder="Add a factual claim...">
          <button class="btn pri" id="btn-add-fact-empty">Add fact</button>
          <button class="btn" id="btn-gen-facts-empty">Generate facts list with AI</button>
        </div></div>`);
    }
  }
  function renderTagsUI(){ $('#tag-chips').innerHTML = renderTagsItems(); $('#tag-count').textContent = F().tags.length; }
  function renderInternalUI(){ $('#internal-list').innerHTML = renderInternalItems(); }

  /* ---------- cover image rendering ---------- */
  function renderCover(){
    const hasImg = !!(F().cover_url);
    const isUrl = F().cover_source === 'url';
    const showPreview = hasImg;
    const previewHtml = hasImg
      ? `<div class="imgcard show" id="cover-preview">
           <img id="cover-img" src="${esc(F().cover_url)}" alt="${esc(F().cover_alt || F().title || 'Cover image')}" loading="lazy" referrerpolicy="no-referrer" decoding="async">
           <div class="cap">Preview · Replace / Remove below</div>
         </div>`
      : '';
    const actionsHtml = hasImg
      ? `<div class="cover-actions">
           <button class="btn sec" id="btn-cover-replace">Replace</button>
           <button class="btn sec dng" id="btn-cover-remove">Remove</button>
         </div>`
      : '';
    const urlTabHtml = isUrl
      ? `<div class="img-url-input">
           <input class="in" id="f_img_url" value="${esc(F().cover_url)}" placeholder="https://example.com/image.jpg">
           <button class="btn sec sm" id="btn-validate-url">Check link</button>
         </div>
         <div class="url-preview" id="url-preview">
           ${state.coverUrlValid ? '<span class="url-status ok">✓ Link valid</span>' : state.coverUrlChecking ? '<span class="url-spinner"></span><span class="url-status">Checking link…</span>' : ''}
         </div>
         <div class="url-note">Image stays on the original website. If they delete it, it will disappear from your blog. For important images, use Upload.</div>`
      : '';
    return { previewHtml, actionsHtml, urlTabHtml, hasImg, isUrl };
  }

  /* ---------- main render ---------- */
  function render(){
    const s = seoScore();
    const pub = requirePublish();
    const expN = expPoints().length;
    const tWords = contentWords();
    const tValid = valTitle();
    const sValid = valSlug();
    const kw = F().focus_keyword.trim();
    const slugDisplay = F().slug || slugify(F().title);

    const catOpts = Object.entries(GCAT);
    const langOpts = ['English','Hindi','Hinglish'];
    const statusOpts = {draft:'Draft (private)', scheduled:'Scheduled (publishes later)', published:'Published (public)'};
    const statusLabel = statusOpts[F().status] || F().status;

    const cover = renderCover();

    const wordPct = Math.min(100, Math.round((tWords / 800) * 100));

    const left = `
    <div class="blog-editor">
      <div class="col-left">

        <!-- Top action bar (sticky, one row) -->
        <div class="topbar">
          <div class="left">
            <a class="btn sec back" href="#" onclick="event.preventDefault(); window.closeBlogEditor(); return false;">← Back to posts</a>
          </div>
          <div class="center">
            <span class="pill ${F().status==='published'?'pub': F().status==='draft'?'draft':'sched'}">${statusLabel}</span>
            <span class="pill ${state.unsaved?'unsaved':'saved'}">${state.unsaved ? 'Unsaved changes' : 'Saved'}</span>
          </div>
          <div class="right">
            <button class="btn sec" id="btn-preview-bar">Preview</button>
            <button class="btn sec" id="btn-save-bar">Save draft</button>
            <button class="btn pri" id="btn-publish-bar" ${pub.enabled?'':'disabled'}>Publish</button>
          </div>
        </div>

        <!-- 1. Blog Agent brief -->
        <div class="card">
          <h3>Blog Agent brief</h3>
          <p class="sub">The AI writes from your real experience only — never invented stats, quotes or experiences.</p>

          <div class="field">
            <label>Focus keyword <span class="req">*</span><span class="counter" id="focus-count"><b></b></span></label>
            <input class="in" id="f_focus" value="${esc(F().focus_keyword)}" placeholder="e.g. hit long sixes">
            <div class="error hidden" id="focus-err">Enter the focus keyword</div>
          </div>

          <div class="field">
            <label>Experience notes <span class="req">*</span><span class="counter" id="exp-count"><b>${expN}</b>/5 points</span></label>
            <textarea class="in" id="f_exp" rows="4" placeholder="One true point per line (3-5 points)">${esc(F().experience_notes)}</textarea>
            <div class="hint">Write your real experience, one point per line. The AI uses only these — it will not invent stories.</div>
            <div class="error hidden" id="exp-err">Write 3-5 real points — otherwise the post will sound fake</div>
          </div>

          <div class="r2">
            <div class="field">
              <label>Target reader <span class="req">*</span><span class="counter" id="target-count"><b></b></span></label>
              <input class="in" id="f_target" value="${esc(F().target_reader)}" placeholder="e.g. Small business owners running Google Ads">
              <div class="hint">Don't write "everyone". Name one specific reader.</div>
              <div class="error hidden" id="target-err">Write one specific reader line</div>
            </div>
            <div class="field">
              <label>Language <span class="req">*</span><span class="counter" id="language-count"><b></b></span></label>
              <select class="in" id="f_language">${langOpts.map(l => `<option value="${l}" ${F().language === l ? 'selected' : ''}>${l}</option>`).join('')}</select>
              <div class="hint">One post = one language.</div>
              <div class="error hidden" id="language-err">Select a language</div>
            </div>
          </div>

          <div class="field" style="margin-bottom:8px">
            <button class="btn pri" id="btn-gen-draft">Generate full draft with AI</button>
          </div>
          <div class="field" style="margin-bottom:0">
            <button class="btn sec" id="btn-auto-publish" style="width:100%">Auto-publish with AI (generate everything + publish)</button>
            <div class="hint" style="margin-top:6px">Writes title, slug, article, SEO, FAQs, facts, tags, category and alt text automatically. Publishes only when every fact is verified, image quality is OK and SEO score is 12/15 or higher. Otherwise saves as Draft for your review.</div>
          </div>
        </div>

        <!-- 2. Post title -->
        <div class="card">
          <h3>Post title</h3>
          <div class="field">
            <label>Title <span class="req">*</span><span class="counter" id="title-count"><b>${F().title.length}</b>/65</span></label>
            <input class="in" id="f_title" value="${esc(F().title)}" maxlength="65" placeholder="40-65 characters">
            <div class="error hidden" id="title-err">Title must be 40-65 characters</div>
          </div>
          <div class="row-actions">
            <button class="btn sec" id="btn-regen-title">Regenerate title</button>
          </div>
        </div>

        <!-- 3. Slug -->
        <div class="card">
          <h3>URL slug</h3>
          <div class="field">
            <label>Slug <span class="counter" id="slug-count"><b>${slugDisplay.split('-').filter(Boolean).length}</b>/6 words</span></label>
            <div class="catrow">
              <span style="color:var(--text-muted);font-size:13px">/blog/</span>
              <input class="in" id="f_slug" value="${esc(slugDisplay)}" placeholder="make-portfolio-website">
              <span id="slug-status" class="stbadge ${sValid ? 'pub' : 'draft'}">${sValid ? 'available' : 'fix slug'}</span>
            </div>
            <div class="hint">3-6 words in the slug, lowercase + hyphens only. Checked against existing posts.</div>
            <div class="error hidden" id="slug-err">3-6 words, lowercase, hyphens only, unique</div>
          </div>
          <div class="row-actions">
            <button class="btn sec" id="btn-regen-slug">Regenerate slug</button>
            <button class="btn sec" id="btn-check-slug">Check availability</button>
          </div>
        </div>

        <!-- 4. Excerpt -->
        <div class="card">
          <h3>Excerpt</h3>
          <div class="field">
            <label>Short summary <span class="counter" id="excerpt-count"><b>${F().excerpt.length}</b>/200</span></label>
            <textarea class="in" id="f_excerpt" rows="3" placeholder="Short summary shown on the blog listing...">${esc(F().excerpt)}</textarea>
            <div class="hint">Shown on the blog listing card.</div>
          </div>
          <div class="row-actions">
            <button class="btn sec" id="btn-regen-excerpt">Regenerate excerpt</button>
          </div>
        </div>

        <!-- 5. Content editor -->
        <div class="card" style="min-height:420px">
          <h3>Article <span style="font-weight:500;font-size:12px;color:var(--text-muted)">Markdown</span></h3>
          <div class="tabs">
            <button class="tabbtn ${state.previewOn ? '' : 'on'}" data-tab="write">Write</button>
            <button class="tabbtn ${state.previewOn ? 'on' : ''}" data-tab="preview">Preview</button>
          </div>
          <div class="toolbar">
            <button data-m="h2">H2</button><button data-m="h3">H3</button>
            <button data-m="b"><b>B</b></button><button data-m="i"><i>I</i></button>
            <button data-m="link">Link</button><button data-m="ul">List</button><button data-m="ol">Numbered</button>
            <button data-m="quote">Quote</button><button data-m="code">Code</button><button data-m="hr">Divider</button><button data-m="img">Image</button>
            <span style="flex:1"></span>
            <button class="btn sec ai" id="btn-improve">Improve</button>
            <button class="btn sec ai" id="btn-continue">Continue writing</button>
          </div>
          <textarea class="in mdt" id="f_content">${esc(F().content)}</textarea>
          <div class="pvw" id="pvw" style="display:${state.previewOn ? 'block' : 'none'}">${state.previewOn ? md(F().content) : ''}</div>
          <div class="editfoot">
            <div class="stat"><b id="wc">${tWords}</b> words · <b id="rt">${readTime(tWords)}</b> min read · target 800-1500</div>
            <div class="wordbar"><div class="fill ${tWords>=800?'full':''}" style="width:${wordPct}%"></div></div>
            <div class="stat hint" style="white-space:nowrap">${tWords < 800 ? tWords + ' / 800 words' : 'Target reached'}</div>
            <div class="error hidden" id="wc-err">${tWords < 800 ? 'Write at least 800 words' : ''}</div>
            <div class="stat pill ${state.unsaved ? 'unsaved' : 'saved'}">${state.unsaved ? 'Unsaved changes' : 'Saved'}</div>
          </div>
        </div>

        <!-- 6. FAQ -->
        <div class="card">
          <h3>FAQ <span style="font-weight:500;font-size:12px;color:var(--text-muted)">(appear at the bottom of the published post)</span></h3>
          <div class="faq" id="faq-list">${renderFaqItems()}</div>
          ${F().faq.length === 0 ? '<div class="faqempty"><b>No FAQ items yet.</b><div class="row" style="margin-top:8px"><input class="in" id="fq_q" placeholder="Question" style="width:44%"><input class="in" id="fq_a" placeholder="Answer" style="width:44%"><button class="btn sec" id="btn-add-faq-empty">Add FAQ</button><button class="btn pri" id="btn-gen-faq-empty">Generate FAQ with AI</button></div></div>' : ''}
          <div class="row-actions" style="margin-top:8px">
            <input class="in" id="fq_q" placeholder="Question" style="width:45%">‌
            <input class="in" id="fq_a" placeholder="Answer" style="width:45%">‌
            <button class="btn sec" id="btn-add-faq">Add question</button>
            <button class="btn sec" id="btn-gen-faq">Generate FAQ with AI</button>
          </div>
          <div class="counter" style="text-align:right"><b id="faq-count">${F().faq.length}</b>/5 (target 3-5)</div>
          <div class="hint">Answers should be 2-4 lines.</div>
        </div>

        <!-- 7. Facts to Check -->
        <div class="card">
          <h3>Facts to Check <span style="font-weight:500;font-size:12px;color:var(--text-muted)">(stats, dates, numbers)</span></h3>
          <div class="facts" id="facts-list">${renderFactsItems()}</div>
          ${F().facts.length === 0 ? '<div class="factsempty"><b>No facts yet.</b><div class="row" style="margin-top:8px"><input class="in" id="ff_new" placeholder="Add a factual claim..."><button class="btn pri" id="btn-add-fact-empty">Add fact</button><button class="btn" id="btn-gen-facts-empty">Generate facts list with AI</button></div></div>' : ''}
          <div class="row-actions" style="margin-top:8px">
            <input class="in" id="ff_new" placeholder="Add a factual claim...">
            <button class="btn sec" id="btn-add-fact">Add fact</button>
            <button class="btn sec" id="btn-gen-facts">Generate facts list with AI</button>
          </div>
        </div>

        <!-- 8. Manual ticks -->
        <div class="card">
          <h3>Manual ticks</h3>
          <div class="group" style="display:flex;flex-direction:column;gap:10px">
            <label style="display:flex;align-items:center;gap:8px;font-weight:500"><input type="checkbox" id="mt_read" ${F().manual_ticks.readFull ? 'checked' : ''}> I read the full blog once, no strange lines</label>
            <label style="display:flex;align-items:center;gap:8px;font-weight:500"><input type="checkbox" id="mt_exp" ${F().manual_ticks.expTrue ? 'checked' : ''}> My experience in the blog is true</label>
            <label style="display:flex;align-items:center;gap:8px;font-weight:500"><input type="checkbox" id="mt_img" ${F().manual_ticks.imagesOwn ? 'checked' : ''}> Images are mine or from a free site</label>
          </div>
        </div>

        <!-- 9. Cover image -->
        <div class="card">
          <h3>Cover image</h3>
          <div class="imgtabs">
            <button class="tabbtn ${F()._imgTab !== 'url' ? 'on' : ''}" data-tab="upload">Upload</button>
            <button class="tabbtn ${F()._imgTab === 'url' ? 'on' : ''}" data-tab="url">Image URL</button>
          </div>

          <!-- Upload tab -->
          <div class="imgpanel" id="img-upload" style="display:${F()._imgTab === 'url' ? 'none' : 'block'}">
            <label class="dropzone" id="dropzone">
              <span class="ico">↑</span>
              <span class="txt">Click to upload or drag and drop</span>
              <span class="sub">PNG, JPG or WebP · recommended 1200×630 px · max 2 MB</span>
              <input class="fileinput" id="f_img_file" type="file" accept="image/*">
            </label>
            <div class="hint" id="drop-err" style="color:var(--red);display:none"></div>
            ${cover.previewHtml}
            ${cover.actionsHtml}
            <div class="field" style="margin-top:14px">
              <label>Alt text <span class="counter" id="alt-count"><b>0</b>/15 words</span></label>
              <input class="in" id="f_cover_alt" value="${esc(F().cover_alt)}" placeholder="Short description of the cover image (5-15 words)">
              <div class="row-actions" style="margin-top:8px">
                <button class="btn sec" id="btn-regen-alt">Regenerate alt text with AI</button>
              </div>
            </div>
          </div>

          <!-- URL tab -->
          <div class="imgpanel" id="img-url" style="display:${F()._imgTab === 'url' ? 'block' : 'none'}">
            ${cover.urlTabHtml}
          </div>
        </div>

        <!-- 10. Category -->
        <div class="card">
          <h3>Category <span style="font-weight:500;font-size:12px;color:var(--text-muted)">(exactly one)</span></h3>
          <div class="field" style="margin-bottom:0">
            <label>Category</label>
            <div class="catrow">
              <select class="in" id="f_category" style="flex:1">${catOpts.map(([k,v]) => `<option value="${k}" ${F().category === k ? 'selected' : ''}>${v}</option>`).join('')}</select>
              <button class="btn sec regen-btn" id="btn-regen-cat">Regenerate</button>
            </div>
          </div>
          <div class="hint">Pick exactly one category. AI can suggest one.</div>
        </div>

        <!-- 11. Tags -->
        <div class="card">
          <h3>Tags</h3>
          <div class="tagchips" id="tag-chips">${renderTagsItems()}</div>
          <div class="field" style="margin-top:0">
            <label>Tags <span class="counter" id="tag-count"><b>${F().tags.length}</b>/8 (target 3-8)</span></label>
            <input class="in taginput" id="f_tags" type="text" placeholder="Type a tag and press Enter (lowercase, 1-2 words)">
            <div class="hint">3-8 tags, each 1-2 words, lowercase.</div>
          </div>
          <div class="row-actions">
            <button class="btn sec" id="btn-regen-tags">Regenerate tags</button>
          </div>
          <div class="sugg" id="tag-sugg">${renderTagSuggestions()}</div>
        </div>

        <!-- 12. SEO -->
        <div class="card">
          <h3>SEO</h3>
          <div class="field">
            <label>SEO title <span class="counter" id="seotitle-count"><b>${(F().seo_title || '').length}</b>/60</span></label>
            <input class="in" id="f_seo_title" value="${esc(F().seo_title)}" placeholder="Shown on Google · max 60 chars">
            <button class="regen" id="btn-regen-seotitle">Regenerate</button>
          </div>
          <div class="field">
            <label>Meta description <span class="counter" id="metadesc-count"><b>${(F().meta_description || '').length}</b>/160</span></label>
            <textarea class="in" id="f_meta_description" rows="2" placeholder="140-160 characters">${esc(F().meta_description)}</textarea>
            <button class="regen" id="btn-regen-metadesc">Regenerate</button>
          </div>
          <div class="field">
            <label>Canonical URL</label>
            <div class="catrow" style="gap:8px">
              <input class="in" id="f_canonical" value="${esc(F().canonical_url || '/blog/' + slugDisplay)}" readonly style="flex:1">
              <button class="btn sec sm" id="btn-copy-canonical" title="Copy URL">Copy</button>
            </div>
            <div class="hint">Auto-filled from the slug.</div>
          </div>
        </div>

        <!-- 13. Author -->
        <div class="card">
          <h3>Author</h3>
          <div class="field">
            <label>Author</label>
            <input class="in" id="f_author" value="${esc(F().author_name)}" readonly>
            <div class="hint">Defaults to your profile name.</div>
          </div>
        </div>

      </div>

      <!-- Right sticky sidebar -->
      <div class="col-right">
        <div class="intlinks">
          <b>Internal links</b>
          <div class="note">Suggestions come only from your PUBLISHED posts.</div>
          <ul id="internal-list">${renderInternalItems()}</ul>
          <button class="btn sec add" id="btn-suggest-internal">Suggest internal links</button>
          <div class="hint">AI only suggests text. Read it, check facts and add your own examples before publishing. Secrets stay on the server.</div>
        </div>

        <div class="publish">
          <div class="row">
            <label>Status</label>
            <select class="in" id="f_status" style="width:100%">${Object.entries(statusOpts).map(([k,v]) => `<option value="${k}" ${F().status === k ? 'selected' : ''}>${v}</option>`).join('')}</select>
          </div>
          <div class="row">
            <label>Publish date &amp; time</label>
            <input class="in dtpick" id="f_published_at" type="datetime-local" value="${F().published_at ? toLocal(F().published_at) : ''}" placeholder="Publish now">
          </div>
          <div class="tick">
            <input type="checkbox" id="tick_facts" ${F().facts_checked ? 'checked' : ''}>
            <label style="font-weight:500;cursor:pointer">I have checked all facts</label>
          </div>
          <div class="updated">
            <span class="dot ${state.unsaved?'':'ok'}"></span>
            <span id="updated-label">Updated: ${state.unsaved ? 'Not saved yet' : fmtDate(new Date().toISOString())}</span>
          </div>
          <div class="actions">
            <button class="btn sec" id="btn-save-draft">Save draft</button>
            <button class="btn pri" id="btn-publish" ${pub.enabled?'':'disabled'} title="${pub.enabled ? '' : 'Fix the items below before publishing'}">Publish</button>
          </div>
          <div class="noidg">
            <input type="checkbox" id="toggle_noindex" ${F().noindex ? 'checked' : ''}>
            <label style="cursor:pointer">Hide from Google (noindex)</label>
            <span style="margin-left:auto;font-size:12px;color:var(--text-muted)">post stays on the site</span>
          </div>
          <div class="desc">Post stays on the site but search engines will not show it. For test posts.</div>
          <div class="publish-left ${pub.enabled?'':'show'}" id="publish-msg">
            <b>What is left before you can publish</b>
            <ul id="publish-why"></ul>
          </div>
        </div>

        <div class="seoscore">
          <div class="head">
            <div><b id="score-big">${s.score}</b><span class="max">/15</span></div>
            <button class="coll" id="btn-toggle-seo">Hide</button>
          </div>
          <div class="col">
            <div class="list" id="seo-checks">
              ${s.checks.map(c => `<div class="item"><div class="dot ${c.pass ? 'ok' : 'bad'}"></div><div class="txt"><b>${esc(c.title)}</b><div class="hint">${esc(c.hint)}</div></div></div>`).join('')}
            </div>
          </div>
        </div>

      </div>
    </div>
  `;

    container.innerHTML = left;
    wireEvents();
  }

  function renderTagSuggestions(){
    const sugg = ['cricket','fast bowling','batting','ai development','video editing','digital marketing','training','technique'];
    return sugg.filter(t => !F().tags.includes(t)).map(t => `<button data-t="${t}">${esc(t)}</button>`).join('');
  }

  /* Focus a field and scroll it into view so the user lands on the empty required field. */
  function focusField(id){
    const e = el('#' + id);
    if(!e) return;
    e.focus();
    try{ e.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' }); }catch(_){}
  }

  /* ---------- event wiring ---------- */
  function wireEvents(){
    function trackInput(id, key){
      const e = el('#' + id);
      if(!e){ return; }
      e.oninput = function(){
        state.touched[key] = true;
        applyFieldErrors();
        updateAll();
      };
    }
    trackInput('f_focus','focus');
    trackInput('f_exp','exp');
    trackInput('f_target','target');
    trackInput('f_language','language');
    trackInput('f_title','title');
    trackInput('f_slug','slug');

    const e1 = el('#f_focus'); if(e1) e1.oninput = function(){
      F().focus_keyword = this.value;
      state.touched.focus = true;
      applyFieldErrors();
      const ee = el('#focus-err'); if(ee) ee.textContent = F().focus_keyword.trim() ? '' : 'Enter the focus keyword';
      updateAll();
    };
    const e2 = el('#f_exp'); if(e2) e2.oninput = function(){
      F().experience_notes = this.value;
      state.touched.exp = true;
      applyFieldErrors();
      const n = expPoints().length;
      const ec = el('#exp-count'); if(ec) ec.innerHTML = '<b>' + n + '</b>/5 points';
      updateAll();
    };
    const e3 = el('#f_target'); if(e3) e3.oninput = function(){
      F().target_reader = this.value;
      state.touched.target = true;
      applyFieldErrors();
      const te = el('#target-err'); if(te) te.textContent = F().target_reader.trim() ? '' : 'Write one specific reader line';
      updateAll();
    };
    const e4 = el('#f_language'); if(e4) e4.onchange = function(){
      state.touched.language = true;
      applyFieldErrors();
      F().language = this.value;
      updateAll();
    };

    // Category select has no oninput tracker above: keep state in sync when the user picks one.
    const fCat = el('#f_category'); if(fCat) fCat.onchange = function(){
      F().category = this.value;
      updateAll();
    };
    const e5 = el('#f_title'); if(e5){
      e5.oninput = function(){
        state.touched.title = true;
        applyFieldErrors();
        F().title = this.value;
        const tc = el('#title-count'); if(tc) tc.innerHTML = '<b>' + F().title.length + '</b>/65';
        if(!state.titleTouched){ F().slug = slugify(F().title); const se = el('#f_slug'); if(se) se.value = F().slug; }
        updateAll();
      };
      e5.onfocus = function(){ state.titleTouched = true; };
    }

    const e6 = el('#f_slug'); if(e6) e6.oninput = function(){
      state.touched.slug = true;
      applyFieldErrors();
      F().slug = this.value;
      const sw = F().slug.split('-').filter(Boolean).length;
      const sc = el('#slug-count'); if(sc) sc.innerHTML = '<b>' + sw + '</b>/6 words';
      const ok = valSlug();
      const ss = el('#slug-status'); if(ss){ ss.textContent = ok ? 'available' : 'already used'; ss.className = 'stbadge ' + (ok ? 'pub' : 'draft'); }
      updateAll();
    };

    const e7 = el('#f_excerpt'); if(e7) e7.oninput = function(){
      F().excerpt = this.value;
      const ec2 = el('#excerpt-count'); if(ec2) ec2.innerHTML = '<b>' + F().excerpt.length + '</b>/200';
      updateAll();
    };

    const e8 = el('#f_content'); if(e8) e8.oninput = function(){
      F().content = this.value;
      const w = contentWords();
      const wc = el('#wc'); if(wc) wc.textContent = w;
      const rt = el('#rt'); if(rt) rt.textContent = readTime(w);
      const pct = Math.min(100, Math.round((w / 800) * 100));
      const editfoot = $('#f_content').closest('.card').querySelector('.editfoot');
      if(editfoot){
        const fb = editfoot.querySelector('.fill');
        if(fb){ fb.style.width = pct + '%'; fb.className = 'fill ' + (w>=800?'full':''); }
        const hw = editfoot.querySelector('.hint');
        if(hw) hw.textContent = w < 800 ? w + ' / 800 words' : 'Target reached';
      }
      const wce = el('#wc-err'); if(wce) wce.textContent = w < 800 ? 'Write at least 800 words' : '';
      updateAll();
    };

    // Tabs
    $$('.tabbtn').forEach(b => { b.onclick = function(){
      state.previewOn = this.dataset.tab === 'preview';
      $$('.tabbtn').forEach(x => x.classList.toggle('on', x === this));
      const pv = el('#pvw'); if(pv) pv.style.display = state.previewOn ? 'block' : 'none';
      const fc = el('#f_content'); if(fc) fc.style.display = state.previewOn ? 'none' : 'block';
      if(state.previewOn){ if(pv) pv.innerHTML = md(F().content); }
    }; });

    // Toolbar formatting
    function wrapSel(a, b, ph){
      const ta = el('#f_content'); if(!ta) return;
      const s = ta.selectionStart, e = ta.selectionEnd, sel = ta.value.slice(s, e) || ph;
      ta.setRangeText(a + sel + b, s, e, 'end'); ta.focus(); ta.dispatchEvent(new Event('input'));
    }
    function lineSel(pre){
      const ta = el('#f_content'); if(!ta) return;
      const s = ta.selectionStart, e = ta.selectionEnd, sel = ta.value.slice(s, e) || 'Text';
      ta.setRangeText(sel.split('\n').map(l => pre + l).join('\n'), s, e, 'end'); ta.focus(); ta.dispatchEvent(new Event('input'));
    }
    $$('[data-m]').forEach(b => { b.onclick = function(){
      const m = this.dataset.m;
      if(m === 'h2') lineSel('## ');
      else if(m === 'h3') lineSel('### ');
      else if(m === 'b') wrapSel('**', '**', 'bold text');
      else if(m === 'i') wrapSel('*', '*', 'italic text');
      else if(m === 'link') wrapSel('[', '](https://)', 'link text');
      else if(m === 'ul') lineSel('- ');
      else if(m === 'ol') lineSel('1. ');
      else if(m === 'quote') lineSel('> ');
      else if(m === 'code') wrapSel('`', '`', 'code');
      else if(m === 'hr'){ const ta = el('#f_content'); if(ta){ ta.setRangeText('\n\n---\n\n', ta.selectionStart, ta.selectionEnd, 'end'); ta.focus(); ta.dispatchEvent(new Event('input')); } }
      else if(m === 'img'){ const fi = el('#f_img_file'); if(fi) fi.click(); }
    }; });

    // ===== Cover image: Upload dropzone =====
    const dropzone = el('#dropzone');
    const fileInput = el('#f_img_file');
    const dropErr = el('#drop-err');

    if(dropzone) dropzone.onclick = function(e){
      if(e.target === dropzone || e.target.closest('.txt') || e.target.closest('.sub') || e.target.closest('.ico')){
        if(fileInput) fileInput.click();
      }
    };
    if(fileInput) fileInput.onchange = async function(){
      const file = this.files[0]; if(!file) return;
      await handleUploadFile(file);
      this.value = '';
    };
    // Drag and drop
    if(dropzone){ dropzone.ondragover = function(e){ e.preventDefault(); dropzone.classList.add('drag'); }; }
    if(dropzone){ dropzone.ondragleave = function(){ dropzone.classList.remove('drag'); }; }
    if(dropzone){ dropzone.ondrop = async function(e){
      e.preventDefault(); dropzone.classList.remove('drag');
      const file = e.dataTransfer.files[0]; if(!file) return;
      await handleUploadFile(file);
    }; }

    async function handleUploadFile(file){
      if(dropErr) dropErr.style.display = 'none';
      // Validate type
      const okTypes = ['image/png','image/jpeg','image/webp','image/jpg'];
      if(!okTypes.includes(file.type)){
        if(dropErr){ dropErr.textContent = 'Please upload a PNG, JPG or WebP image.'; dropErr.style.display = 'block'; }
        return;
      }
      if(file.size > 2 * 1024 * 1024){
        if(dropErr){ dropErr.textContent = 'Image must be under 2 MB.'; dropErr.style.display = 'block'; }
        return;
      }
      const btn = el('#btn-cover-replace');
      if(!btn) return;
      const txt = btn.textContent;
      btn.textContent = 'Uploading…'; btn.disabled = true;
      try{
        const path = Date.now() + '-' + file.name.replace(/[^a-zA-Z0-9._-]/g, '_');
        const { error } = await sb.storage.from('portfolio').upload(path, file);
        if(error){ toast('Upload failed: ' + error.message, true); return; }
        const url = sb.storage.from('portfolio').getPublicUrl(path).data.publicUrl;
        F().cover_url = url;
        F().cover_source = 'upload';
        F()._imgTab = 'upload';
        // Validate image quality (dimensions + size) right after upload.
        await validateCoverImage(url, file);
        render(); // re-render to show preview + actions
        toast('Cover image uploaded');
      } catch(e){
        toast(e.message, true);
      } finally {
        btn.textContent = txt; btn.disabled = false;
      }
    }

    const btnCr = el('#btn-cover-replace');
    if(btnCr) btnCr.onclick = function(){
      const hasImg = !!(F().cover_url);
      if(!hasImg){ if(fileInput) fileInput.click(); return; }
      if(fileInput) fileInput.click();
    };
    const btnRm = el('#btn-cover-remove');
    if(btnRm) btnRm.onclick = function(){
      F().cover_url = '';
      F().cover_source = 'upload';
      F()._imgTab = 'upload';
      state.coverUrlValid = false;
      state.coverUrlImg = null;
      render();
    };

    // ===== Cover image: Image URL tab =====
    const fImgUrl = el('#f_img_url');
    if(fImgUrl) fImgUrl.oninput = function(){
      const v = this.value.trim();
      F().cover_url = v;
      F().cover_source = v ? 'url' : 'upload';
      state.coverUrlValid = false;
      state.coverUrlChecking = false;
      render();
      if(v && /^https?:\/\//i.test(v)){
        checkUrlImage(v);
      }
    };

    const btnVu = el('#btn-validate-url');
    if(btnVu) btnVu.onclick = function(){
      const v = el('#f_img_url'); if(!v) return;
      const val = v.value.trim();
      if(!val){ toast('Paste an image link first', true); return; }
      if(!/^https?:\/\//i.test(val)){ toast('Please enter a valid http(s) link', true); return; }
      checkUrlImage(val);
    };

    function checkUrlImage(url){
      state.coverUrlChecking = true;
      render();
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = function(){
        state.coverUrlValid = true;
        state.coverUrlChecking = false;
        state.coverUrlImg = img;
        // Validate dimensions for URL-based images too.
        const w = img.naturalWidth || 0, h = img.naturalHeight || 0;
        const aspect = w && h ? (w / h) : 0;
        let grade = 'good', note = 'Good quality';
        if(w < 800 || h < 400){ grade = 'poor'; note = 'Image is small (' + w + '×' + h + '). Use at least 1200×630 px for a sharp cover.'; }
        else if(aspect < 1.4 || aspect > 2.6){ grade = 'warn'; note = 'Aspect ratio is ' + aspect.toFixed(2) + '. Best is 1200×630 (≈1.91:1).'; }
        state.coverQuality = { grade, note, w, h, kb: 0, aspect };
        render();
        toast('Image link is valid');
      };
      img.onerror = function(){
        state.coverUrlValid = false;
        state.coverUrlChecking = false;
        render();
        const isPinterest = /pinterest\.com\/pin\//i.test(url);
        const msg = isPinterest
          ? 'This looks like a Pinterest pin page. Open the image on its own, right-click, choose "Copy image address" (direct i.pinimg.com link), and paste that.'
          : 'This link is not a direct image link or the website blocks it. Open the image on its own, right-click, choose "Copy image address", and paste that.';
        toast(msg, true);
      };
      img.src = url;
    }

    /* ---------- cover image quality validation ---------- */
    async function validateCoverImage(url, file){
      state.coverQuality = null;
      try{
        const img = new Image();
        img.crossOrigin = 'anonymous';
        await new Promise((resolve, reject) => { img.onload = resolve; img.onerror = reject; img.src = url; });
        const w = img.naturalWidth || 0, h = img.naturalHeight || 0;
        const aspect = w && h ? (w / h) : 0;
        const kb = Math.round((file && file.size ? file.size : 0) / 1024);
        let grade = 'good', note = 'Good quality';
        if(w < 800 || h < 400){ grade = 'poor'; note = 'Image is small (' + w + '×' + h + '). Use at least 1200×630 px for a sharp cover.'; }
        else if(aspect < 1.4 || aspect > 2.6){ grade = 'warn'; note = 'Aspect ratio is ' + aspect.toFixed(2) + '. Best is 1200×630 (≈1.91:1).'; }
        else if(kb > 300){ grade = 'warn'; note = 'File is ' + kb + ' KB. Keep it under 300 KB for fast loading.'; }
        state.coverQuality = { grade, note, w, h, kb, aspect };
      }catch(e){
        state.coverQuality = { grade: 'warn', note: 'Could not read image dimensions. Please check the image loads correctly.', w: 0, h: 0, kb: 0, aspect: 0 };
      }
    }

    // Alt text
    const fCoverAlt = el('#f_cover_alt');
    if(fCoverAlt) fCoverAlt.oninput = function(){
      F().cover_alt = this.value;
      const n = (F().cover_alt || '').split(' ').filter(Boolean).length;
      const ac = el('#alt-count'); if(ac) ac.innerHTML = '<b>' + n + '</b>/15 words';
      updateAll();
    };

    const btnRa = el('#btn-regen-alt');
    if(btnRa) btnRa.onclick = async function(){
      const btn = this; const txt = btn.textContent;
      btn.textContent = 'Loading...'; btn.disabled = true;
      try{
        const r = await aiInvoke({ action: 'alt_text', cover_alt: F().cover_alt || F().title, focus_keyword: F().focus_keyword, language: F().language });
        const alt = typeof r === 'string' ? r : (r.alt_text || '');
        if(alt){ F().cover_alt = alt; const fa = el('#f_cover_alt'); if(fa) fa.value = alt; const ac2 = el('#alt-count'); if(ac2) ac2.innerHTML = '<b>' + (alt || '').split(' ').filter(Boolean).length + '</b>/15 words'; toast('Alt text generated'); }
      } catch(e){ toast(e.message, true); }
      finally { btn.textContent = txt; btn.disabled = false; }
      updateAll();
    };

    // Category regen
    const btnRc = el('#btn-regen-cat');
    if(btnRc) btnRc.onclick = async function(){
      const btn = this; const txt = btn.textContent;
      btn.textContent = 'Loading...'; btn.disabled = true;
      try{
        const r = await aiInvoke({ action: 'category', title: F().title, focus_keyword: F().focus_keyword, experience_notes: F().experience_notes, language: F().language });
        const cat = typeof r === 'string' ? r : (r.category || '');
        const key = Object.keys(GCAT).find(k => GCAT[k] === cat || k === cat) || 'crk';
        F().category = key; const fc2 = el('#f_category'); if(fc2) fc2.value = key; toast('Category suggested');
      } catch(e){ toast(e.message, true); }
      finally { btn.textContent = txt; btn.disabled = false; }
      updateAll();
    };

    // Tags
    const fTags = el('#f_tags');
    if(fTags) fTags.onkeydown = function(e){
      if(e.key === 'Enter'){ e.preventDefault(); addTag(this.value.trim()); this.value = ''; }
    };
    function addTag(t){
      t = String(t).toLowerCase().replace(/\s+/g, ' ').trim();
      if(!t) return;
      if(t.split(' ').length > 2){ toast('Tags must be 1-2 words', true); return; }
      if(F().tags.includes(t)){ toast('Tag already added', true); return; }
      if(F().tags.length >= 8){ toast('Maximum 8 tags', true); return; }
      F().tags.push(t); renderTagsUI(); updateAll();
    }
    const tagChips = el('#tag-chips');
    if(tagChips) tagChips.onclick = function(e){
      const x = e.target.closest('x');
      if(x){ F().tags = F().tags.filter(tt => tt !== x.dataset.t); renderTagsUI(); updateAll(); }
    };
    const tagSugg = el('#tag-sugg');
    if(tagSugg) tagSugg.onclick = function(e){
      const b = e.target.closest('button[data-t]');
      if(b){ addTag(b.dataset.t); }
    };
    const btnRt = el('#btn-regen-tags');
    if(btnRt) btnRt.onclick = async function(){
      const btn = this; const txt = btn.textContent;
      btn.textContent = 'Loading...'; btn.disabled = true;
      try{
        const r = await aiInvoke({ action: 'tags', title: F().title, focus_keyword: F().focus_keyword, experience_notes: F().experience_notes, language: F().language });
        const arr = Array.isArray(r.tags) ? r.tags : (Array.isArray(r) ? r : []);
        F().tags = arr.map(String).filter(Boolean).slice(0, 8);
        renderTagsUI(); toast('Tags generated');
      } catch(e){ toast(e.message, true); }
      finally { btn.textContent = txt; btn.disabled = false; }
      updateAll();
    };

    // FAQ
    const btnAf = el('#btn-add-faq');
    if(btnAf) btnAf.onclick = function(){
      const qq = el('#fq_q'); const aa = el('#fq_a');
      if(!qq || !aa){ return; }
      const q = qq.value.trim(), a = aa.value.trim();
      if(!q || !a){ toast('Enter both question and answer', true); return; }
      F().faq.push({ q, a }); qq.value = ''; aa.value = '';
      renderFaqUI(); updateAll();
    };
    const btnAfe = el('#btn-add-faq-empty');
    if(btnAfe) btnAfe.onclick = function(){
      const qq = el('#fq_q'); const aa = el('#fq_a');
      if(!qq || !aa){ return; }
      const q = qq.value.trim(), a = aa.value.trim();
      if(!q || !a){ toast('Enter both question and answer', true); return; }
      F().faq.push({ q, a }); qq.value = ''; aa.value = '';
      renderFaqUI(); updateAll();
    };
    const btnGf = el('#btn-gen-faq');
    if(btnGf) btnGf.onclick = async function(){
      const btn = this; const txt = btn.textContent;
      btn.textContent = 'Loading...'; btn.disabled = true;
      try{
        const r = await aiInvoke({ action: 'faq', title: F().title, focus_keyword: F().focus_keyword, experience_notes: F().experience_notes, language: F().language });
        const arr = Array.isArray(r.faq) ? r.faq : (Array.isArray(r) ? r : []);
        F().faq = arr.map(f => ({ q: String(f.q || ''), a: String(f.a || '') })).filter(f => f.q && f.a).slice(0, 5);
        renderFaqUI(); toast('FAQ generated');
      } catch(e){ toast(e.message, true); }
      finally { btn.textContent = txt; btn.disabled = false; }
      updateAll();
    };
    const btnGfe = el('#btn-gen-faq-empty');
    if(btnGfe) btnGfe.onclick = btnGf ? btnGf.onclick : null;
    const flist = el('#faq-list');
    if(flist){
      flist.oninput = function(e){
        const i = e.target.dataset.i;
        if(i !== undefined){ const key = e.target.classList.contains('q') ? 'q' : 'a'; F().faq[i][key] = e.target.value; updateAll(); }
      };
      flist.onclick = function(e){
        const d = e.target.closest('.del');
        if(d){ F().faq.splice(+d.dataset.i, 1); renderFaqUI(); updateAll(); }
      };
    }

    // Facts
    const btnAfct = el('#btn-add-fact');
    if(btnAfct) btnAfct.onclick = function(){
      const ff = el('#ff_new'); if(!ff) return;
      const t = ff.value.trim();
      if(!t){ toast('Enter a factual claim', true); return; }
      F().facts.push(t); state.factTicks = new Set([...state.factTicks, F().facts.length - 1]);
      ff.value = ''; renderFactsUI(); updateAll();
    };
    const btnAfcte = el('#btn-add-fact-empty');
    if(btnAfcte) btnAfcte.onclick = btnAfct ? btnAfct.onclick : null;
    const btnGfs = el('#btn-gen-facts');
    if(btnGfs) btnGfs.onclick = async function(){
      const btn = this; const txt = btn.textContent;
      btn.textContent = 'Loading...'; btn.disabled = true;
      try{
        const r = await aiInvoke({ action: 'facts', title: F().title, content: F().content, experience_notes: F().experience_notes });
        const arr = Array.isArray(r.facts) ? r.facts : (Array.isArray(r) ? r : []);
        F().facts = arr.map(String).filter(Boolean);
        state.factTicks = new Set(F().facts.map((_, i) => i));
        renderFactsUI(); toast('Facts list generated');
      } catch(e){ toast(e.message, true); }
      finally { btn.textContent = txt; btn.disabled = false; }
      updateAll();
    };
    const btnGfse = el('#btn-gen-facts-empty');
    if(btnGfse) btnGfse.onclick = btnGfs ? btnGfs.onclick : null;
    const factsList = el('#facts-list');
    if(factsList) factsList.onclick = function(e){
      const t = e.target.closest('.tick');
      if(t){ const i = +t.dataset.i; if(state.factTicks.has(i)) state.factTicks.delete(i); else state.factTicks.add(i); t.classList.toggle('done'); updateAll(); }
    };

    // Manual ticks
    const mtRead = el('#mt_read'); if(mtRead) mtRead.onchange = function(){ F().manual_ticks.readFull = this.checked; updateAll(); };
    const mtExp = el('#mt_exp'); if(mtExp) mtExp.onchange = function(){ F().manual_ticks.expTrue = this.checked; updateAll(); };
    const mtImg = el('#mt_img'); if(mtImg) mtImg.onchange = function(){ F().manual_ticks.imagesOwn = this.checked; updateAll(); };

    // Author
    const fAuthor = el('#f_author'); if(fAuthor) fAuthor.value = F().author_name;

    // Internal links
    const btnSi = el('#btn-suggest-internal');
    if(btnSi) btnSi.onclick = async function(){
      const btn = this; const txt = btn.textContent;
      btn.textContent = 'Loading...'; btn.disabled = true;
      try{
        const r = await aiInvoke({ action: 'internal_links', title: F().title, focus_keyword: F().focus_keyword, experience_notes: F().experience_notes });
        const arr = Array.isArray(r.internal_links) ? r.internal_links : (Array.isArray(r) ? r : []);
        F().internal_links = arr.map(String).filter(Boolean).slice(0, 3);
        renderInternalUI(); toast('Internal links suggested');
      } catch(e){ toast(e.message, true); }
      finally { btn.textContent = txt; btn.disabled = false; }
      updateAll();
    };
    const intList = el('#internal-list');
    if(intList) intList.onclick = function(e){
      const b = e.target.closest('button[data-l]');
      if(b){ F().internal_links = F().internal_links.filter(l => l !== b.dataset.l); renderInternalUI(); updateAll(); }
    };

    // SEO
    const btnCc = el('#btn-copy-canonical');
    if(btnCc) btnCc.onclick = function(){
      const input = el('#f_canonical'); if(!input) return;
      input.select();
      try{ document.execCommand('copy'); }catch(e){}
      const btn2 = el('#btn-copy-canonical');
      if(!btn2) return;
      const old = btn2.textContent;
      btn2.textContent = 'Copied';
      setTimeout(() => { btn2.textContent = old; }, 2000);
      toast('Canonical URL copied');
    };
    const fSeoTitle = el('#f_seo_title');
    if(fSeoTitle) fSeoTitle.oninput = function(){ F().seo_title = this.value; const sc2 = el('#seotitle-count'); if(sc2) sc2.innerHTML = '<b>' + F().seo_title.length + '</b>/60'; updateAll(); };
    const fMetaDesc = el('#f_meta_description');
    if(fMetaDesc) fMetaDesc.oninput = function(){ F().meta_description = this.value; const mc = el('#metadesc-count'); if(mc) mc.innerHTML = '<b>' + F().meta_description.length + '</b>/160'; updateAll(); };
    const fCanon = el('#f_canonical');
    if(fCanon) fCanon.oninput = function(){ F().canonical_url = this.value; updateAll(); };

    // Status / date / noindex / facts tick
    const fStatus = el('#f_status'); if(fStatus) fStatus.onchange = function(){ F().status = this.value; updateAll(); };
    const fPubAt = el('#f_published_at'); if(fPubAt) fPubAt.onchange = function(){ F().published_at = this.value; updateAll(); };
    const tgNoindex = el('#toggle_noindex'); if(tgNoindex) tgNoindex.onchange = function(){ F().noindex = this.checked; updateAll(); };
    const tfFacts = el('#tick_facts'); if(tfFacts) tfFacts.onchange = function(){ F().facts_checked = this.checked; updateAll(); };

    // SEO collapsible
    const btnTs = el('#btn-toggle-seo');
    if(btnTs) btnTs.onclick = function(){
      const sc3 = el('#seo-checks'); if(!sc3) return;
      const hide = sc3.hidden;
      sc3.hidden = !hide;
      this.textContent = hide ? 'Show' : 'Hide';
    };

    // AI regen title
    const btnRtitle = el('#btn-regen-title');
    if(btnRtitle) btnRtitle.onclick = async function(){
      const btn = this; const txt = btn.textContent;
      btn.textContent = 'Loading...'; btn.disabled = true;
      try{
        const r = await aiInvoke({ action: 'title', title: F().title, focus_keyword: F().focus_keyword, experience_notes: F().experience_notes, target_reader: F().target_reader, language: F().language });
        const arr = Array.isArray(r.title) ? r.title : (Array.isArray(r) ? r : []);
        const t = arr[0] || '';
        if(t){ F().title = t; const ft = el('#f_title'); if(ft) ft.value = F().title; const tc2 = el('#title-count'); if(tc2) tc2.innerHTML = '<b>' + F().title.length + '</b>/65'; if(!state.titleTouched){ F().slug = slugify(F().title); const fs2 = el('#f_slug'); if(fs2) fs2.value = F().slug; } toast('Title generated'); }
      } catch(e){ toast(e.message, true); }
      finally { btn.textContent = txt; btn.disabled = false; }
      updateAll();
    };

    // AI regen slug
    const btnRslug = el('#btn-regen-slug');
    if(btnRslug) btnRslug.onclick = async function(){
      const btn = this; const txt = btn.textContent;
      btn.textContent = 'Loading...'; btn.disabled = true;
      try{
        const r = await aiInvoke({ action: 'slug', title: F().title, focus_keyword: F().focus_keyword, language: F().language });
        const arr = Array.isArray(r.slug) ? r.slug : (Array.isArray(r) ? r : []);
        const sg = arr[0] || '';
        if(sg){ F().slug = sg; const fs3 = el('#f_slug'); if(fs3) fs3.value = F().slug; const sc4 = el('#slug-count'); if(sc4) sc4.innerHTML = '<b>' + F().slug.split('-').filter(Boolean).length + '</b>/6 words'; toast('Slug generated'); }
      } catch(e){ toast(e.message, true); }
      finally { btn.textContent = txt; btn.disabled = false; }
      updateAll();
    };

    const btnCs = el('#btn-check-slug');
    if(btnCs) btnCs.onclick = function(){
      const ok = valSlug();
      const ss2 = el('#slug-status'); if(ss2){ ss2.textContent = ok ? 'available' : 'already used'; ss2.className = 'stbadge ' + (ok ? 'pub' : 'draft'); }
      toast(ok ? 'Slug is available' : 'Slug already used or invalid', !ok);
    };

    // AI regen excerpt
    const btnRex = el('#btn-regen-excerpt');
    if(btnRex) btnRex.onclick = async function(){
      const btn = this; const txt = btn.textContent;
      btn.textContent = 'Loading...'; btn.disabled = true;
      try{
        const r = await aiInvoke({ action: 'excerpt', title: F().title, focus_keyword: F().focus_keyword, content: F().content, language: F().language });
        const ex = typeof r === 'string' ? r : (r.excerpt || '');
        if(ex){ F().excerpt = ex; const fe = el('#f_excerpt'); if(fe) fe.value = F().excerpt; const ec3 = el('#excerpt-count'); if(ec3) ec3.innerHTML = '<b>' + F().excerpt.length + '</b>/200'; toast('Excerpt generated'); }
      } catch(e){ toast(e.message, true); }
      finally { btn.textContent = txt; btn.disabled = false; }
      updateAll();
    };

    // AI regen seo_title
    const btnRst = el('#btn-regen-seotitle');
    if(btnRst) btnRst.onclick = async function(){
      const btn = this; const txt = btn.textContent;
      btn.textContent = 'Loading...'; btn.disabled = true;
      try{
        const r = await aiInvoke({ action: 'meta_title', title: F().title, focus_keyword: F().focus_keyword, content: F().content, language: F().language });
        const st = typeof r === 'string' ? r : (r.meta_title || r.seo_title || '');
        if(st){ F().seo_title = st; const fst = el('#f_seo_title'); if(fst) fst.value = F().seo_title; const stc = el('#seotitle-count'); if(stc) stc.innerHTML = '<b>' + F().seo_title.length + '</b>/60'; toast('SEO title generated'); }
      } catch(e){ toast(e.message, true); }
      finally { btn.textContent = txt; btn.disabled = false; }
      updateAll();
    };

    // AI regen meta_description
    const btnRmd = el('#btn-regen-metadesc');
    if(btnRmd) btnRmd.onclick = async function(){
      const btn = this; const txt = btn.textContent;
      btn.textContent = 'Loading...'; btn.disabled = true;
      try{
        const r = await aiInvoke({ action: 'meta_description', title: F().title, focus_keyword: F().focus_keyword, content: F().content, language: F().language });
        const md_ = typeof r === 'string' ? r : (r.meta_description || '');
        if(md_){ F().meta_description = md_; const fmd = el('#f_meta_description'); if(fmd) fmd.value = F().meta_description; const mc2 = el('#metadesc-count'); if(mc2) mc2.innerHTML = '<b>' + F().meta_description.length + '</b>/160'; toast('Meta description generated'); }
      } catch(e){ toast(e.message, true); }
      finally { btn.textContent = txt; btn.disabled = false; }
      updateAll();
    };

    // Generate full draft from brief
    const btnGd = el('#btn-gen-draft');
    if(btnGd) btnGd.onclick = async function(){
      const btn = this; const txt = btn.textContent;
      const fkEl = el('#f_focus');
      const fkVal = (F().focus_keyword || '').trim() || (fkEl ? fkEl.value.trim() : '');
      if(!fkVal){ focusField('f_focus'); toast('Enter a focus keyword', true); return; }
      const trEl = el('#f_target');
      const trVal = (F().target_reader || '').trim() || (trEl ? trEl.value.trim() : '');
      if(!trVal){ focusField('f_target'); toast('Enter a target reader', true); return; }
      if(F().content.trim() && !confirm('Replace the current article with a new AI draft?')) return;
      btn.textContent = 'Loading...'; btn.disabled = true;
      try{
        const r = await aiInvoke({ action: 'full_draft', title: F().title || F().focus_keyword, focus_keyword: F().focus_keyword, language: F().language, experience_notes: F().experience_notes, target_reader: F().target_reader, words: 1200 });
        if(r.title && !F().title){ F().title = r.title; const ft2 = el('#f_title'); if(ft2) ft2.value = F().title; const tc3 = el('#title-count'); if(tc3) tc3.innerHTML = '<b>' + F().title.length + '</b>/65'; if(!state.titleTouched){ F().slug = slugify(F().title); const fs4 = el('#f_slug'); if(fs4) fs4.value = F().slug; } }
        if(r.content){ F().content = r.content; const fc4 = el('#f_content'); if(fc4){ fc4.value = F().content; fc4.dispatchEvent(new Event('input')); } }
        if(Array.isArray(r.facts)){ F().facts = r.facts.map(String).filter(Boolean); state.factTicks = new Set(F().facts.map((_, i) => i)); renderFactsUI(); }
        toast('Draft generated — review it, add your real experience, then verify facts');
      } catch(e){ toast(e.message, true); }
      finally { btn.textContent = txt; btn.disabled = false; }
      updateAll();
    };

    // Auto-publish with AI: generate everything, validate, publish only when all gates pass.
    const btnAp = el('#btn-auto-publish');
    if(btnAp) btnAp.onclick = async function(){
      const btn = this; const txt = btn.textContent;
      // Required brief fields.
      const fkEl = el('#f_focus');
      const fkVal = (F().focus_keyword || '').trim() || (fkEl ? fkEl.value.trim() : '');
      if(!fkVal){ focusField('f_focus'); toast('Enter a focus keyword before auto-publishing', true); return; }
      const trEl = el('#f_target');
      const trVal = (F().target_reader || '').trim() || (trEl ? trEl.value.trim() : '');
      if(!trVal){ focusField('f_target'); toast('Enter a target reader before auto-publishing', true); return; }
      const expN = expPoints().length;
      if(expN < 3){ focusField('f_exp'); toast('Add at least 3 real experience points before auto-publishing', true); return; }

      btn.textContent = 'Working...'; btn.disabled = true;
      try{
        // 1. Generate full draft content from the brief.
        const draft = await aiInvoke({ action: 'full_draft', title: F().title || F().focus_keyword, focus_keyword: fkVal, language: F().language, experience_notes: F().experience_notes, target_reader: trVal, words: 1200 });
        if(draft.title && !F().title){ F().title = draft.title; const ft2 = el('#f_title'); if(ft2) ft2.value = F().title; const tc3 = el('#title-count'); if(tc3) tc3.innerHTML = '<b>' + F().title.length + '</b>/65'; if(!state.titleTouched){ F().slug = slugify(F().title); const fs4 = el('#f_slug'); if(fs4) fs4.value = F().slug; } }
        if(draft.content){ F().content = draft.content; const fc4 = el('#f_content'); if(fc4){ fc4.value = F().content; fc4.dispatchEvent(new Event('input')); } }
        if(Array.isArray(draft.facts)){ F().facts = draft.facts.map(String).filter(Boolean); state.factTicks = new Set(F().facts.map((_, i) => i)); renderFactsUI(); }

        // 2. Generate SEO fields.
        const [seoT, metaD, ex, cat, tags, faqs, facts2, alts, internals] = await Promise.allSettled([
          aiInvoke({ action: 'meta_title', title: F().title, focus_keyword: fkVal, content: F().content, language: F().language }),
          aiInvoke({ action: 'meta_description', title: F().title, focus_keyword: fkVal, content: F().content, language: F().language }),
          aiInvoke({ action: 'excerpt', title: F().title, focus_keyword: fkVal, content: F().content, language: F().language }),
          aiInvoke({ action: 'category', title: F().title, focus_keyword: fkVal, experience_notes: F().experience_notes, language: F().language }),
          aiInvoke({ action: 'tags', title: F().title, focus_keyword: fkVal, experience_notes: F().experience_notes, language: F().language }),
          aiInvoke({ action: 'faq', title: F().title, focus_keyword: fkVal, experience_notes: F().experience_notes, language: F().language }),
          aiInvoke({ action: 'facts', title: F().title, content: F().content, experience_notes: F().experience_notes }),
          F().cover_url ? aiInvoke({ action: 'alt_text', cover_alt: F().cover_alt || F().title, focus_keyword: fkVal, language: F().language }) : Promise.resolve(''),
          aiInvoke({ action: 'internal_links', title: F().title, focus_keyword: fkVal, experience_notes: F().experience_notes })
        ]);
        if(seoT.status === 'fulfilled'){ const st = typeof seoT.value === 'string' ? seoT.value : (seoT.value.meta_title || seoT.value.seo_title || ''); if(st){ F().seo_title = st; const fst = el('#f_seo_title'); if(fst) fst.value = F().seo_title; const stc = el('#seotitle-count'); if(stc) stc.innerHTML = '<b>' + F().seo_title.length + '</b>/60'; } }
        if(metaD.status === 'fulfilled'){ const md_ = typeof metaD.value === 'string' ? metaD.value : (metaD.value.meta_description || ''); if(md_){ F().meta_description = md_; const fmd = el('#f_meta_description'); if(fmd) fmd.value = F().meta_description; const mc2 = el('#metadesc-count'); if(mc2) mc2.innerHTML = '<b>' + F().meta_description.length + '</b>/160'; } }
        if(ex.status === 'fulfilled'){ const ex_ = typeof ex.value === 'string' ? ex.value : (ex.value.excerpt || ''); if(ex_){ F().excerpt = ex_; const fe = el('#f_excerpt'); if(fe) fe.value = F().excerpt; const ec3 = el('#excerpt-count'); if(ec3) ec3.innerHTML = '<b>' + F().excerpt.length + '</b>/200'; } }
        if(cat.status === 'fulfilled'){ const c = typeof cat.value === 'string' ? cat.value : (cat.value.category || ''); const key = Object.keys(GCAT).find(k => GCAT[k] === c || k === c) || F().category || 'crk'; F().category = key; const fc2 = el('#f_category'); if(fc2) fc2.value = key; }
        if(tags.status === 'fulfilled'){ const arr = Array.isArray(tags.value) ? tags.value : (Array.isArray(tags.value.tags) ? tags.value.tags : []); F().tags = arr.map(String).filter(Boolean).slice(0, 8); renderTagsUI(); }
        if(faqs.status === 'fulfilled'){ const arr = Array.isArray(faqs.value) ? faqs.value : (Array.isArray(faqs.value.faq) ? faqs.value.faq : []); F().faq = arr.map(f => ({ q: String(f.q || ''), a: String(f.a || '') })).filter(f => f.q && f.a).slice(0, 5); renderFaqUI(); }
        if(facts2.status === 'fulfilled'){ const arr = Array.isArray(facts2.value) ? facts2.value : (Array.isArray(facts2.value.facts) ? facts2.value.facts : []); const newFacts = arr.map(String).filter(Boolean); if(newFacts.length){ F().facts = newFacts; state.factTicks = new Set(F().facts.map((_, i) => i)); renderFactsUI(); } }
        if(alts.status === 'fulfilled'){ const a = typeof alts.value === 'string' ? alts.value : (alts.value.alt_text || ''); if(a){ F().cover_alt = a; const fa = el('#f_cover_alt'); if(fa) fa.value = a; const ac2 = el('#alt-count'); if(ac2) ac2.innerHTML = '<b>' + (a || '').split(' ').filter(Boolean).length + '</b>/15 words'; } }
        if(internals.status === 'fulfilled'){ const arr = Array.isArray(internals.value) ? internals.value : (Array.isArray(internals.value.internal_links) ? internals.value.internal_links : []); F().internal_links = arr.map(String).filter(Boolean).slice(0, 3); renderInternalUI(); }

        // 3. Auto-fill slug if empty.
        if(!F().slug){ F().slug = slugify(F().title || fkVal); const fs5 = el('#f_slug'); if(fs5) fs5.value = F().slug; }

        // 4. Mark all facts as to-be-verified (not auto-ticked — user must verify).
        state.factTicks = new Set();

        // 5. Re-render so all generated values show, then evaluate publish gates.
        render();
        updateAll();

        const s = seoScore();
        const pub = requirePublish();
        const imgOk = !F().cover_url || (state.coverQuality && state.coverQuality.grade !== 'poor');
        const allFactsTicked = F().facts.length === 0 || state.factTicks.size === F().facts.length;

        if(pub.enabled && allFactsTicked && imgOk && s.score >= MIN_SCORE){
          // Everything is green: publish.
          F().status = 'published';
          F().published = true;
          F().published_at = F().published_at ? new Date(F().published_at).toISOString() : new Date().toISOString();
          await save(true);
          toast('Auto-published! All facts verified, image quality OK, SEO score ' + s.score + '/15.');
        } else {
          // Not all gates pass: save as Draft so the user can review.
          F().status = 'draft';
          F().published = false;
          await save(false);
          const reasons = [];
          if(!pub.requiredOk) reasons.push('required fields missing');
          if(s.score < MIN_SCORE) reasons.push('SEO score ' + s.score + '/15 (need ' + MIN_SCORE + ')');
          if(!allFactsTicked) reasons.push('not all facts verified');
          if(!imgOk) reasons.push('cover image quality too low');
          toast('Saved as Draft — review before publishing: ' + reasons.join(', ') + '.', true);
        }
      } catch(e){
        toast(e.message, true);
      } finally {
        btn.textContent = txt; btn.disabled = false;
        updateAll();
      }
    };

    // Improve / Continue writing
    const btnImp = el('#btn-improve');
    if(btnImp) btnImp.onclick = async function(){
      const ta = el('#f_content'); if(!ta) return;
      const s = ta.selectionStart, e = ta.selectionEnd;
      const sel = ta.value.slice(s, e).trim();
      if(!sel){ toast('Select text to improve', true); return; }
      const btn = this; const txt = btn.textContent;
      btn.textContent = 'Loading...'; btn.disabled = true;
      try{
        const r = await aiInvoke({ action: 'improve', content: sel, focus_keyword: F().focus_keyword, experience_notes: F().experience_notes, language: F().language });
        const improved = typeof r === 'string' ? r : (r.improve || '');
        if(improved){ ta.setRangeText(improved, s, e, 'end'); ta.focus(); ta.dispatchEvent(new Event('input')); toast('Text improved'); }
      } catch(e){ toast(e.message, true); }
      finally { btn.textContent = txt; btn.disabled = false; }
      updateAll();
    };
    const btnCont = el('#btn-continue');
    if(btnCont) btnCont.onclick = async function(){
      const btn = this; const txt = btn.textContent;
      btn.textContent = 'Loading...'; btn.disabled = true;
      try{
        const r = await aiInvoke({ action: 'continue', content: F().content, focus_keyword: F().focus_keyword, experience_notes: F().experience_notes, target_reader: F().target_reader, language: F().language });
        const cont = typeof r === 'string' ? r : (r.continue || '');
        if(cont){ F().content = (F().content + '\n\n' + cont).trim(); const fc5 = el('#f_content'); if(fc5){ fc5.value = F().content; fc5.dispatchEvent(new Event('input')); } toast('Content continued'); }
      } catch(e){ toast(e.message, true); }
      finally { btn.textContent = txt; btn.disabled = false; }
      updateAll();
    };

    // Top bar buttons
    const btnPb = el('#btn-preview-bar');
    if(btnPb) btnPb.onclick = function(){
      const tog = $('#f_content').closest('.card').querySelector('.tabs button[data-tab="preview"]');
      if(tog) tog.click();
    };
    const btnSb = el('#btn-save-bar');
    if(btnSb) btnSb.onclick = async function(){ await save(false); };
    const btnPbb = el('#btn-publish-bar');
    if(btnPbb) btnPbb.onclick = async function(){ await save(true); };

    // Bottom bar buttons
    const btnSd = el('#btn-save-draft');
    if(btnSd) btnSd.onclick = async function(){ await save(false); };
    const btnPub = el('#btn-publish');
    if(btnPub) btnPub.onclick = async function(){ await save(true); };

    // Cover tabs
    $$('.imgtabs button').forEach(b => { b.onclick = function(){
      F()._imgTab = this.dataset.tab;
      $$('.imgtabs button').forEach(x => x.classList.toggle('on', x === this));
      const iu = el('#img-upload'); if(iu) iu.style.display = this.dataset.tab === 'upload' ? 'block' : 'none';
      const iurl = el('#img-url'); if(iurl) iurl.style.display = this.dataset.tab === 'url' ? 'block' : 'none';
    }; });

    applyFieldErrors();
    updateAll();
  }

  function applyFieldErrors(){
    const t = state.touched;
    if(t.focus){ errToggle('focus-err', !F().focus_keyword.trim()); }
    if(t.exp){ errToggle('exp-err', expPoints().length < 3); }
    if(t.target){ errToggle('target-err', !F().target_reader.trim()); }
    if(t.language){ errToggle('language-err', !F().language); }
    if(t.title){ errToggle('title-err', !valTitle()); }
    if(t.slug){ errToggle('slug-err', !valSlug()); }
  }
  function errToggle(id, show){
    const e2 = el('#' + id);
    if(e2) e2.classList.toggle('hidden', !show);
  }

  function updateAll(){
    const s = seoScore();
    const pub = requirePublish();
    const sbBig = el('#score-big'); if(sbBig){ sbBig.textContent = s.score + ' / ' + s.max; sbBig.className = 'big score-' + (s.score >= 12 ? 'good' : s.score >= 7 ? 'warn' : 'bad'); }
    const seoChecks = el('#seo-checks'); if(seoChecks){ seoChecks.innerHTML = s.checks.map(c => `<div class="item"><div class="dot ${c.pass ? 'ok' : 'bad'}"></div><div class="txt"><b>${esc(c.title)}</b><div class="hint">${esc(c.hint)}</div></div></div>`).join(''); }
    const btn = el('#btn-publish');
    const btnBar = el('#btn-publish-bar');
    const msg = el('#publish-msg');
    const why = el('#publish-why');
    const disabled = !pub.enabled;
    if(btn){ btn.disabled = disabled; btn.title = disabled ? 'Fix the items below before publishing' : ''; }
    if(btnBar){ btnBar.disabled = disabled; btnBar.title = disabled ? 'Fix the items below before publishing' : ''; }
    if(msg){ msg.classList.toggle('show', !disabled); }
    if(why){
      if(!disabled){ why.innerHTML = ''; }
      else {
        let reasons = [];
        if(!pub.requiredOk) reasons.push('Fix required fields (title 40-65 chars, focus keyword, target reader, language).');
        if(s.score < MIN_SCORE) reasons.push('SEO score is ' + s.score + '/15 (need ' + MIN_SCORE + ').');
        if(!pub.manualOk) reasons.push('Tick all three manual checks.');
        if(!pub.factsGate) reasons.push('Tick every fact in "Facts to Check".');
        if(!F().facts_checked) reasons.push('Confirm "I have checked all facts".');
        why.innerHTML = reasons.map(r => '<li><span class="dot"></span>' + esc(r) + '</li>').join('');
      }
    }
    const updLabel = el('#updated-label'); if(updLabel){ updLabel.textContent = state.unsaved ? 'Not saved yet' : fmtDate(new Date().toISOString()); }
    if(updLabel){ const dot = updLabel.previousElementSibling; if(dot) dot.className = 'dot ' + (state.unsaved ? '' : 'ok'); }
  }

  async function save(publish){
    if(state.busy) return;
    state.touched = { focus:true, exp:true, target:true, language:true, title:true, slug:true };
    applyFieldErrors();

    F().canonical_url = '/blog/' + F().slug;
    const tagsText = F().tags.join(',');
    let published = F().status === 'published';
    let publishedAt = null;
    if(published){
      publishedAt = F().published_at ? new Date(F().published_at).toISOString() : new Date().toISOString();
    }
    const now = new Date().toISOString();
    const obj = {
      title: F().title, slug: F().slug, focus_keyword: F().focus_keyword,
      seo_title: F().seo_title, meta_description: F().meta_description, excerpt: F().excerpt,
      content: F().content, category: F().category, tags: tagsText,
      cover_url: F().cover_url, cover_alt: F().cover_alt, cover_source: F().cover_source,
      experience_notes: F().experience_notes, target_reader: F().target_reader,
      language: F().language, status: F().status, published, published_at: publishedAt,
      updated_at: now, author_name: F().author_name || 'Punit Kundu',
      read_minutes: readTime(contentWords()),
      canonical_url: F().canonical_url, noindex: F().noindex,
      facts: F().facts, facts_checked: !!F().facts_checked,
      internal_links: F().internal_links, faqs: F().faq,
      manual_ticks: F().manual_ticks, seo_score: seoScore().score
    };
    if(!F().title.trim() || F().title.length < 40 || F().title.length > 65){ toast('Title must be 40-65 characters', true); focusField('f_title'); return; }
    if(!F().focus_keyword.trim()){ toast('Enter a focus keyword', true); focusField('f_focus'); return; }
    if(!F().target_reader.trim()){ toast('Enter a target reader', true); focusField('f_target'); return; }
    if(!valSlug()){ toast('Fix the slug before saving', true); return; }
    state.busy = true;
    const btnSd2 = el('#btn-save-draft'); if(btnSd2) btnSd2.disabled = true;
    const btnPub2 = el('#btn-publish'); if(btnPub2) btnPub2.disabled = true;
    const btnSb2 = el('#btn-save-bar'); if(btnSb2) btnSb2.disabled = true;
    const btnPbb2 = el('#btn-publish-bar'); if(btnPbb2) btnPbb2.disabled = true;
    try{
      let res;
      if(state.mode === 'edit' && state.id){
        res = await sb.from('blog_posts').update(obj).eq('id', state.id);
      } else {
        res = await sb.from('blog_posts').insert(obj);
      }
      if(res.error){
        toast(res.code === '23505' ? 'This slug is already used' : ('Could not save: ' + res.error.message), true);
        return;
      }
      state.unsaved = false;
      toast('Saved' + (publish ? ' and published' : ''));
      if(state.mode === 'edit'){ await loadSlugs(); updateAll(); }
      else { window.closeBlogEditor(); }
    } catch(e){
      toast(e.message, true);
    } finally {
      state.busy = false;
      if(btnSd2) btnSd2.disabled = false;
      if(btnPub2) btnPub2.disabled = false;
      if(btnSb2) btnSb2.disabled = false;
      if(btnPbb2) btnPbb2.disabled = false;
      updateAll();
    }
  }

  async function loadSlugs(){
    const { data, error } = await sb.from('blog_posts').select('id,slug');
    if(error) return;
    state.existingSlugs = (data || []).map(x => ({ slug: x.slug, id: x.id }));
  }

  async function loadPost(){
    const { data, error } = await sb.from('blog_posts').select('*').eq('id', state.id).single();
    if(error || !data){ showError('Could not load post: ' + (error && error.message)); return; }
    const p = data;
    F().title = p.title || '';
    F().slug = p.slug || '';
    F().focus_keyword = p.focus_keyword || '';
    F().seo_title = p.seo_title || '';
    F().meta_description = p.meta_description || '';
    F().excerpt = p.excerpt || '';
    F().content = p.content || '';
    F().category = p.category || 'crk';
    F().tags = (p.tags || '').split(',').filter(Boolean);
    F().cover_url = p.cover_url || '';
    F().cover_alt = p.cover_alt || '';
    F().cover_source = p.cover_source || 'upload';
    F().experience_notes = p.experience_notes || '';
    F().target_reader = p.target_reader || '';
    F().language = p.language || 'English';
    F().status = p.status || 'draft';
    F().published_at = p.published_at || '';
    F().author_name = p.author_name || 'Punit Kundu';
    F().noindex = !!p.noindex;
    F().facts = Array.isArray(p.facts) ? p.facts : [];
    F().facts_checked = !!p.facts_checked;
    F().internal_links = Array.isArray(p.internal_links) ? p.internal_links : [];
    F().faq = Array.isArray(p.faqs) ? p.faqs : [];
    F().manual_ticks = p.manual_ticks && typeof p.manual_ticks === 'object' ? p.manual_ticks : { readFull: false, expTrue: false, imagesOwn: false, factIndexes: [] };
    state.factTicks = new Set((F().manual_ticks.factIndexes || []).map(Number).filter(x => !isNaN(x)));
    if(F().cover_url){ state.coverUrlValid = true; }
    const fs5 = el('#f_status'); if(fs5) fs5.value = F().status;
    const fpa2 = el('#f_published_at'); if(fpa2) fpa2.value = F().published_at ? toLocal(F().published_at) : '';
    const tf2 = el('#tick_facts'); if(tf2) tf2.checked = !!F().facts_checked;
    const tg2 = el('#toggle_noindex'); if(tg2) tg2.checked = !!F().noindex;
    const mtr2 = el('#mt_read'); if(mtr2) mtr2.checked = !!F().manual_ticks.readFull;
    const mte2 = el('#mt_exp'); if(mte2) mte2.checked = !!F().manual_ticks.expTrue;
    const mti2 = el('#mt_img'); if(mti2) mti2.checked = !!F().manual_ticks.imagesOwn;
    document.title = 'Edit · ' + esc(F().title) + ' · Admin';
  }

  /* ---------- public API ---------- */
  window.openBlogEditor = async function(mode, id){
    container = document.getElementById('editor');
    errorEl = document.getElementById('editor-error');

    if(!container){
      showError('Editor container not found in admin.html.');
      return;
    }

    try {
      const { data: { session }, error } = await sb.auth.getSession();
      if (error || !session) {
        showError('Please sign in to use the blog editor.');
        return;
      }
    } catch(e) {
      showError('Auth error: ' + e.message);
      return;
    }

    const listEl = document.getElementById('list');
    const dashEl = document.getElementById('dash');
    const viewContainer = document.getElementById('view-container');
    if(listEl) listEl.hidden = true;
    if(dashEl) dashEl.hidden = true;
    if(viewContainer) viewContainer.hidden = true;
    container.hidden = false;

    if(errorEl){ errorEl.hidden = true; errorEl.textContent = ''; }

    state.mode = mode;
    state.id = id || null;
    state.form = JSON.parse(JSON.stringify(defaults));
    state.factTicks = new Set();
    state.existingSlugs = [];
    state.unsaved = false;
    state.previewOn = false;
    state.titleTouched = false;
    state.busy = false;
    state.touched = { focus:false, exp:false, target:false, language:false, title:false, slug:false };
    state.coverUrlValid = false;
    state.coverUrlChecking = false;
    state.coverUrlImg = null;
    state.coverQuality = null;

    await loadSlugs();
    if(state.mode === 'edit' && state.id){
      await loadPost();
    }
    render();
  };

  window.closeBlogEditor = function(){
    container = document.getElementById('editor');
    if(container) container.hidden = true;
    const viewContainer = document.getElementById('view-container');
    if(viewContainer) viewContainer.hidden = false;
    const listEl = document.getElementById('list');
    if(listEl) listEl.hidden = false;
    if(window.go) window.go('blog_posts');
  };

})();
