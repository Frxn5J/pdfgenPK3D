import { describe, test, expect, beforeAll, beforeEach } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { db, initDb, createProduct, createCategory, createSubcategory, getProduct, getProducts } from "../src/db/schema";
import { buildServer } from "../src/mcp/server";
import type { MakerWorldDeps } from "../src/mcp/tools/makerworld";
import { findDesigns, makerWorldModelId, searchMakerWorld, type MakerWorldCollectionItem, type MakerWorldDraft } from "../src/lib/makerworld";

// ── MakerWorld falso ─────────────────────────────────────────────────────────

const item = (id: number, title: string, handle = `modelo-${id}`): MakerWorldCollectionItem => ({
  id: String(id), title, thumbnail: `https://img.test/${id}.jpg`, itemUrl: `https://makerworld.com/es/models/${id}-${handle}`, summary: `Resumen ${title}`,
});

const fake = {
  results: [] as MakerWorldCollectionItem[],
  failing: new Set<string>(),
  noProfile: new Set<string>(),
  noDescription: new Set<string>(),
  scraped: [] as string[],
  adaptCalls: 0,
  ai: true,
  aiFails: false,
  aiCategory: { match: "new", name: "Llaveros" } as any,
  aiSub: { match: "new", name: "Motos" } as any,
};

const deps: MakerWorldDeps = {
  pauseMs: 0,
  search: async () => fake.results,
  scrapeCollection: async () => fake.results,
  scrapeModel: async (url): Promise<MakerWorldDraft> => {
    const id = makerWorldModelId(url)!;
    fake.scraped.push(id);
    if (fake.failing.has(id)) throw new Error("Cloudflare bloqueó la página");
    return {
      sourceUrl: url, name: `Modelo ${id}`, description: fake.noDescription.has(id) ? "" : `Original ${id}`,
      images: [`https://img.test/${id}-1.jpg`, `https://img.test/${id}-2.jpg`],
      printProfiles: fake.noProfile.has(id) ? [] : [
        { id: "p1", name: "0.2mm", filamentGrams: 12.5, printTimeMins: 95, filamentType: "PLA", filamentColor: "#fff" },
        { id: "p2", name: "0.16mm", filamentGrams: 14, printTimeMins: 140, filamentType: "PLA", filamentColor: "#fff" },
      ],
    };
  },
  aiConfigured: () => fake.ai,
  adapt: async (name) => {
    fake.adaptCalls++;
    if (fake.aiFails) throw new Error("HTTP 429");
    return { description: `Descripción comercial de ${name}`, category: fake.aiCategory, subcategory: fake.aiSub };
  },
};

let client: Client;
beforeAll(async () => {
  initDb();
  const [c, s] = InMemoryTransport.createLinkedPair();
  client = new Client({ name: "test", version: "1.0.0" });
  await Promise.all([buildServer({ makerworld: deps }).connect(s), client.connect(c)]);
});

beforeEach(() => {
  fake.results = []; fake.failing.clear(); fake.noProfile.clear(); fake.noDescription.clear(); fake.scraped = [];
  fake.adaptCalls = 0; fake.ai = true; fake.aiFails = false;
  fake.aiCategory = { match: "new", name: "Llaveros" }; fake.aiSub = { match: "new", name: "Motos" };
  db.run(`DELETE FROM products WHERE makerworld_url LIKE '%makerworld.com%'`);
  db.run(`DELETE FROM subcategories`);
  db.run(`DELETE FROM categories`);
});

const call = async (name: string, args: Record<string, unknown> = {}) => {
  const res = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[] };
  const raw = res.content[0]!.text;
  let data: any = raw;
  try { data = JSON.parse(raw); } catch { /* error en texto */ }
  return { isError: res.isError === true, data };
};

const byModel = (id: number) => getProducts().find((p) => p.makerworld_url && makerWorldModelId(p.makerworld_url) === String(id));

// ── Herramientas ─────────────────────────────────────────────────────────────

describe("importar un modelo", () => {
  test("crea el producto con datos del perfil, imagen portada y precios generales", async () => {
    const r = await call("import_makerworld_product", { url: "https://makerworld.com/es/models/2001-llavero-moto", adapt_with_ai: false });
    expect(r.data.status).toBe("created");
    const p = getProduct(r.data.product_id)!;
    expect(p).toMatchObject({ name: "Modelo 2001", description: "Original 2001", image_url: "https://img.test/2001-1.jpg", filament_grams: 12.5, print_time_mins: 95 });
    expect(p.makerworld_url).toBe("https://makerworld.com/es/models/2001-llavero-moto");
    expect(Boolean(p.use_default_pricing)).toBe(true);
    expect(r.data.description_source).toBe("makerworld");
    expect(fake.adaptCalls).toBe(0);
  });

  test("elige el perfil indicado y avisa si no existe", async () => {
    const ok = await call("import_makerworld_product", { url: "https://makerworld.com/es/models/2002-x", profile_id: "p2", adapt_with_ai: false });
    expect(getProduct(ok.data.product_id)).toMatchObject({ filament_grams: 14, print_time_mins: 140 });
    const bad = await call("import_makerworld_product", { url: "https://makerworld.com/es/models/2003-x", profile_id: "zzz" });
    expect(bad.data.status).toBe("failed");
    expect(bad.data.error).toContain("p1");
    expect(byModel(2003)).toBeUndefined();
  });

  test("dry_run no guarda nada ni llama a la IA", async () => {
    const before = getProducts().length;
    const r = await call("import_makerworld_product", { url: "https://makerworld.com/es/models/2004-x", dry_run: true });
    expect(r.data.status).toBe("would_create");
    expect(r.data.print_profile).toContain("p1");
    expect(getProducts().length).toBe(before);
    expect(fake.adaptCalls).toBe(0);
  });

  test("omite un modelo ya importado aunque el link cambie de idioma o de nombre", async () => {
    createProduct({ name: "Ya existía", makerworld_url: "https://makerworld.com/en/models/2005-nombre-viejo" });
    const r = await call("import_makerworld_product", { url: "https://makerworld.com/es/models/2005-nombre-nuevo" });
    expect(r.data).toMatchObject({ status: "skipped_duplicate", name: "Ya existía" });
    expect(fake.scraped).not.toContain("2005"); // ni siquiera se descargó
    const forced = await call("import_makerworld_product", { url: "https://makerworld.com/es/models/2005-nombre-nuevo", allow_duplicate: true, adapt_with_ai: false });
    expect(forced.data.status).toBe("created");
  });

  test("no confunde ids que solo comparten prefijo", async () => {
    createProduct({ name: "Otro", makerworld_url: "https://makerworld.com/es/models/20061-otro" });
    const r = await call("import_makerworld_product", { url: "https://makerworld.com/es/models/2006-x", adapt_with_ai: false });
    expect(r.data.status).toBe("created");
  });

  test("rechaza links que no son modelos de MakerWorld", async () => {
    expect((await call("import_makerworld_product", { url: "https://example.com/models/1" })).data.status).toBe("failed");
    const coll = await call("import_makerworld_product", { url: "https://makerworld.com/es/collections/123-lista" });
    expect(coll.data.error).toContain("import_makerworld_collection");
    const noId = await call("import_makerworld_product", { url: "https://makerworld.com/es/u/alguien" });
    expect(noId.data.status).toBe("failed");
    expect(fake.scraped).toHaveLength(0);
  });

  test("sin perfil de impresión avisa y update_product lo completa", async () => {
    fake.noProfile.add("2007");
    const r = await call("import_makerworld_product", { url: "https://makerworld.com/es/models/2007-x", adapt_with_ai: false });
    expect(r.data.status).toBe("created");
    expect(r.data.warnings.join(" ")).toContain("update_product");
    const fixed = await call("update_product", { product_id: r.data.product_id, filament_grams: 20, print_time_mins: 60 });
    expect(fixed.data).toMatchObject({ filament_grams: 20, print_time_mins: 60 });
  });
});

describe("descripción y categoría con IA", () => {
  test("reescribe la descripción y NO crea categorías si no se pide", async () => {
    const r = await call("import_makerworld_product", { url: "https://makerworld.com/es/models/2101-x" });
    expect(r.data.description_source).toBe("ai");
    expect(getProduct(r.data.product_id)!.description).toBe("Descripción comercial de Modelo 2101");
    expect(r.data.category).toBeNull();
    expect(getProduct(r.data.product_id)!.category_id).toBeNull();
    expect(r.data.warnings.join(" ")).toContain("create_categories");
    expect((await call("list_categories")).data.categories).toHaveLength(0);
  });

  test("con create_categories crea la categoría y subcategoría, y las reutiliza después", async () => {
    const first = await call("import_makerworld_product", { url: "https://makerworld.com/es/models/2102-x", create_categories: true });
    expect(first.data).toMatchObject({ category: "Llaveros", subcategory: "Motos" });
    fake.aiCategory = { match: "new", name: "llaveros" }; // misma categoría con otra capitalización
    fake.aiSub = { match: "new", name: "MOTOS" };
    const second = await call("import_makerworld_product", { url: "https://makerworld.com/es/models/2103-x", create_categories: true });
    expect(second.data).toMatchObject({ category: "Llaveros", subcategory: "Motos" });
    const cats = (await call("list_categories")).data.categories;
    expect(cats).toHaveLength(1);
    expect(cats[0]).toMatchObject({ name: "Llaveros", products: 2 });
    expect(cats[0].subcategories).toHaveLength(1);
  });

  test("usa una categoría existente que sugiere la IA", async () => {
    const cat = createCategory("Figuras");
    const sub = createSubcategory(cat.id, "Anime");
    fake.aiCategory = { match: "existing", id: cat.id, name: "Figuras" };
    fake.aiSub = { match: "existing", id: sub.id, name: "Anime" };
    const r = await call("import_makerworld_product", { url: "https://makerworld.com/es/models/2104-x" });
    expect(getProduct(r.data.product_id)).toMatchObject({ category_id: cat.id, subcategory_id: sub.id });
  });

  test("una categoría elegida a mano manda sobre la IA y se valida", async () => {
    const cat = createCategory("Hogar");
    const other = createCategory("Juguetes");
    const sub = createSubcategory(other.id, "Cajas");
    const ok = await call("import_makerworld_product", { url: "https://makerworld.com/es/models/2105-x", category_id: cat.id });
    expect(getProduct(ok.data.product_id)!.category_id).toBe(cat.id);
    const badCat = await call("import_makerworld_product", { url: "https://makerworld.com/es/models/2106-x", category_id: 999999 });
    expect(badCat.data.status).toBe("failed");
    const badSub = await call("import_makerworld_product", { url: "https://makerworld.com/es/models/2107-x", category_id: cat.id, subcategory_id: sub.id });
    expect(badSub.data.error).toContain("no pertenece");
    expect(byModel(2106)).toBeUndefined();
    expect(byModel(2107)).toBeUndefined();
  });

  test("si la IA falla o no está configurada, importa igual con la descripción original", async () => {
    fake.aiFails = true;
    const failed = await call("import_makerworld_product", { url: "https://makerworld.com/es/models/2108-x" });
    expect(failed.data.status).toBe("created");
    expect(failed.data.description).toBe("Original 2108");
    expect(failed.data.warnings.join(" ")).toContain("HTTP 429");
    fake.aiFails = false; fake.ai = false; fake.adaptCalls = 0;
    const none = await call("import_makerworld_product", { url: "https://makerworld.com/es/models/2109-x" });
    expect(none.data.status).toBe("created");
    expect(none.data.warnings.join(" ")).toContain("LLM_API_KEY");
    expect(fake.adaptCalls).toBe(0);
  });

  test("un modelo sin descripción no gasta una llamada a la IA", async () => {
    fake.noDescription.add("2110");
    const r = await call("import_makerworld_product", { url: "https://makerworld.com/es/models/2110-x" });
    expect(r.data.status).toBe("created");
    expect(r.data.description_source).toBe("none");
    expect(fake.adaptCalls).toBe(0);
  });
});

describe("buscar y agregar", () => {
  test("search_makerworld marca lo que ya está en el catálogo", async () => {
    createProduct({ name: "Repetido", makerworld_url: "https://makerworld.com/es/models/3001-viejo" });
    fake.results = [item(3001, "Repetido"), item(3002, "Nuevo")];
    const r = await call("search_makerworld", { keyword: "llavero" });
    expect(r.data.models[0].already_in_catalog).toMatchObject({ name: "Repetido" });
    expect(r.data.models[1].already_in_catalog).toBeNull();
    expect(r.data.models[1].url).toBe("https://makerworld.com/es/models/3002-modelo-3002");
  });

  test("agrega los primeros N nuevos: salta duplicados, registra fallos y se detiene al llegar a N", async () => {
    createProduct({ name: "Ya está", makerworld_url: "https://makerworld.com/es/models/3101-x" });
    fake.results = [item(3101, "a"), item(3102, "b"), item(3103, "c"), item(3104, "d"), item(3105, "e"), item(3106, "f")];
    fake.failing.add("3103");
    const r = await call("search_and_import_makerworld", { keyword: "llavero", count: 2, adapt_with_ai: false });
    expect(r.data).toMatchObject({ requested: 2, created: 2, skipped_duplicates: 1, failed: 1, not_tried: 2, search_results: 6 });
    expect(r.data.results.map((x: any) => x.status)).toEqual(["skipped_duplicate", "created", "failed", "created"]);
    expect(r.data.results[2].error).toContain("Cloudflare");
    expect(fake.scraped).toEqual(["3102", "3103", "3104"]); // el duplicado no se descargó; 3105 y 3106 ni se tocaron
    expect(byModel(3102)).toBeDefined();
    expect(byModel(3103)).toBeUndefined();
    expect(byModel(3105)).toBeUndefined();
  });

  test("dry_run lista lo que agregaría sin guardar", async () => {
    fake.results = [item(3201, "a"), item(3202, "b")];
    const before = getProducts().length;
    const r = await call("search_and_import_makerworld", { keyword: "xx", count: 2, dry_run: true });
    expect(r.data.would_create).toBe(2);
    expect(r.data.results.every((x: any) => x.status === "would_create")).toBe(true);
    expect(getProducts().length).toBe(before);
  });

  test("si todos fallan, no se queda descargando toda la lista", async () => {
    fake.results = Array.from({ length: 30 }, (_, i) => item(3300 + i, `m${i}`));
    for (const r of fake.results) fake.failing.add(r.id);
    const r = await call("search_and_import_makerworld", { keyword: "xx", count: 2 });
    expect(r.data.created).toBe(0);
    expect(r.data.failed).toBe(7); // count + 5 intentos como máximo
    expect(r.data.not_tried).toBe(23);
  });

  test("un error de búsqueda llega como error de la herramienta", async () => {
    deps.search = async () => { throw new Error("FlareSolverr: FLARESOLVERR_URL no está configurada"); };
    const r = await call("search_and_import_makerworld", { keyword: "llavero" });
    expect(r.isError).toBe(true);
    expect(r.data).toContain("FLARESOLVERR_URL");
    deps.search = async () => fake.results;
  });

  test("importa una colección", async () => {
    fake.results = [item(3401, "a"), item(3402, "b"), item(3403, "c")];
    const r = await call("import_makerworld_collection", { url: "https://makerworld.com/es/collections/9-lista", count: 2, adapt_with_ai: false });
    expect(r.data).toMatchObject({ collection_models_found: 3, created: 2 });
    expect(byModel(3403)).toBeUndefined();
  });
});

// ── Lector de resultados de búsqueda (sin red) ───────────────────────────────

const page = (pageProps: unknown) => `<html><body><script id="__NEXT_DATA__" type="application/json">${JSON.stringify({ props: { pageProps } })}</script></body></html>`;
const design = (id: number) => ({ id, title: `Diseño ${id}`, handle: `diseno-${id}`, coverUrl: `https://img.test/${id}.jpg`, summary: "Resumen" });

describe("lector de búsqueda de MakerWorld", () => {
  test("lee una lista en una ruta conocida y quita repetidos", async () => {
    const items = await searchMakerWorld("llavero", page({ searchResult: { hits: [design(1), design(2), design(1)] } }));
    expect(items.map((i) => i.id)).toEqual(["1", "2"]);
    expect(items[0]).toMatchObject({ title: "Diseño 1", itemUrl: "https://makerworld.com/es/models/1-diseno-1", thumbnail: "https://img.test/1.jpg" });
  });

  test("si MakerWorld mueve la lista, la encuentra recorriendo el JSON", async () => {
    const items = await searchMakerWorld("llavero", page({ dehydratedState: { queries: [{ state: { data: { pages: [{ list: [design(7), design(8)] }] } } }] } }));
    expect(items.map((i) => i.id)).toEqual(["7", "8"]);
  });

  test("ignora listas que no son de diseños", () => {
    expect(findDesigns({ menu: [{ id: 1, name: "Inicio" }], tags: [{ id: 2, title: "PLA" }] })).toEqual([]);
  });

  test("da errores claros: sin datos, sin resultados o palabra vacía", async () => {
    await expect(searchMakerWorld("llavero", "<html>" + "x".repeat(60000) + "</html>")).rejects.toThrow("datos legibles");
    await expect(searchMakerWorld("llavero", page({ designs: [] }))).rejects.toThrow("no devolvió modelos");
    await expect(searchMakerWorld("   ")).rejects.toThrow("qué quieres buscar");
  });

  test("extrae el id del modelo de cualquier idioma de URL", () => {
    expect(makerWorldModelId("https://makerworld.com/en/models/123456-algo?from=search")).toBe("123456");
    expect(makerWorldModelId("https://makerworld.com/es/u/alguien")).toBeNull();
    expect(makerWorldModelId("no es url")).toBeNull();
  });
});
