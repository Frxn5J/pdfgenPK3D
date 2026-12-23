import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  createCategory, createProduct, createSubcategory, getCategories, getCategory, getProduct, getProducts, getSubcategories, getSubcategory, updateProductFields,
} from "../../db/schema";
import { adaptDescriptionForCatalog, type AdaptedDescriptionResult } from "../../lib/design";
import { llmConfig } from "../../lib/llm";
import {
  isMakerWorldCollection, makerWorldModelId, normalizeMakerWorldUrl, scrapeMakerWorld, scrapeMakerWorldCollection, searchMakerWorld,
  type MakerWorldCollectionItem, type MakerWorldDraft,
} from "../../lib/makerworld";
import { defineTool, id } from "../util";

/** Todo lo que sale a internet va aquí para poder probarlo con datos falsos. */
export interface MakerWorldDeps {
  search(keyword: string): Promise<MakerWorldCollectionItem[]>;
  scrapeModel(url: string): Promise<MakerWorldDraft>;
  scrapeCollection(url: string): Promise<MakerWorldCollectionItem[]>;
  adapt(name: string, description: string, image: string): Promise<AdaptedDescriptionResult>;
  aiConfigured(): boolean;
  /** Pausa entre modelos para no martillar a MakerWorld / FlareSolverr. */
  pauseMs: number;
}

export const liveMakerWorld: MakerWorldDeps = {
  search: (keyword) => searchMakerWorld(keyword),
  scrapeModel: (url) => scrapeMakerWorld(url),
  scrapeCollection: (url) => scrapeMakerWorldCollection(url),
  adapt: (name, description, image) => adaptDescriptionForCatalog(name, description, image, getCategories(), getSubcategories()),
  aiConfigured: () => Boolean(llmConfig().apiKey),
  pauseMs: 600,
};

const sleep = (ms: number) => (ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve());
const norm = (value: string) => value.trim().toLowerCase();

/** Producto del catálogo que ya viene de ese modelo de MakerWorld (se compara el id, no el texto del link). */
const productFromModel = (modelId: string) => getProducts().find((p) => p.makerworld_url && makerWorldModelId(p.makerworld_url) === modelId) ?? null;

const importOptions = {
  category_id: z.coerce.number().int().positive().optional().describe("Categoría del catálogo (ver list_categories). Si se omite y adapt_with_ai está activo, la sugiere la IA"),
  subcategory_id: z.coerce.number().int().positive().optional().describe("Subcategoría; debe pertenecer a category_id"),
  adapt_with_ai: z.boolean().default(true).describe("Reescribe la descripción en español comercial y sugiere categoría (usa el LLM configurado; si no hay, se omite)"),
  create_categories: z.boolean().default(false).describe("Si la IA propone una categoría/subcategoría que no existe, créala. Por defecto se deja sin categoría y solo se informa"),
  allow_duplicate: z.boolean().default(false).describe("Importar aunque ese modelo ya esté en el catálogo"),
  dry_run: z.boolean().default(false).describe("Solo leer MakerWorld y mostrar qué se crearía, sin guardar ni llamar a la IA"),
};
type ImportOptions = z.infer<z.ZodObject<typeof importOptions>> & { profile_id?: string };

export type ImportResult =
  | { status: "created" | "would_create"; url: string; product_id?: number; name: string; description_source: "ai" | "makerworld" | "none"; description: string | null;
      category: string | null; subcategory: string | null; image: string | null; filament_grams: number; print_time_mins: number; print_profile: string | null; warnings: string[] }
  | { status: "skipped_duplicate"; url: string; product_id: number; name: string }
  | { status: "failed"; url: string; error: string };

/** Valida categoría/subcategoría elegidas a mano; devuelve los ids o lanza un error claro. */
const explicitCategory = (categoryId?: number, subcategoryId?: number) => {
  if (categoryId !== undefined && !getCategory(categoryId)) throw new Error(`No existe la categoría ${categoryId}. Usa list_categories.`);
  if (subcategoryId !== undefined) {
    const sub = getSubcategory(subcategoryId);
    if (!sub) throw new Error(`No existe la subcategoría ${subcategoryId}.`);
    if (categoryId === undefined || sub.category_id !== categoryId) throw new Error(`La subcategoría ${subcategoryId} no pertenece a la categoría ${categoryId ?? "(sin indicar)"}.`);
  }
  return { categoryId: categoryId ?? null, subcategoryId: subcategoryId ?? null };
};

export async function importModel(deps: MakerWorldDeps, rawUrl: string, opts: ImportOptions): Promise<ImportResult> {
  let url = rawUrl;
  try {
    url = normalizeMakerWorldUrl(rawUrl);
    if (isMakerWorldCollection(url)) throw new Error("Ese link es una colección: usa import_makerworld_collection.");
    const modelId = makerWorldModelId(url);
    if (!modelId) throw new Error("No parece un link de modelo de MakerWorld (debe tener /models/<número>).");

    const existing = productFromModel(modelId);
    if (existing && !opts.allow_duplicate) return { status: "skipped_duplicate", url, product_id: existing.id, name: existing.name };

    let { categoryId, subcategoryId } = explicitCategory(opts.category_id, opts.subcategory_id);
    const warnings: string[] = [];
    const draft = await deps.scrapeModel(url);

    let profile = draft.printProfiles[0] ?? null;
    if (opts.profile_id !== undefined) {
      profile = draft.printProfiles.find((p) => p.id === opts.profile_id) ?? null;
      if (!profile) throw new Error(`El modelo no tiene el perfil «${opts.profile_id}». Disponibles: ${draft.printProfiles.map((p) => `${p.id} (${p.name})`).join(", ") || "ninguno"}.`);
    }
    if (!profile) warnings.push("MakerWorld no publica perfil de impresión: gramos y minutos quedaron en 0. Complétalos con update_product antes de planear producción.");

    const image = draft.images[0] ?? null;
    if (!image) warnings.push("No se encontró imagen del modelo.");

    let description: string | null = draft.description.trim() || null;
    let descriptionSource: "ai" | "makerworld" | "none" = description ? "makerworld" : "none";
    let categoryName: string | null = categoryId ? getCategory(categoryId)?.name ?? null : null;
    let subcategoryName: string | null = subcategoryId ? getSubcategory(subcategoryId)?.name ?? null : null;

    if (opts.adapt_with_ai && !opts.dry_run) {
      if (!deps.aiConfigured()) warnings.push("No hay LLM configurado (LLM_API_KEY): se dejó la descripción original de MakerWorld.");
      else if (!description) warnings.push("MakerWorld no trae descripción: no hay nada que adaptar con IA.");
      else {
        try {
          const adapted = await deps.adapt(draft.name, description, image ?? "");
          if (adapted.description?.trim()) { description = adapted.description.trim(); descriptionSource = "ai"; }
          if (categoryId === null && adapted.category) {
            let category = adapted.category.match === "existing" ? getCategory(adapted.category.id) : getCategories().find((c) => norm(c.name) === norm(adapted.category!.name)) ?? null;
            if (!category && opts.create_categories) category = createCategory(adapted.category.name);
            if (category) {
              categoryId = category.id; categoryName = category.name;
              const sug = adapted.subcategory;
              if (sug) {
                let sub = sug.match === "existing" ? getSubcategory(sug.id) : getSubcategories().find((s) => s.category_id === category!.id && norm(s.name) === norm(sug.name)) ?? null;
                if (sub && sub.category_id !== category.id) sub = null;
                if (!sub && opts.create_categories) sub = createSubcategory(category.id, sug.name);
                if (sub) { subcategoryId = sub.id; subcategoryName = sub.name; }
              }
            } else {
              warnings.push(`La IA propone la categoría nueva «${adapted.category.name}» pero create_categories=false: el producto quedó sin categoría.`);
            }
          }
        } catch (error) {
          warnings.push(`La IA no pudo adaptar la descripción (${error instanceof Error ? error.message : String(error)}): se dejó la original.`);
        }
      }
    }

    const preview = {
      url, name: draft.name, description_source: descriptionSource, description, category: categoryName, subcategory: subcategoryName, image,
      filament_grams: profile?.filamentGrams ?? 0, print_time_mins: profile?.printTimeMins ?? 0, print_profile: profile ? `${profile.id} · ${profile.name}` : null, warnings,
    };
    if (opts.dry_run) return { status: "would_create", ...preview };
    const productId = createProduct({
      name: draft.name, description, image_url: image, makerworld_url: draft.sourceUrl,
      filament_grams: preview.filament_grams, print_time_mins: preview.print_time_mins,
      use_default_pricing: true, category_id: categoryId, subcategory_id: subcategoryId,
    });
    return { status: "created", product_id: productId, ...preview };
  } catch (error) {
    return { status: "failed", url, error: error instanceof Error ? error.message : String(error) };
  }
}

/** Importa modelos de una lista, uno por uno, hasta lograr `count` productos nuevos. */
async function importFromItems(deps: MakerWorldDeps, items: MakerWorldCollectionItem[], count: number, opts: ImportOptions) {
  const results: ImportResult[] = [];
  let created = 0;
  let attempts = 0;
  const maxAttempts = count + 5; // los duplicados no cuestan una descarga; los fallos sí, así que hay tope
  for (const item of items) {
    if (created >= count || attempts >= maxAttempts) break;
    const r = await importModel(deps, item.itemUrl, opts);
    results.push(r);
    if (r.status === "created" || r.status === "would_create") created++;
    if (r.status !== "skipped_duplicate") { attempts++; await sleep(deps.pauseMs); }
  }
  const tally = (s: ImportResult["status"]) => results.filter((r) => r.status === s).length;
  return {
    requested: count,
    [opts.dry_run ? "would_create" : "created"]: created,
    skipped_duplicates: tally("skipped_duplicate"),
    failed: tally("failed"),
    not_tried: Math.max(0, items.length - results.length),
    results,
  };
}

export function registerMakerWorldTools(server: McpServer, deps: MakerWorldDeps = liveMakerWorld) {
  defineTool(server, "list_categories", {
    title: "Listar categorías del catálogo",
    description: "Categorías y subcategorías del catálogo con sus id y cuántos productos tiene cada categoría.",
    readOnly: true,
  }, () => {
    const products = getProducts();
    const subs = getSubcategories();
    return {
      categories: getCategories().map((c) => ({
        id: c.id, name: c.name, products: products.filter((p) => p.category_id === c.id).length,
        subcategories: subs.filter((s) => s.category_id === c.id).map((s) => ({ id: s.id, name: s.name })),
      })),
      uncategorized_products: products.filter((p) => p.category_id === null).length,
    };
  });

  defineTool(server, "search_makerworld", {
    title: "Buscar modelos en MakerWorld",
    description:
      "Busca modelos por palabra clave en MakerWorld con el scraper integrado y marca cuáles ya están en el catálogo. No guarda nada. " +
      "Requiere que FlareSolverr esté configurado (Cloudflare bloquea la descarga directa).",
    readOnly: true,
    openWorld: true,
    input: { keyword: z.string().min(2).max(100), limit: z.coerce.number().int().min(1).max(50).default(12) },
  }, async ({ keyword, limit }) => {
    const items = (await deps.search(keyword)).slice(0, limit);
    return {
      keyword,
      count: items.length,
      models: items.map((i) => {
        const mid = makerWorldModelId(i.itemUrl);
        const existing = mid ? productFromModel(mid) : null;
        return { title: i.title, url: i.itemUrl, summary: i.summary.slice(0, 160), thumbnail: i.thumbnail, already_in_catalog: existing ? { product_id: existing.id, name: existing.name } : null };
      }),
    };
  });

  defineTool(server, "import_makerworld_product", {
    title: "Agregar un modelo de MakerWorld al catálogo",
    description:
      "Lee un modelo de MakerWorld (nombre, descripción, imagen, gramos y minutos de su perfil de impresión) y lo crea como producto del catálogo con la tabla de precios por volumen general. " +
      "Omite el modelo si ya está importado. Con dry_run solo muestra qué se crearía.",
    openWorld: true,
    input: { url: z.string().url().describe("Link del modelo, p. ej. https://makerworld.com/es/models/123456-nombre"), profile_id: z.string().optional().describe("Perfil de impresión a usar (por defecto el primero que publica MakerWorld)"), ...importOptions },
  }, ({ url, ...opts }) => importModel(deps, url, opts));

  defineTool(server, "import_makerworld_collection", {
    title: "Agregar una colección de MakerWorld al catálogo",
    description: "Importa los modelos de una colección de MakerWorld (link /collections/…), uno por uno, hasta `count` productos nuevos. Los ya importados se omiten.",
    openWorld: true,
    input: { url: z.string().url(), count: z.coerce.number().int().min(1).max(10).default(5), ...importOptions },
  }, async ({ url, count, ...opts }) => {
    const items = await deps.scrapeCollection(normalizeMakerWorldUrl(url));
    return { collection_models_found: items.length, ...(await importFromItems(deps, items, count, opts)) };
  });

  defineTool(server, "search_and_import_makerworld", {
    title: "Buscar en MakerWorld y agregar al catálogo",
    description:
      "Busca en MakerWorld por palabra clave y agrega automáticamente al catálogo los primeros `count` modelos que todavía no estén (descripción en español con IA, imagen, gramos y minutos). " +
      "Es lento (cada modelo es una descarga): usa count pequeño. Con dry_run muestra qué agregaría sin guardar.",
    openWorld: true,
    input: { keyword: z.string().min(2).max(100), count: z.coerce.number().int().min(1).max(10).default(3), ...importOptions },
  }, async ({ keyword, count, ...opts }) => {
    const items = await deps.search(keyword);
    return { keyword, search_results: items.length, ...(await importFromItems(deps, items, count, opts)) };
  });

  defineTool(server, "update_product", {
    title: "Corregir un producto del catálogo",
    description: "Cambia solo los campos que mandes: nombre, descripción, gramos y minutos de impresión por pieza, costos extra, categoría y subcategoría. Los gramos y minutos son los que usa plan_order.",
    input: {
      product_id: id("ID del producto"),
      name: z.string().min(1).max(200).optional(),
      description: z.string().max(2000).nullable().optional(),
      filament_grams: z.number().min(0).optional(),
      print_time_mins: z.number().min(0).optional(),
      extra_costs: z.number().min(0).optional(),
      category_id: z.coerce.number().int().positive().nullable().optional(),
      subcategory_id: z.coerce.number().int().positive().nullable().optional(),
    },
  }, ({ product_id, ...patch }) => {
    const current = getProduct(product_id);
    if (!current) throw new Error(`No existe el producto ${product_id}.`);
    const categoryId = patch.category_id === undefined ? current.category_id : patch.category_id;
    const subId = patch.subcategory_id === undefined ? (patch.category_id !== undefined && patch.category_id !== current.category_id ? null : current.subcategory_id) : patch.subcategory_id;
    explicitCategory(categoryId ?? undefined, subId ?? undefined);
    updateProductFields(product_id, { ...patch, category_id: categoryId, subcategory_id: subId });
    const p = getProduct(product_id)!;
    return { id: p.id, name: p.name, filament_grams: p.filament_grams, print_time_mins: p.print_time_mins, extra_costs: p.extra_costs, category_id: p.category_id, subcategory_id: p.subcategory_id };
  });
}
