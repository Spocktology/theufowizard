// Printify API proxy — fetches products server-side, returns clean JSON for the store page.
// GET /api/products              → public products only (visible=true, has external.id)
// GET /api/products?passcode=X   → includes hidden products (for field investigators)
//
// Requires Pages secrets: PRINTIFY_API_TOKEN, FI_PASSCODE
// Printify API does not support CORS, so this must run server-side.

const SHOP_ID = '15504345';
const POPUP_STORE = 'https://theufowizard.printify.me';

// Products that are only shown on the gated /store/fi page, not the public store.
// Add API product IDs here to gate them behind the FI passcode.
const PRIVATE_PRODUCT_IDS = new Set([
  '6b0486a8656f1ffc1109573c', // Arizona MUFON Field Investigator T-Shirt
]);

interface PrintifyProduct {
  id: string;
  title: string;
  description: string;
  images: Array<{ src: string; position?: string }>;
  variants: Array<{
    id: number;
    price: number;
    is_enabled: boolean;
    is_default?: boolean;
  }>;
  options: Array<{ name: string; type: string }>;
  external?: { id?: string; handle?: string };
  visible?: boolean;
}

interface StoreProduct {
  id: string;
  title: string;
  description: string;
  image: string;
  price_from: number;
  price_display: string;
  url: string;
  options: string[];
  category: string;
}

export const onRequestGet: PagesFunction = async (context) => {
  const token = (context.env as Record<string, string>).PRINTIFY_API_TOKEN;
  if (!token) {
    return json({ error: 'Printify API not configured' }, 500);
  }

  // Check for passcode query param (for FI private store)
  const url = new URL(context.request.url);
  const passcode = url.searchParams.get('passcode') || '';
  const fiPasscode = (context.env as Record<string, string>).FI_PASSCODE || '';
  const includeHidden = passcode && fiPasscode && passcode === fiPasscode;

  // Cache key includes whether hidden products are included
  const cacheKeyValue = includeHidden ? 'fi' : 'public';
  const cacheKey = new Request(`https://cache.local/products?v6-${cacheKeyValue}`, context.request);
  const cache = caches.default;
  const cached = await cache.match(cacheKey);
  if (cached) {
    return cached;
  }

  try {
    const res = await fetch(
      `https://api.printify.com/v1/shops/${SHOP_ID}/products.json?limit=50`,
      {
        headers: {
          Authorization: `Bearer ${token}`,
          'User-Agent': 'theufowizard',
        },
      }
    );

    if (!res.ok) {
      console.error('Printify API error:', res.status, await res.text());
      return json({ error: 'Failed to fetch products' }, 502);
    }

    const data = await res.json();
    const products: PrintifyProduct[] = data.data || [];

    // Filter: include products with a Pop-Up Store ID.
    // Public: exclude private products (PRIVATE_PRODUCT_IDS) and visible=false.
    // FI passcode: include everything with a storefront ID (including private products).
    const storeProducts: StoreProduct[] = products
      .filter((p) => {
        if (!p.external?.id) return false; // must have a Pop-Up Store product ID
        if (includeHidden) return true; // FI passcode: show everything with a storefront ID
        // Public: hide private products and invisible products
        if (PRIVATE_PRODUCT_IDS.has(p.id)) return false;
        return p.visible !== false;
      })
      .map((p) => {
        const frontImg = p.images.find((i) => i.position === 'front') || p.images[0];
        const image = frontImg?.src || '';

        const enabledPrices = p.variants
          .filter((v) => v.is_enabled)
          .map((v) => v.price);
        const price_from = enabledPrices.length > 0 ? Math.min(...enabledPrices) : 0;

        const options = [...new Set(p.options.map((o) => o.name))];

        // Determine category from title and options
        const lowerTitle = p.title.toLowerCase();
        let category = 'Other';
        if (lowerTitle.includes('hoodie') || lowerTitle.includes('fleece')) {
          category = 'Hoodies';
        } else if (lowerTitle.includes('t-shirt') || lowerTitle.includes('tee') || lowerTitle.includes('t shirt')) {
          category = 'T-Shirts';
        } else if (lowerTitle.includes('beanie') || lowerTitle.includes('cap') || lowerTitle.includes('hat') || lowerTitle.includes('snapback') || lowerTitle.includes('headwear')) {
          category = 'Headwear';
        }

        return {
          id: p.id,
          title: p.title,
          description: p.description || '',
          image,
          price_from,
          price_display: price_from > 0 ? `$${(price_from / 100).toFixed(2)}` : '',
          url: `${POPUP_STORE}/product/${p.external!.id}`,
          options,
          category,
        };
      });

    const response = json({ products: storeProducts, count: storeProducts.length }, 200);
    const cachedResponse = response.clone();
    cachedResponse.headers.set('Cache-Control', 'public, max-age=3600, s-maxage=3600');
    context.waitUntil(cache.put(cacheKey, cachedResponse));

    return response;
  } catch (e) {
    console.error('Printify fetch error:', e);
    return json({ error: 'Failed to fetch products' }, 500);
  }
};

function json(data: Record<string, unknown>, status: number): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'public, max-age=300, s-maxage=3600',
    },
  });
}
