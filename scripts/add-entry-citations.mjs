import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import yaml from "js-yaml";

const CONTENT_DIR = path.join(process.cwd(), "content");
const TARGET_SECTIONS = new Set([
	"canopy",
	"compass",
	"crosscurrents",
	"ecozoic",
	"featured",
	"ijr",
	"jcreor",
	"jcrt",
	"podcast",
]);
const EXCLUDED_ENTRY_BASENAMES = new Set(["abstract", "index", "toc"]);
const USER_AGENT = "outcome.doctrineofdiscovery.org FAIR citation metadata updater";
const args = new Set(process.argv.slice(2));
const dryRun = args.has("--dry-run") || args.has("--check");

async function walk(dir) {
	const out = [];
	const entries = await readdir(dir, { withFileTypes: true });
	for (const entry of entries) {
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) {
			out.push(...await walk(full));
		} else if (entry.isFile() && entry.name.endsWith(".md")) {
			out.push(full);
		}
	}
	return out;
}

function parseFrontMatter(contents, file) {
	if (!contents.startsWith("---\n")) {
		return null;
	}
	const end = contents.indexOf("\n---", 4);
	if (end === -1) {
		throw new Error(`Could not find closing front matter marker in ${file}`);
	}
	return {
		data: yaml.load(contents.slice(4, end)) || {},
		body: contents.slice(end + 4).replace(/^\r?\n/, ""),
	};
}

function serializeFrontMatter(data, body) {
	return `---\n${yaml.dump(data, {
		lineWidth: 100,
		noRefs: true,
		sortKeys: false,
	})}---\n${body}`;
}

function sectionForFile(file) {
	const rel = path.relative(CONTENT_DIR, file).split(path.sep);
	return rel[0] || "";
}

function isTargetEntryFile(file) {
	return TARGET_SECTIONS.has(sectionForFile(file)) &&
		!EXCLUDED_ENTRY_BASENAMES.has(path.basename(file, path.extname(file)));
}

function cleanText(value = "") {
	return String(value).replace(/\s+/g, " ").trim();
}

function stripHtml(value = "") {
	return cleanText(
		String(value)
			.replace(/<script[\s\S]*?<\/script>/gi, " ")
			.replace(/<style[\s\S]*?<\/style>/gi, " ")
			.replace(/<[^>]+>/g, " ")
	);
}

function decodeHtml(value = "") {
	return value
		.replace(/&quot;/g, '"')
		.replace(/&#39;/g, "'")
		.replace(/&amp;/g, "&")
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.trim();
}

function cleanObject(value) {
	if (Array.isArray(value)) {
		return value
			.map(cleanObject)
			.filter((item) => item !== undefined && item !== null && item !== "");
	}
	if (!value || typeof value !== "object" || value instanceof Date) {
		return value;
	}
	const cleaned = {};
	for (const [key, item] of Object.entries(value)) {
		const next = cleanObject(item);
		if (next !== undefined && next !== null && next !== "" && !(Array.isArray(next) && next.length === 0)) {
			cleaned[key] = next;
		}
	}
	return cleaned;
}

function normalizeAuthor(author) {
	if (!author) return undefined;
	if (Array.isArray(author)) {
		const authors = author.map(normalizeAuthor).filter(Boolean);
		return authors.length === 1 ? authors[0] : authors;
	}
	if (typeof author === "string") {
		return {
			"@type": "Person",
			name: author,
		};
	}
	return cleanObject({
		"@type": author.type || author["@type"] || "Person",
		"@id": author["@id"] || author.identifier || author.orcid || author.url,
		name: author.name,
		url: author.url,
		identifier: author.identifier || author.orcid,
		affiliation: author.university
			? {
				"@type": "Organization",
				name: author.university,
			}
			: author.affiliation,
	});
}

function normalizeManualReference(ref) {
	return cleanObject({
		"@type": ref.type || ref["@type"] || "CreativeWork",
		"@id": ref["@id"] || ref.id || ref.identifier || ref.url,
		name: ref.title || ref.name,
		url: ref.url,
		datePublished: ref.date || ref.datePublished,
		inLanguage: ref.language || ref.inLanguage,
		license: ref.license,
		author: normalizeAuthor(ref.author),
		isPartOf: typeof ref.isPartOf === "string"
			? {
				"@type": "CreativeWork",
				name: ref.isPartOf,
			}
			: ref.isPartOf,
	});
}

function doiFromUrl(value) {
	const url = String(value || "").trim();
	const match = url.match(/^https?:\/\/(?:dx\.)?doi\.org\/(.+)$/i);
	return match ? decodeURIComponent(match[1]).trim() : "";
}

async function fetchJson(url) {
	const response = await fetch(url, {
		headers: {
			Accept: "application/json",
			"User-Agent": USER_AGENT,
		},
		signal: AbortSignal.timeout(12000),
	});
	if (!response.ok) {
		throw new Error(`${response.status} ${response.statusText}`);
	}
	return response.json();
}

function crossrefDate(message) {
	const parts = message?.published?.["date-parts"]?.[0] || message?.issued?.["date-parts"]?.[0];
	if (!parts?.length) return undefined;
	const [year, month = 1, day = 1] = parts;
	return [
		String(year).padStart(4, "0"),
		String(month).padStart(2, "0"),
		String(day).padStart(2, "0"),
	].join("-");
}

function crossrefAuthors(authors = []) {
	return authors.map((author) => {
		const name = [author.given, author.family].filter(Boolean).join(" ").trim() || author.name;
		return cleanObject({
			"@type": "Person",
			name,
			affiliation: author.affiliation?.[0]?.name
				? {
					"@type": "Organization",
					name: author.affiliation[0].name,
				}
				: undefined,
		});
	});
}

async function citationFromDoi(url) {
	const doi = doiFromUrl(url);
	if (!doi) return null;
	try {
		const data = await fetchJson(`https://api.crossref.org/works/${encodeURIComponent(doi)}`);
		const message = data.message || {};
		return cleanObject({
			"@type": message.type === "journal-article" ? "ScholarlyArticle" : "CreativeWork",
			"@id": `https://doi.org/${doi}`,
			name: message.title?.[0],
			url: message.URL || `https://doi.org/${doi}`,
			author: crossrefAuthors(message.author),
			datePublished: crossrefDate(message),
			publisher: message.publisher
				? {
					"@type": "Organization",
					name: message.publisher,
				}
				: undefined,
			isPartOf: message["container-title"]?.[0]
				? {
					"@type": "Periodical",
					name: message["container-title"][0],
				}
				: undefined,
		});
	} catch {
		return cleanObject({
			"@type": "CreativeWork",
			"@id": `https://doi.org/${doi}`,
			name: `DOI ${doi}`,
			url: `https://doi.org/${doi}`,
		});
	}
}

function extractMeta(html, property) {
	const escaped = property.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	const pattern = new RegExp(`<meta\\s+[^>]*(?:property|name)=["']${escaped}["'][^>]*content=["']([^"']+)["'][^>]*>`, "i");
	const match = html.match(pattern);
	return match ? decodeHtml(match[1]) : "";
}

function firstJsonLd(html) {
	const match = html.match(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/i);
	if (!match) return null;
	try {
		const parsed = JSON.parse(match[1].trim());
		if (Array.isArray(parsed)) return parsed[0];
		if (parsed["@graph"]) {
			return parsed["@graph"].find((item) => item["@type"] === "ScholarlyArticle" || item["@type"] === "Article" || item["@type"] === "BlogPosting" || item["@type"] === "PodcastEpisode") || parsed["@graph"][0];
		}
		return parsed;
	} catch {
		return null;
	}
}

async function citationFromWebPage(url) {
	const response = await fetch(url, {
		headers: {
			Accept: "text/html,application/xhtml+xml",
			"User-Agent": USER_AGENT,
		},
		signal: AbortSignal.timeout(12000),
	});
	if (!response.ok) {
		throw new Error(`${response.status} ${response.statusText}`);
	}
	const html = await response.text();
	const jsonLd = firstJsonLd(html);
	const canonical = html.match(/<link[^>]+rel=["']canonical["'][^>]+href=["']([^"']+)["']/i)?.[1] || url;
	const title = jsonLd?.headline || jsonLd?.name || extractMeta(html, "og:title") || extractMeta(html, "dc.title") || extractMeta(html, "dc:title") || stripHtml(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || "");
	const author = jsonLd?.author || extractMeta(html, "article:author") || extractMeta(html, "dc.creator") || extractMeta(html, "dc:creator") || extractMeta(html, "author");
	const datePublished = jsonLd?.datePublished || extractMeta(html, "article:published_time") || extractMeta(html, "dc.date") || extractMeta(html, "dc:date");
	const siteName = jsonLd?.isPartOf?.name || extractMeta(html, "og:site_name");
	let origin = "";
	try {
		origin = new URL(canonical).origin;
	} catch {
		origin = "";
	}
	return cleanObject({
		"@type": jsonLd?.["@type"] || "WebPage",
		"@id": jsonLd?.["@id"] || canonical,
		name: title || url,
		url: canonical,
		datePublished,
		inLanguage: jsonLd?.inLanguage,
		license: jsonLd?.license,
		author: normalizeAuthor(author),
		isPartOf: siteName
			? {
				"@type": "WebSite",
				name: siteName,
				url: origin,
			}
			: undefined,
	});
}

function localCitation(data) {
	const url = data.canonical || data.canoncial || data.doi || "";
	return cleanObject({
		"@type": data.tags?.includes("podcast") ? "PodcastEpisode" : "CreativeWork",
		"@id": data.doi || url,
		name: data.title,
		url,
		datePublished: data.date instanceof Date ? data.date.toISOString().slice(0, 10) : data.date,
		author: normalizeAuthor(data.author),
		citation: data.how_to_cite,
	});
}

async function resolveReference(ref) {
	if (ref && typeof ref === "object" && !Array.isArray(ref)) {
		return normalizeManualReference(ref);
	}
	if (typeof ref !== "string") {
		return null;
	}
	const url = ref.trim();
	if (!url) return null;
	if (doiFromUrl(url)) {
		return citationFromDoi(url);
	}
	try {
		return await citationFromWebPage(url);
	} catch {
		return cleanObject({
			"@type": "WebPage",
			"@id": url,
			name: url,
			url,
		});
	}
}

function referenceInputs(data) {
	if (Array.isArray(data.references) && data.references.length) {
		return data.references;
	}
	const refs = [];
	if (data.doi) refs.push(data.doi);
	if (data.canonical) refs.push(data.canonical);
	if (data.canoncial) refs.push(data.canoncial);
	if (data.pdf) refs.push(data.pdf);
	if (!refs.length && data.how_to_cite) {
		return [localCitation(data)];
	}
	return [...new Set(refs.filter(Boolean))];
}

function isIncomplete(citation) {
	return !citation?.name || !citation?.url;
}

async function main() {
	const files = (await walk(CONTENT_DIR)).filter(isTargetEntryFile);
	let checked = 0;
	let changed = 0;
	let incomplete = 0;

	for (const file of files.sort()) {
		const original = await readFile(file, "utf8");
		const parsed = parseFrontMatter(original, file);
		if (!parsed || parsed.data.published === false || parsed.data.draft === true) {
			continue;
		}

		const refs = referenceInputs(parsed.data);
		if (!refs.length) {
			continue;
		}

		checked += 1;
		const citations = [];
		for (const ref of refs) {
			const citation = ref && typeof ref === "object" && ref["@type"]
				? cleanObject(ref)
				: await resolveReference(ref);
			if (citation) {
				citations.push(citation);
				if (isIncomplete(citation)) {
					incomplete += 1;
					console.warn(`[outcome-fair-citations] Incomplete citation in ${path.relative(process.cwd(), file)}: ${JSON.stringify(ref)}`);
				}
			}
		}

		const nextData = {
			...parsed.data,
			citations,
		};
		const next = serializeFrontMatter(nextData, parsed.body);
		if (next !== original) {
			changed += 1;
			if (!dryRun) {
				await writeFile(file, next, "utf8");
			}
			console.log(`[outcome-fair-citations] ${dryRun ? "Would update" : "Updated"} ${path.relative(process.cwd(), file)} (${citations.length} citation${citations.length === 1 ? "" : "s"})`);
		}
	}

	console.log(`[outcome-fair-citations] Checked ${checked} entries with references/citation fields.`);
	console.log(`[outcome-fair-citations] ${dryRun ? "Would update" : "Updated"} ${changed} file${changed === 1 ? "" : "s"}.`);
	if (incomplete > 0) {
		console.warn(`[outcome-fair-citations] ${incomplete} citation${incomplete === 1 ? "" : "s"} may need manual cleanup.`);
		process.exitCode = dryRun ? 1 : 0;
	}
}

main().catch((error) => {
	console.error(`[outcome-fair-citations] ${error.stack || error.message}`);
	process.exit(1);
});
