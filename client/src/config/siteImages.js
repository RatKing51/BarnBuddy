import { reviseNewsPost } from '../data/newsPosts'
import { API_BASE_URL, API_URL } from "./env";

const publicR2BaseUrl = (import.meta.env.VITE_R2_PUBLIC_BASE_URL || "").replace(/\/+$/, "");
const bundledFilenameOverrides = {
  "img_5761.jpeg": "IMG_5761.JPEG",
};
const productPreviews = new Map([
  ["dashboard.png", "/product-previews/farm-overview.png"],
  ["generaldata.png", "/product-previews/animal-profile.png"],
  ["vetvisits.png", "/product-previews/vet-visits.png"],
  ["weight-graph.png", "/product-previews/weight-history.png"],
]);

function sanitizeFilename(filename) {
  return String(filename || "image")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "") || "image";
}

export function getSiteAssetUrl(filename) {
  const sanitizedFilename = sanitizeFilename(filename);
  const key = `site/assets/${sanitizedFilename}`;
  if (import.meta.env.DEV && !publicR2BaseUrl) {
    return `/${bundledFilenameOverrides[sanitizedFilename] || sanitizedFilename}`;
  }
  return publicR2BaseUrl
    ? `${publicR2BaseUrl}/${key}`
    : `${API_BASE_URL}/site-content/assets/${sanitizedFilename}`;
}

export function resolveSiteImageUrl(value, fallbackFilename = "bblogo.png") {
  const source = String(value || "").trim();
  if (!source) return getSiteAssetUrl(fallbackFilename);
  if (/^\/product-previews\/[a-z0-9-]+\.png$/i.test(source)) return source;
  if (/^(?:https?:|data:|blob:)/i.test(source)) return source;
  if (source.startsWith("/api/site-content/assets/") && import.meta.env.DEV && !publicR2BaseUrl) {
    return getSiteAssetUrl(source.split("/").pop());
  }
  if (source.startsWith("/api/")) return `${API_URL}${source}`;
  return getSiteAssetUrl(source.split("/").pop());
}

export function resolveProductPreviewUrl(value) {
  const source = String(value || "").trim();
  const filename = source.split("/").pop();
  const replacement = productPreviews.get(filename);
  if (replacement) {
    const apiPath = `/api/site-content/assets/${filename}`;
    if ([filename, `/${filename}`, apiPath, `${API_URL}${apiPath}`, getSiteAssetUrl(filename)].includes(source)) {
      return replacement;
    }
  }
  return resolveSiteImageUrl(source);
}

export function normalizeSiteContentImages(content) {
  return {
    ...content,
    newsPosts: Array.isArray(content?.newsPosts)
      ? content.newsPosts.map((post) => ({ ...reviseNewsPost(post), image: resolveSiteImageUrl(post.image) }))
      : content?.newsPosts,
    carouselSlides: Array.isArray(content?.carouselSlides)
      ? content.carouselSlides.map((slide) => ({ ...slide, image: resolveSiteImageUrl(slide.image) }))
      : content?.carouselSlides,
    branding: content?.branding
      ? Object.fromEntries(
          Object.entries(content.branding).map(([key, value]) => [key, resolveSiteImageUrl(value)])
        )
      : content?.branding,
  };
}
