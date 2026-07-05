import "./_config/file-polyfill.js";
import { IdAttributePlugin, InputPathToUrlTransformPlugin, HtmlBasePlugin } from "@11ty/eleventy";
import pluginSyntaxHighlight from "@11ty/eleventy-plugin-syntaxhighlight";
import pluginNavigation from "@11ty/eleventy-navigation";
import { eleventyImageTransformPlugin } from "@11ty/eleventy-img";
import { EleventyHtmlBasePlugin } from "@11ty/eleventy";
import { execSync } from 'child_process';
import path from 'path';
import pluginFilters from "./_config/filters.js";
import PurgeCSS from 'purgecss';
import markdownIt from 'markdown-it';
import markdownItAnchor from "markdown-it-anchor";
import pluginTOC from 'eleventy-plugin-toc';
/** @param {import("@11ty/eleventy").UserConfig} eleventyConfig */
export default async function(eleventyConfig) {
	const { feedPlugin } = await import("@11ty/eleventy-plugin-rss");
	// Drafts, see also _data/eleventyDataSchema.js
	eleventyConfig.addPreprocessor("drafts", "*", (data, content) => {
		if(data.draft && process.env.ELEVENTY_RUN_MODE === "build") {
			return false;
		}
	});
	
	// Publishing control: published: false excludes pages from build and serve
	// Default to true if not specified
	eleventyConfig.addPreprocessor("published", "*", (data, content) => {
		// If published is explicitly set to false, exclude from build and serve
		if(data.published === false) {
			return false;
		}
	});
	eleventyConfig
		.addPassthroughCopy({
			"./public/": "/"
		})
		.addPassthroughCopy("./content/feed/pretty-atom-feed.xsl");
	eleventyConfig.addWatchTarget("content/**/*.{svg,webp,png,jpeg}");

	// Creativitas Start Injection
	// Note: PurgeCSS is disabled for better build performance
	// CSS is already minimal and well-structured
	// Uncomment below if CSS file size becomes a concern

	// eleventyConfig.addTransform('purge-and-inline-css', async (content, outputPath) => {
	// 	if (process.env.ELEVENTY_ENV !== 'production' || !outputPath.endsWith('.html')) {
	// 	  return content;
	// 	}
	// 	const purgeCSSResults = await new PurgeCSS().purge({
	// 	  content: [{ raw: content }],
	// 	  css: ['_site/css/index.css', '_site/css/outcome.css'],
	// 	  keyframes: true,
	// 	});
	// 	return content.replace('<!-- INLINE CSS-->', '<style>' + purgeCSSResults[0].css + '</style>');
	// });

	// Utility filters
	eleventyConfig.addFilter("min", (...numbers) => {
		return Math.min.apply(null, numbers);
	});

	// PWA service worker removed for faster builds

	  eleventyConfig.amendLibrary("md", mdLib => {
		mdLib.use(markdownItAnchor, {
			permalink: markdownItAnchor.permalink.ariaHidden({
				placement: "after",
				class: "header-anchor",
				symbol: "#",
				ariaHidden: false,
			}),
			level: [1,2,3,4],
			slugify: eleventyConfig.getFilter("slugify")
		});
	});
	  eleventyConfig.addPlugin(pluginTOC, {
		tags: ['h2', 'h3', 'h4', 'h5'],
		  id: 'toci', 
		  class: 'list-group',
		ul: true,
		flat: true,
		wrapper: 'div'
	  })

	  // End Ijnection by creativitas

	// Per-page bundles, see https://github.com/11ty/eleventy-plugin-bundle
	// Adds the {% css %} paired shortcode
	eleventyConfig.addBundle("css", {
		toFileDirectory: "dist",
	});
	// Adds the {% js %} paired shortcode
	eleventyConfig.addBundle("js", {
		toFileDirectory: "dist",
	});

	// Official plugins
	eleventyConfig.addPlugin(pluginSyntaxHighlight, {
		preAttributes: { tabindex: 0 }
	});
	eleventyConfig.addPlugin(pluginNavigation);
	eleventyConfig.addPlugin(HtmlBasePlugin);
	eleventyConfig.addPlugin(InputPathToUrlTransformPlugin);

	// Generate Pagefind search index only on production build (skip dev/serve for speed)
	eleventyConfig.on('eleventy.after', () => {
		if (process.env.ELEVENTY_ENV !== 'production') {
			return;
		}
		try {
			console.log('[Pagefind] Building search index...');
			execSync(`npx pagefind --site _site --force-language unknown`, {
				encoding: 'utf-8',
				cwd: process.cwd(),
				stdio: 'inherit'
			});
			console.log('[Pagefind] Search index built successfully');
		} catch (error) {
			console.error('[Pagefind] Error building search index:', error.message);
		}
	});


	eleventyConfig.addPlugin(feedPlugin, {
		type: "atom", // or "rss", "json"
		outputPath: "/feed/feed.xml",
		stylesheet: "pretty-atom-feed.xsl",
		templateData: {
			eleventyNavigation: {
				key: "Feed",
				order: 4
			}
		},
		collection: {
			name: "posts",
			limit: 10,
		},
		metadata: {
			language: "en",
			title: "Outcome",
			subtitle: "Outcome Documents for 200 Years of Johnson v. M’Intosh",
			base: "https://outcome.doctrineofdiscovery.org",
			author: {
				name: "Adam DJ Brett"
			}
		}
	});


	// Image optimization: run only for production builds unless explicitly forced.
	const shouldRunImageTransform =
		process.env.SKIP_IMAGE_TRANSFORM !== "true" &&
		(process.env.ELEVENTY_ENV === "production" || process.env.FORCE_IMAGE_TRANSFORM === "true");
	if (shouldRunImageTransform) {
		eleventyConfig.addPlugin(eleventyImageTransformPlugin, {
			extensions: "html",
			formats: ["avif", "webp", "auto"],
			widths: [250, 400, 600, 900, 1200],
			defaultAttributes: {
				loading: "lazy",
				decoding: "async",
				sizes: "auto"
			},
			// Only process local images, exclude external URLs and remote images
			urlFilter: (src) => {
				// Skip data URIs
				if (src.startsWith('data:')) {
					return false;
				}
				// Skip external domains (but allow our own domain)
				if (src.includes('://') && !src.includes('outcome.doctrineofdiscovery.org')) {
					// Skip truly external domains
					if (src.includes('unsplash.com') || src.includes('wsrv.nl') || src.includes('googleapis.com') || src.includes('gravatar.com')) {
						return false;
					}
					// Skip any other external protocols
					return false;
				}
				// Process local relative paths and our own domain images
				return true;
			},
			filenameFormat: function (id, src, width, format, options) {
				// Keep original filename structure but add responsive suffixes
				const extension = path.extname(src);
				const name = path.basename(src, extension);
				return `${name}-${width}w.${format}`;
			}
		});
	} else {
		console.log("🚀 Skipping image transform for faster build (set ELEVENTY_ENV=production or FORCE_IMAGE_TRANSFORM=true to enable)");
	}



	// Filters
	eleventyConfig.addPlugin(pluginFilters);

	const sortJcrtIssueItems = (items) => [...items].sort((a, b) => {
		const aOrder = Number(a?.data?.jcrtSortOrder || 0);
		const bOrder = Number(b?.data?.jcrtSortOrder || 0);
		if (aOrder !== bOrder) {
			return aOrder - bOrder;
		}
		return String(a?.inputPath || "").localeCompare(String(b?.inputPath || ""));
	});

	const sortPostingRecentItems = (items) => [...items].sort((a, b) => {
		const aDate = a?.date instanceof Date ? a.date.getTime() : 0;
		const bDate = b?.date instanceof Date ? b.date.getTime() : 0;
		if (aDate !== bDate) {
			return bDate - aDate;
		}

		const aOrder = Number(a?.data?.jcrtSortOrder);
		const bOrder = Number(b?.data?.jcrtSortOrder);
		if (Number.isFinite(aOrder) && Number.isFinite(bOrder) && aOrder !== bOrder) {
			return aOrder - bOrder;
		}

		const aPath = String(a?.inputPath || a?.data?.title || "");
		const bPath = String(b?.inputPath || b?.data?.title || "");
		return aPath.localeCompare(bPath);
	});

	const fairEntryPrefixes = [
		"/canopy/",
		"/compass/",
		"/crosscurrents/",
		"/ecozoic/",
		"/featured/",
		"/ijr/",
		"/jcreor/",
		"/jcrt/",
		"/podcast/",
	];
	const excludedFairEntryBasenames = new Set(["abstract", "index", "toc"]);
	const isFairEntry = (item) => {
		const url = String(item?.url || "");
		const inputPath = String(item?.inputPath || "");
		const basename = path.basename(inputPath, path.extname(inputPath));

		return Boolean(
			url &&
			inputPath.endsWith(".md") &&
			!excludedFairEntryBasenames.has(basename) &&
			fairEntryPrefixes.some(prefix => url.startsWith(prefix) && url !== prefix)
		);
	};

	// Memoized tag list collection: use this for tag pages instead of scanning all collection keys.
	eleventyConfig.addCollection("publicTags", (collectionApi) => {
		const allItems = collectionApi.getAll();
		const allTags = allItems.flatMap(item => item?.data?.tags || []);
		const publicTags = eleventyConfig.getFilter("filterTagList")(allTags);
		const slugify = eleventyConfig.getFilter("slugify");
		const dedupedBySlug = new Map();

		for (const tag of publicTags) {
			const key = slugify(String(tag).toLowerCase());
			if (!dedupedBySlug.has(key)) {
				dedupedBySlug.set(key, tag);
			}
		}

		return Array.from(dedupedBySlug.values()).sort((a, b) =>
			String(a).localeCompare(String(b))
		);
	});

	eleventyConfig.addCollection("jcrt_issue1_ordered", (collectionApi) =>
		sortJcrtIssueItems(collectionApi.getFilteredByTag("jcrt_issue1"))
	);

	eleventyConfig.addCollection("jcrt_issue2_ordered", (collectionApi) =>
		sortJcrtIssueItems(collectionApi.getFilteredByTag("jcrt_issue2"))
	);

	eleventyConfig.addCollection("posting_recent", (collectionApi) =>
		sortPostingRecentItems(collectionApi.getFilteredByTag("posting"))
	);

	eleventyConfig.addCollection("fairEntries", (collectionApi) =>
		sortPostingRecentItems(collectionApi.getAll().filter(isFairEntry))
	);

	eleventyConfig.addPlugin(IdAttributePlugin, {
		// by default we use Eleventy’s built-in `slugify` filter:
		// slugify: eleventyConfig.getFilter("slugify"),
		// selector: "h1,h2,h3,h4,h5,h6", // default
	});

	eleventyConfig.addShortcode("currentBuildDate", () => {
		return (new Date()).toISOString();
	});

	// Features to make your build faster (when you need them)

	// Emulate passthrough copy during dev server for faster reloads
	// See: https://www.11ty.dev/docs/copy/#emulate-passthrough-copy-during-serve
	if (process.env.ELEVENTY_RUN_MODE === "serve") {
		eleventyConfig.setServerPassthroughCopyBehavior("passthrough");
	}
};


export const config = {
	// Control which files Eleventy will process
	// e.g.: *.md, *.njk, *.html, *.liquid
	templateFormats: [
		"md",
		"njk",
		"html",
		"liquid",
		"11ty.js",
	],

	// Pre-process *.md files with: (default: `liquid`)
	markdownTemplateEngine: "njk",

	// Pre-process *.html files with: (default: `liquid`)
	htmlTemplateEngine: "njk",

	// These are all optional:
	dir: {
		input: "content",          // default: "."
		includes: "../_includes",  // default: "_includes" (`input` relative)
		data: "../_data",          // default: "_data" (`input` relative)
		output: "_site"
	},

	// -----------------------------------------------------------------
	// Optional items:
	// -----------------------------------------------------------------

	// If your site deploys to a subdirectory, change `pathPrefix`.
	// Read more: https://www.11ty.dev/docs/config/#deploy-to-a-subdirectory-with-a-path-prefix

	// When paired with the HTML <base> plugin https://www.11ty.dev/docs/plugins/html-base/
	// it will transform any absolute URLs in your HTML to include this
	// folder name and does **not** affect where things go in the output folder.

	// pathPrefix: "/",
};
