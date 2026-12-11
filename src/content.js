// Injected on demand by the popup. Extracts the readable part of the page
// with Defuddle, converts it to Markdown and sends the result to the popup.
//
// Note: 'defuddle/full' is a pre-bundled build with its own copy of Turndown
// inside, so Turndown escaping cannot be patched via the prototype. Instead we
// post-process the markdown (outside code spans/blocks) to remove the two
// annoying escapes: "4\." in numbered headings and "\_" in words.
import Defuddle, { createMarkdownContent } from 'defuddle/full';

// Project items 4 and 5: undo "N\. " and "\_" escaping everywhere except
// inline code and fenced code blocks (where no escaping ever happens, so any
// backslash there is original content and must be kept).
function fixEscaping(md) {
	return md
		.split(/(```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]*`)/)
		.map((part, i) => i % 2
			? part
			: part.replace(/(\d)\\\. /g, '$1. ').replace(/\\_/g, '_'))
		.join('');
}

// Markdown viewers only recognize a table if it is separated from surrounding
// text by blank lines. Wiki pages (e.g. Yandex Wiki) often produce a table
// glued right after a paragraph line, so insert the blank lines ourselves.
// Fenced code blocks are left untouched ("|" lines there are code).
function fixTableSpacing(md) {
	const lines = md.split('\n');
	const out = [];
	let inFence = false;
	for (const line of lines) {
		if (/^\s*(```|~~~)/.test(line)) {
			inFence = !inFence;
			out.push(line);
			continue;
		}
		if (!inFence && out.length) {
			const prev = out[out.length - 1];
			const isRow = /^\s*\|/.test(line);
			const prevIsRow = /^\s*\|/.test(prev);
			if (isRow !== prevIsRow && prev.trim() !== '' && line.trim() !== '') {
				out.push('');
			}
		}
		out.push(line);
	}
	return out.join('\n');
}

// ---------------------------------------------------------------------------
// Internal anchor links. Wiki pages use transliterated/arbitrary ids as
// heading anchors (#svyazannaya-user-story). Those ids are lost in markdown:
// viewers build anchors from the heading TEXT (github-style slug). While we
// still have the live DOM, resolve each internal link's id to its heading and
// rewrite the anchor to the slug of the heading text.
//
// The heading TEXT is taken from the markdown, not from the DOM: DOM headings
// often contain junk (hidden "copy link" captions that duplicate the text),
// while the markdown headings are already cleaned up by Defuddle/Turndown.

function slugify(text) {
	return text.trim().toLowerCase()
		.replace(/[^\p{L}\p{N}\s_-]/gu, '')
		.replace(/\s+/g, '-');
}

function normSpace(s) {
	return (s || '').replace(/\s+/g, ' ').trim();
}

// Plain text of a markdown heading: drop links/images and md formatting marks.
function stripMdInline(s) {
	return normSpace(
		s.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*_`~\\]/g, '')
	);
}

function mdHeadingTexts(md) {
	const out = [];
	let inFence = false;
	for (const line of md.split('\n')) {
		if (/^\s*(```|~~~)/.test(line)) { inFence = !inFence; continue; }
		if (inFence) continue;
		const m = /^#{1,6}\s+(.+)$/.exec(line);
		if (m) out.push(stripMdInline(m[1]));
	}
	return out;
}

function findHeadingTextInDom(id) {
	const el = document.getElementById(id) ||
		(document.getElementsByName(id) || [])[0];
	if (!el) return null;
	if (/^H[1-6]$/.test(el.tagName)) return el.textContent;
	const up = el.closest && el.closest('h1,h2,h3,h4,h5,h6');
	if (up) return up.textContent;
	const inner = el.querySelector && el.querySelector('h1,h2,h3,h4,h5,h6');
	if (inner) return inner.textContent;
	const next = el.nextElementSibling;
	if (next && /^H[1-6]$/.test(next.tagName)) return next.textContent;
	return null;
}

function fixInternalLinks(md) {
	const headings = mdHeadingTexts(md);
	const normed = headings.map((h) => h.toLowerCase());
	return md.replace(/\]\(#([^)\s]+)\)/g, (m0, id) => {
		let decoded = id;
		try { decoded = decodeURIComponent(id); } catch (e) { /* keep raw */ }
		let domText = findHeadingTextInDom(decoded) || findHeadingTextInDom(id);
		if (!domText) return m0;
		domText = normSpace(domText);
		const key = domText.toLowerCase();
		// Prefer the markdown heading the DOM text STARTS WITH: hidden junk in
		// the DOM heading is appended after the real caption.
		let best = '';
		let bestLen = 0;
		for (let i = 0; i < headings.length; i++) {
			if (normed[i] && key.startsWith(normed[i]) && normed[i].length > bestLen) {
				best = headings[i];
				bestLen = normed[i].length;
			}
		}
		if (!best) {
			// Fallback: de-double "TextText" -> "Text", then use the DOM text.
			const half = domText.length >> 1;
			if (domText.length % 2 === 0 &&
				domText.slice(0, half) === domText.slice(half)) {
				domText = domText.slice(0, half);
			}
			best = domText;
		}
		return '](#' + slugify(best) + ')';
	});
}
// ---------------------------------------------------------------------------


// ---------------------------------------------------------------------------
// Complex tables. Defuddle's createMarkdownContent treats ANY table that
// contains a nested <table> as a layout table and flattens all cells into a
// loose stream (see defuddle markdown.js: hasNestedTables → flatten). Wiki
// pages (Yandex Wiki) put real data tables with nested tables inside cells
// (e.g. a type→code mapping). We extract those multi-column tables as cleaned
// HTML before Turndown, then splice them back — GFM pipe tables can't hold
// lists/nested tables anyway, and HTML tables render in most viewers.

const TABLE_STUB = (i) => `@@MDWCTABLE${i}@@`;

function isDirectTableChild(el, table) {
	let p = el.parentElement;
	while (p && p !== table) {
		if (p.tagName === 'TABLE') return false;
		p = p.parentElement;
	}
	return p === table;
}

function cleanupTableHTML(table, baseUrl) {
	const allowed = new Set([
		'src', 'href', 'alt', 'title', 'style', 'align', 'width', 'height',
		'rowspan', 'colspan', 'bgcolor', 'scope', 'valign', 'headers', 'id'
	]);
	const clone = table.cloneNode(true);
	for (const junk of clone.querySelectorAll('button, script, style, svg')) {
		junk.remove();
	}
	// Absolute image URLs so popup can fetch/rewrite them (wiki often uses /path).
	if (baseUrl) {
		for (const img of clone.querySelectorAll('img[src]')) {
			try {
				img.setAttribute('src', new URL(img.getAttribute('src'), baseUrl).href);
			} catch { /* keep raw */ }
		}
	}
	const clean = (el) => {
		for (const attr of [...el.attributes]) {
			if (!allowed.has(attr.name)) el.removeAttribute(attr.name);
		}
		for (const child of el.children) clean(child);
	};
	clean(clone);
	// outerHTML encodes & as &amp;; decode so markdown viewers see real markup
	return clone.outerHTML
		.replace(/&amp;/g, '&')
		.replace(/&lt;/g, '<')
		.replace(/&gt;/g, '>');
}

function protectComplexTables(html, baseUrl) {
	const doc = new DOMParser().parseFromString(html, 'text/html');
	const stubs = [];
	for (const table of [...doc.querySelectorAll('table')]) {
		if (!table.isConnected) continue;
		const hasNested = [...table.querySelectorAll('table')].some((t) => t !== table);
		if (!hasNested) continue;
		const directCells = [...table.querySelectorAll('td, th')]
			.filter((el) => isDirectTableChild(el, table));
		const directRows = [...table.querySelectorAll('tr')]
			.filter((el) => isDirectTableChild(el, table));
		const cellCounts = directRows.map((tr) =>
			directCells.filter((c) => c.parentNode === tr).length);
		const isSingleColumn = directRows.length > 0 &&
			new Set(cellCounts).size === 1 &&
			cellCounts[0] <= 1;
		// Real layout tables: leave for Defuddle to flatten.
		if (isSingleColumn) continue;
		const id = stubs.length;
		stubs.push(cleanupTableHTML(table, baseUrl));
		const marker = doc.createElement('p');
		marker.textContent = TABLE_STUB(id);
		table.replaceWith(marker);
	}
	return { html: doc.body.innerHTML, stubs };
}

function restoreComplexTables(md, stubs) {
	for (let i = 0; i < stubs.length; i++) {
		const token = TABLE_STUB(i);
		if (!md.includes(token)) continue;
		md = md.split(token).join('\n\n' + stubs[i] + '\n\n');
	}
	return md;
}
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Comment blocks (Yandex Tracker and similar). Defuddle strips <header>
// elements inside comments as clutter, losing the author and the date; and
// relative dates ("2 часа назад") are useless in a saved archive. We parse a
// CLONE of the document where:
// - every <time datetime="..."> gets absolute "dd.mm.yyyy hh:mm" text;
// - every <article> <header> that looks like a comment header (has <time>,
//   no h1/h2) is replaced with a plain paragraph "**Author — date**".

function fmtDate(iso) {
	const d = new Date(iso);
	if (isNaN(d)) return null;
	const p = (n) => String(n).padStart(2, '0');
	return p(d.getDate()) + '.' + p(d.getMonth() + 1) + '.' + d.getFullYear() +
		' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}

// textContent glues adjacent elements together ("призвалНину"); this walker
// joins text nodes with spaces instead.
function textWithSpaces(el) {
	let s = '';
	const walk = (n) => {
		if (n.nodeType === 3) { s += n.textContent + ' '; return; }
		if (n.nodeType === 1) { for (const c of n.childNodes) walk(c); }
	};
	walk(el);
	return normSpace(s);
}

// Defuddle's _deduplicateImages() treats two consecutive <img> with the same
// alt and different src as a lazy-load placeholder/real pair whenever only
// whitespace/markup sits between them, and drops one. Tracker/Wiki screenshots
// are all alt="image.png", one per paragraph — so the second one vanished.
// Images whose parents are unrelated (neither contains the other) are distinct
// content; give them a unique alt marker that clip() strips from the markdown.
// Real lazy-load pairs share a wrapper and are still deduplicated by Defuddle.
const ALT_MARK = (i) => `@@MDWCALT${i}@@`;
const ALT_MARK_RE = /@@MDWCALT\d+@@/g;

function protectDistinctImages(doc) {
	const imgs = [...doc.querySelectorAll('img')]
		.filter((img) => !img.closest('noscript, figure'));
	const alts = imgs.map((img) => (img.getAttribute('alt') || '').trim());
	let n = 0;
	for (let i = 1; i < imgs.length; i++) {
		const a = imgs[i - 1];
		const b = imgs[i];
		if (!alts[i] || alts[i] !== alts[i - 1]) continue;
		if (a.getAttribute('src') === b.getAttribute('src')) continue;
		const pa = a.parentElement;
		const pb = b.parentElement;
		if (!pa || !pb || pa.contains(pb) || pb.contains(pa)) continue;
		b.setAttribute('alt', alts[i] + ALT_MARK(n++));
	}
}

// Attachment feeds (Tracker .ep-files-feed) repeat every inline screenshot as
// a low-res thumbnail inside <a href="full image"> with a "name + date"
// caption. Drop such a link when its target is already shown as an <img>
// outside it. A link wrapping the full image itself (img src == href) stays.
function resourceKey(url, base) {
	try {
		const u = new URL(url, base);
		return u.origin + u.pathname;
	} catch { return null; }
}

function removeRedundantThumbLinks(doc, base) {
	const links = [...doc.querySelectorAll('a[href]')]
		.filter((a) => a.querySelector('img[src]'));
	if (!links.length) return;
	const imgs = [...doc.querySelectorAll('img[src]')]
		.map((img) => ({ img, key: resourceKey(img.getAttribute('src'), base) }))
		.filter((x) => x.key);
	for (const a of links) {
		const key = resourceKey(a.getAttribute('href'), base);
		if (!key) continue;
		const inside = imgs.filter((x) => a.contains(x.img));
		if (inside.some((x) => x.key === key)) continue;
		if (imgs.some((x) => x.key === key && !a.contains(x.img))) a.remove();
	}
}

// Yandex Tracker issue feed: section.issue-activity-section__feed-tab-panel_
// panel_comments > div.comments > article.comment. Defuddle's PARTIAL_SELECTORS
// ('comments', '-comment\b') match those class names and drop the whole thread.
// Scoped to Tracker on purpose: blog comment sections should still go.
// The new-comment editor lives in the same section and used to vanish with it,
// so it is removed explicitly before "comment" is renamed out of the classes.
// The feed header ("Активность" + tabs) and the buttons under the description
// ("Связь с задачей" link) start leaking once the thread is kept; one
// "Комментарии" heading replaces them.
function keepTrackerComments(doc) {
	const feeds = [...doc.querySelectorAll('[class*="activity-section__feed-tab-panel"]')]
		.filter((el) => el.querySelector('article.comment'));
	if (!feeds.length) return;
	for (const junk of doc.querySelectorAll(
		'.ep-activity-section__feed-header, .entity-description-action-buttons'
	)) {
		junk.remove();
	}
	for (const feed of feeds) {
		for (const junk of feed.querySelectorAll(
			'.comment-editor, .comments-fast-transition-buttons, .comment__overlay, ' +
			'.comment-view__actions-rail'
		)) {
			junk.remove();
		}
		for (const el of [feed, ...feed.querySelectorAll('[class]')]) {
			const cls = el.getAttribute('class') || '';
			if (/comment/i.test(cls)) el.setAttribute('class', cls.replace(/comment/gi, 'mdwc-note'));
		}
		const h = doc.createElement('h2');
		h.textContent = 'Комментарии';
		feed.prepend(h);
	}
}

// Jira Cloud issue view. Every inline-editable field (description included)
// is rendered inside <form role="presentation">, and Defuddle's EXACT_SELECTORS
// drop 'form' wholesale: the description vanished while the right-hand panel
// (Details, More fields, Automation), the Agents block and the Activity tabs
// leaked in. Only the left column is kept; its forms are unwrapped and its
// UI chrome removed. Linked/child work items become "KEY summary — Status",
// the attachments table (sort/download buttons as columns) a plain list.
// Comment bodies were dropped by Defuddle as well, so the Activity feed is
// rebuilt from scratch: "## Комментарии" + "author time" + body per comment.
function jiraComments(doc, feed) {
	const section = doc.createElement('section');
	for (const item of feed.querySelectorAll('[data-testid^="comment-base-item-"]')) {
		const header = item.querySelector('[data-testid$="-header"]');
		const body = item.querySelector('[data-testid$="-body"]');
		// h3 for top-level comments, h4 for replies in a thread.
		const author = header && header.querySelector('h1, h2, h3, h4, h5, h6');
		const time = item.querySelector('[data-testid="issue-timestamp.relative-time"]');
		const p = doc.createElement('p');
		const strong = doc.createElement('strong');
		const i = doc.createElement('i');
		i.textContent = normSpace(author ? author.textContent : '');
		strong.append(i);
		if (time) strong.append(' ' + normSpace(time.textContent));
		p.append(strong);
		section.append(doc.createElement('hr'), p);
		if (!body) continue;
		for (const el of [body, ...body.querySelectorAll('[data-testid]')]) {
			el.removeAttribute('data-testid');
		}
		section.append(body);
	}
	if (!section.childNodes.length) return null;
	const h = doc.createElement('h2');
	h.textContent = 'Комментарии';
	section.prepend(h);
	return section;
}

// A heading with no text/image before the next heading of the same or higher
// level is UI residue ("Confluence content" promo, empty "Subtasks").
// Walked bottom-up so that emptied subsections do not count as content.
function dropEmptySections(doc, root) {
	const headings = [...root.querySelectorAll('h1, h2, h3, h4, h5, h6')].reverse();
	for (const h of headings) {
		const level = +h.tagName[1];
		const walker = doc.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
		walker.currentNode = h;
		let empty = true;
		for (let n = walker.nextNode(); n; n = walker.nextNode()) {
			if (h.contains(n)) continue;
			if (n.nodeType === Node.TEXT_NODE) {
				if (n.nodeValue.trim()) { empty = false; break; }
			} else if (/^H[1-6]$/.test(n.tagName)) {
				empty = +n.tagName[1] <= level;
				break;
			} else if (n.matches('img, video, iframe')) {
				empty = false;
				break;
			}
		}
		if (empty) h.remove();
	}
}

function keepJiraIssue(doc) {
	const column = doc.querySelector(
		'[data-testid="issue.views.issue-details.issue-layout.left-most-column"]'
	);
	if (!column) return;
	for (const card of column.querySelectorAll('[data-testid="issue-line-card.card-container"]')) {
		const key = card.querySelector('[data-testid$="issue-line-card-view.key"]');
		const summary = card.querySelector('[data-testid$="issue-line-card-view.summary"]');
		const status = card.querySelector('[data-testid="issue-line-card.ui.status.status-field-container"]');
		const li = doc.createElement('li');
		if (key) {
			const a = doc.createElement('a');
			a.href = key.getAttribute('href') || '';
			a.textContent = normSpace(key.textContent);
			li.append(a, ' ');
		}
		li.append(normSpace(summary ? summary.textContent : ''));
		const st = normSpace(status ? status.textContent : '');
		if (st) li.append(' — ' + st);
		(card.closest('[role="listitem"]') || card).replaceWith(li);
	}
	// Rich text: @mentions sit inside a profile-card <button>, inline files are
	// icon cards with the name in data-file-name.
	for (const b of column.querySelectorAll('button[data-testid="user-profile-card-trigger-wrapper"]')) {
		b.replaceWith(...b.childNodes);
	}
	// Smart-link favicons go before jiraComments() strips data-testid from
	// comment bodies, otherwise they survive there as ![](favicon.ico).
	for (const icon of column.querySelectorAll('[data-testid="inline-card-icon-and-title-image"]')) {
		icon.remove();
	}
	for (const m of column.querySelectorAll('[data-node-type="mediaInline"]')) {
		const code = doc.createElement('code');
		code.textContent = m.getAttribute('data-file-name') || normSpace(m.textContent);
		m.replaceWith(code);
	}
	const feed = column.querySelector('[data-testid="issue-activity-feed.feed-display-with-intersection-observer"]');
	if (feed) {
		const comments = jiraComments(doc, feed);
		if (comments) feed.replaceWith(comments);
		else feed.remove();
	}
	for (const table of column.querySelectorAll('[data-testid$="attachment.list-view.container"] table')) {
		const ul = doc.createElement('ul');
		for (const tr of table.querySelectorAll('tbody tr')) {
			const td = [...tr.querySelectorAll('td')];
			const name = tr.querySelector('[data-testid$="name-with-preview.visually-hidden"]') || td[0];
			const li = doc.createElement('li');
			li.textContent = [name, td[1], td[2]]
				.map((el) => normSpace(el ? el.textContent : ''))
				.filter(Boolean)
				.join(' — ');
			ul.append(li);
		}
		table.replaceWith(ul);
	}
	for (const junk of column.querySelectorAll(
		'[data-testid="issue-view-sticky-header-container.sticky-header"], ' +
		'[data-testid$="foundation-content.foundation-content-wrapper"], ' +
		'[data-testid="issue-view-base.content.add-work-items.child-items-prompt.container"], ' +
		'[data-testid^="ai-agent-sessions."], ' +
		'[data-testid$="attachment.heading.badge"], ' +
		'button'
	)) {
		junk.remove();
	}
	for (const h of column.querySelectorAll('[role="heading"]')) {
		const real = doc.createElement('h' + (h.getAttribute('aria-level') || '2'));
		real.textContent = normSpace(h.textContent);
		h.replaceWith(real);
	}
	for (const form of column.querySelectorAll('form')) form.replaceWith(...form.childNodes);
	dropEmptySections(doc, column);
	// Smart links carry the unicode form of a punycode href as title.
	for (const a of column.querySelectorAll('a[data-testid="link-with-safety"][title]')) {
		a.removeAttribute('title');
	}
	doc.body.replaceChildren(column);
}

// <video>/<audio> survive Defuddle as raw HTML (Turndown keep rule), but the
// source is often not in the src attribute: <source> children, lazy data-src,
// or set by a player script (only visible as currentSrc on the LIVE element —
// cloneNode keeps document order, so live and cloned lists align by index).
// The popup and the save window only look at an absolute http(s) src on the
// tag itself; blob:/MediaSource streams cannot be saved and are left alone.
function normalizeMedia(doc, base) {
	const live = [...document.querySelectorAll('video, audio')];
	const cloned = [...doc.querySelectorAll('video, audio')];
	cloned.forEach((el, i) => {
		const source = el.querySelector('source[src]');
		const candidates = [
			el.getAttribute('src'),
			el.getAttribute('data-src'),
			source && source.getAttribute('src'),
			live[i] && live[i].currentSrc
		];
		for (const c of candidates) {
			if (!c) continue;
			let abs;
			try { abs = new URL(c, base).href; } catch { continue; }
			if (!/^https?:/i.test(abs)) continue;
			el.setAttribute('src', abs);
			el.removeAttribute('data-src');
			for (const s of el.querySelectorAll('source')) s.remove();
			el.setAttribute('controls', '');
			break;
		}
	});
}

function prepareDoc() {
	const doc = document.cloneNode(true);
	const base = document.URL;
	normalizeMedia(doc, base);
	for (const t of doc.querySelectorAll('time[datetime]')) {
		const s = fmtDate(t.getAttribute('datetime'));
		if (s) t.textContent = s;
	}
	// Prefer full-size source when CMS provides it (Pikabu data-large-image).
	for (const img of doc.querySelectorAll('img[data-large-image]')) {
		const large = img.getAttribute('data-large-image');
		if (large) img.setAttribute('src', large);
	}
	// Absolute image URLs (Tracker/Wiki often use /ajax/... or /path/.files/...).
	// Otherwise markdown keeps relatives and popup skips them (only http(s)).
	for (const img of doc.querySelectorAll('img[src]')) {
		try {
			img.setAttribute('src', new URL(img.getAttribute('src'), base).href);
		} catch { /* keep raw */ }
	}
	removeRedundantThumbLinks(doc, base);
	// Caption lives next to the image (Pikabu .story-block__title, <figcaption>).
	// Alt often duplicates it — sometimes with raw HTML dumped into the attribute,
	// which becomes `![...<a href>...](img)` plus a ghost paragraph from that HTML.
	// Use the caption's plain text as alt (keeps ![text](img)); the caption
	// paragraph itself stays so links inside it survive.
	for (const block of doc.querySelectorAll('.story-block, figure')) {
		const caption = block.querySelector('.story-block__title, figcaption');
		const capText = caption ? normSpace(caption.textContent) : '';
		if (!capText) continue;
		for (const img of block.querySelectorAll('img')) {
			img.setAttribute('alt', capText);
		}
	}
	// Any leftover alt that still embeds markup → plain text only.
	for (const img of doc.querySelectorAll('img[alt]')) {
		const alt = img.getAttribute('alt') || '';
		if (!/[<>]/.test(alt)) continue;
		const tmp = doc.createElement('div');
		tmp.innerHTML = alt;
		img.setAttribute('alt', normSpace(tmp.textContent || ''));
	}
	protectDistinctImages(doc);
	// title="https://same-as-href" is noise (Pikabu/LOR) → drop it.
	for (const a of doc.querySelectorAll('a[href][title]')) {
		const href = a.getAttribute('href') || '';
		const title = a.getAttribute('title') || '';
		if (href && title && href === title) a.removeAttribute('title');
	}
	// Yandex Wiki (YFM) code blocks: line numbers and copy/wrap chrome must not
	// end up inside the fenced markdown. Keep only .yfm-line text.
	for (const n of doc.querySelectorAll('.yfm-line-number')) n.remove();
	for (const junk of doc.querySelectorAll(
		'.yfm-code-floating, .g-md-viewer-code-block-floating-container'
	)) {
		junk.remove();
	}
	// Defuddle EXACT_SELECTORS removes a[href^="#"][class*="anchor"] entirely.
	// Yandex Wiki puts the ONLY cell label in a.wiki-anchor — unwrap those so the
	// text survives. Do NOT touch heading clipboard anchors (yfm-clipboard-anchor):
	// Defuddle must still strip them, otherwise headings become
	// "Title:#Title" (visually-hidden + # button + visible text).
	// Unresolved inline comments wrap the commented text in a span
	// (Yandex Wiki: span.inline-comment[data-comment-id], Confluence:
	// span.inline-comment-marker). Defuddle's PARTIAL_SELECTORS '-comment\b'
	// treats them as clutter and drops the wrapped text ("Код HTTP 22" instead
	// of 422). Unwrap them so only the marker goes, not the text.
	// A bare data-comment-id is not specific to inline markers: Jira puts it on
	// the whole comment container (span[data-testid^=comment-base-item-] with
	// divs inside), and unwrapping that one made keepJiraIssue() find no
	// comments and drop the feed. Inline markers hold phrasing content only.
	for (const el of doc.querySelectorAll(
		'span.inline-comment, span.inline-comment-marker, ' +
		'span[data-comment-id], mark[data-comment-id]'
	)) {
		if (!el.matches('.inline-comment, .inline-comment-marker') &&
			el.querySelector('div, p, ul, ol, table, section, article, blockquote, pre, h1, h2, h3, h4, h5, h6')) continue;
		el.replaceWith(...el.childNodes);
	}
	keepTrackerComments(doc);
	keepJiraIssue(doc);
	for (const a of doc.querySelectorAll('a.wiki-anchor')) {
		const span = doc.createElement('span');
		const id = a.getAttribute('name') ||
			(a.getAttribute('href') || '').replace(/^#/, '');
		if (id) span.id = id;
		while (a.firstChild) span.appendChild(a.firstChild);
		a.replaceWith(span);
	}
	for (const header of doc.querySelectorAll('article header')) {
		if (!header.querySelector('time')) continue;
		if (header.querySelector('h1, h2')) continue; // a real article header
		const h = header.cloneNode(true);
		for (const junk of h.querySelectorAll('button, svg')) junk.remove();
		const timeEl = h.querySelector('time');
		const timeText = timeEl ? normSpace(timeEl.textContent) : '';
		if (timeEl) timeEl.remove();
		const author = textWithSpaces(h);
		if (!author && !timeText) continue;
		const p = doc.createElement('p');
		const strong = doc.createElement('strong');
		const i = doc.createElement('i');
		i.textContent = author;
		if (timeText) strong.textContent = ' ' + timeText;
		strong.prepend(i);
		const hr = doc.createElement('hr');
		p.appendChild(hr);
		p.appendChild(strong);
		header.replaceWith(p);
	}
	return doc;
}
// ---------------------------------------------------------------------------

function normalizeTitle(s) {
	return normSpace(s);
}

function metaContent(selector) {
	const el = document.querySelector(selector);
	return el ? normSpace(el.getAttribute('content')) : '';
}

// Defuddle's cleanTitle() guesses the site name by separators when the page
// declares none, and with "|", "/" or "·" it may cut a LEADING segment:
// Tracker "PAK-900: Авторизация | Ошибки входа @ Трекер" became
// "Ошибки входа @ Трекер". A cut-off suffix is usually the site name
// ("… | Яндекс Вики") and is fine; a cut-off prefix is kept unless it is the
// declared site name — losing title text is worse than keeping a site name.
function resolveTitle(defuddleTitle) {
	const t = normalizeTitle(defuddleTitle);
	const raws = [
		metaContent('meta[property="og:title"]'),
		metaContent('meta[name="twitter:title"]'),
		normalizeTitle(document.title)
	].filter(Boolean);
	if (!t) return raws[0] || '';
	const raw = raws.find((r) => r !== t && r.includes(t));
	if (!raw || raw.startsWith(t)) return t;
	const idx = raw.indexOf(t);
	const removed = raw.slice(0, idx).replace(/[\s|/·\-–—:]+$/, '').toLowerCase();
	const site = (metaContent('meta[property="og:site_name"]') ||
		metaContent('meta[name="application-name"]')).toLowerCase();
	if (site && removed === site) return t;
	return raw.slice(0, idx + t.length);
}

(function clip() {
	try {
		const result = new Defuddle(prepareDoc(), { url: document.URL }).parse();
		const extracted = protectComplexTables(result.content || '', document.URL);
		let markdown = createMarkdownContent(extracted.html, document.URL).trim();
		markdown = restoreComplexTables(markdown, extracted.stubs);
		markdown = markdown.replace(ALT_MARK_RE, '');
		markdown = fixEscaping(markdown);
		markdown = fixTableSpacing(markdown);
		markdown = fixInternalLinks(markdown);
		const title = resolveTitle(result.title) || 'Untitled';

		// Project item 6: the page title always becomes the H1 of the document.
		const firstLine = markdown.split('\n', 1)[0] || '';
		const firstIsSameH1 =
			firstLine.startsWith('# ') &&
			normalizeTitle(firstLine.slice(2)).toLowerCase() === title.toLowerCase();
		if (!firstIsSameH1) {
			markdown = '# ' + title + '\n\n' + markdown;
		}
		// Project item 1: no frontmatter / properties block - we never add one.

		chrome.runtime.sendMessage({
			type: 'clip-result',
			data: { title, markdown, url: document.URL }
		});
	} catch (err) {
		chrome.runtime.sendMessage({
			type: 'clip-error',
			error: String(err && err.message ? err.message : err)
		});
	}
})();
