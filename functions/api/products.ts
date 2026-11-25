// Printify API proxy — fetches products server-side, returns clean JSON for the store page.
// GET /api/products  → returns array of products with images, prices, and Pop-Up Store links.
//
// Requires Pages secret: PRINTIFY_API_TOKEN
// Printify API does not support CORS, so this must run server-side.

const SHOP_ID = '15504345';
const POPUP_STORE = 'https://theufowizard.printify.me';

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
}

export const onRequestGet: PagesFunction = async (context) => {
  const token = (context.env as Record<string, string>).PRINTIFY_API_TOKEN;
  if (!token) {
    return json({ error: 'Printify API not configured' }, 500);
  }

  // Check edge cache first (1 hour TTL)
  const cacheKey = new Request('https://cache.local/products?v3', context.request);
  const cache = caches.default;
  const cached = await cache.match(cacheKey);
  if (cached) {
    return cached;
  }

  try {
    // Fetch all products (up to 50 per page — we have 15)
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

    // Transform to clean store-ready format — only include products visible AND published to the Pop-Up Store
    const storeProducts: StoreProduct[] = products
      .filter((p) => p.visible !== false && p.external?.id) // must be visible and have a Pop-Up Store product ID
      .map((p) => {
        // Find the first enabled image (prefer front view)
        const frontImg = p.images.find((i) => i.position === 'front') || p.images[0];
        const image = frontImg?.src || '';

        // Find the minimum price among enabled variants
        const enabledPrices = p.variants
          .filter((v) => v.is_enabled)
          .map((v) => v.price);
        const price_from = enabledPrices.length > 0 ? Math.min(...enabledPrices) : 0;

        // Get unique option names (e.g., "Size", "Color")
        const options = [...new Set(p.options.map((o) => o.name))];

        // Use the external ID for the Pop-Up Store URL
        const url = `${POPUP_STORE}/product/${p.external!.id}`;

        return {
          id: p.id,
          title: p.title,
          description: p.description || '',
          image,
          price_from,
          price_display: price_from > 0 ? `$${(price_from / 100).toFixed(2)}` : '',
          url,
          options,
        };
      });

    const response = json({ products: storeProducts, count: storeProducts.length }, 200);
    // Clone for cache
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
