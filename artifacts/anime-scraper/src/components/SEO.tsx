import { Helmet } from "react-helmet-async";

const SITE_URL = "https://anime-nova.top";
const SITE_NAME = "انمي نوفا";
const DEFAULT_IMAGE = `${SITE_URL}/opengraph.jpg`;

interface SEOProps {
  title: string;
  description?: string;
  image?: string;
  imageAlt?: string;
  path?: string;
  siteName?: string;
  type?: "website" | "video.other" | "video.episode";
  noIndex?: boolean;
}

export default function SEO({
  title,
  description,
  image,
  imageAlt,
  path,
  siteName = SITE_NAME,
  type = "website",
  noIndex = false,
}: SEOProps) {
  const fullTitle = title.includes(siteName) || title.includes("Nova Film")
    ? title
    : `${title} | ${siteName}`;

  const desc =
    description ||
    "شاهد وحمّل الأنمي المترجم والمدبلج والدونغهوا وسبيستون بجودة FHD بدون إعلانات على موقع انمي نوفا (Anime Nova)، والمانجا والمانهوا حصرياً في التطبيق للأندرويد وTV.";

  const cleanPath = !path || path === "/" ? "/" : path.replace(/\/+$/, "");
  const url = cleanPath === "/" ? `${SITE_URL}/` : `${SITE_URL}${cleanPath}`;
  const img = image || DEFAULT_IMAGE;
  const imgAlt = imageAlt || fullTitle;
  const robots = noIndex
    ? "noindex, follow"
    : "index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1";

  return (
    <Helmet>
      <title>{fullTitle}</title>
      <meta name="description" content={desc} />
      <meta name="robots" content={robots} />
      {!noIndex && <link rel="canonical" href={url} />}
      {!noIndex && <link rel="alternate" hrefLang="ar" href={url} />}
      {!noIndex && <link rel="alternate" hrefLang="x-default" href={url} />}
      <meta property="og:site_name" content={siteName} />
      <meta property="og:title" content={fullTitle} />
      <meta property="og:description" content={desc} />
      <meta property="og:url" content={url} />
      <meta property="og:image" content={img} />
      <meta property="og:image:alt" content={imgAlt} />
      <meta property="og:type" content={type} />
      <meta name="twitter:title" content={fullTitle} />
      <meta name="twitter:description" content={desc} />
      <meta name="twitter:image" content={img} />
      <meta name="twitter:image:alt" content={imgAlt} />
    </Helmet>
  );
}
